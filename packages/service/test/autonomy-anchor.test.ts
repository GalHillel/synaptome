import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyAutonomy, autonomyInstall, autonomyState, emergencyStop, install, listAutonomyLog, logAutonomy, reanchorAutonomyLog, restoreMissingInstall, runAutonomy, setAutonomyProfile, storeAudit, verifyAutonomyLog } from '@synaptome/acquisition';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { buildConnectorRegistry } from '@synaptome/connectors';
import { getCapability, getSettings, openSystem, setSetting, tempSystem, transitionCapability, upsertCapability, writeSnapshot } from '@synaptome/core';
import { autonomyForTask } from '@synaptome/router';
import { auditPackage } from '@synaptome/security';
import { createApi } from '../src/index';

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
const NAMES = ['release-notes', 'meeting-minutes', 'garden-plan', 'recipe-cards'];
const TEXT: Record<string, string> = {
  'release-notes': 'Write release notes and changelog documentation from merged changes. Group entries by type and lead with what users notice.',
  'meeting-minutes': 'Write minutes of a meeting: attendees, decisions, owners, dates. Keep opinions out and name every open question.',
  'garden-plan': 'Plan garden beds by season, sun hours, soil and frost dates, then choose crops that fit each bed.',
  'recipe-cards': 'Turn a recipe into a one page card with quantities, temperatures, timing and allergens.',
};
let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
const deps = () => ({ connectors: buildConnectorRegistry(sys, { claudeRoot }), adapters: buildAdapterRegistry({ claudeRoot }) });
const owner = (patch: Record<string, unknown>) => setAutonomyProfile(sys, patch as any, { origin: 'owner-cli' });
const decide = (name: string, o: object = {}) => applyAutonomy(sys, deps(), `local.${name}`, { origin: 'cli', ...o });
const attack = (...sql: string[]) => {
  const db = new DatabaseSync(sys.paths.db);
  for (const q of sql) db.exec(q);
  db.close();
};
const file = (n: string) => path.join(sys.home, n);
const KEY = 'autonomy.key';
const HEAD = 'autonomy-head.json';
const COPY = 'autonomy-head.copy.json';

beforeEach(async () => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  for (const n of NAMES) {
    const dir = path.join(claudeRoot, 'skills', n);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${n}\ndescription: ${TEXT[n]}\n---\n# ${n}\n\n${TEXT[n]}\n`);
    fs.writeFileSync(path.join(dir, 'LICENSE'), MIT);
  }
  await createApi(sys, { claudeRoot, origin: 'web' }).call('inventory.run');
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

function expectFailClosed(name = 'garden-plan', why = /./) {
  const v = verifyAutonomyLog(sys);
  expect(v.ok).toBe(false);
  expect(v.reason).toMatch(why);
  expect(autonomyState(sys)).toMatchObject({ effective: 'log-untrusted', acting: false });
  const d = decide(name);
  expect(d.acted).toBe(false);
  expect(d.reasons.join(' ')).toMatch(/decision log/);
  expect(getCapability(sys, `local.${name}`)!.status).toBe('registered');
  expect(verifyAutonomyLog(sys).ok).toBe(false);
  owner({ dailyBudget: 30 });
  expect(verifyAutonomyLog(sys).ok).toBe(false);
  for (const origin of ['cli', 'web', 'workflow', 'mcp']) expect(() => reanchorAutonomyLog(sys, { origin, reason: 'x' })).toThrow(/owner's decision/);
  reanchorAutonomyLog(sys, { origin: 'owner-cli', reason: 'checked by hand' });
  expect(verifyAutonomyLog(sys)).toMatchObject({ ok: true });
  expect(decide(name).acted).toBe(true);
  expect(listAutonomyLog(sys).some((e) => e.action === 'reanchor' && e.actor === 'owner-cli')).toBe(true);
}

describe('the anchored decision log (D-079)', () => {
  beforeEach(() => {
    owner({ mode: 'autonomous', localInventory: true, dailyBudget: 25 });
    expect(decide('release-notes').acted).toBe(true);
    expect(decide('meeting-minutes').acted).toBe(true);
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: true, brokenAt: null });
  });

  it('keeps the key in its own file, readable by the owner only where the platform has modes', () => {
    expect(fs.readFileSync(file(KEY), 'utf8')).toMatch(/^[0-9a-f]{64}\s*$/);
    if (process.platform !== 'win32') expect(fs.statSync(file(KEY)).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file(HEAD), 'utf8')).toBe(fs.readFileSync(file(COPY), 'utf8'));
    const { head } = JSON.parse(fs.readFileSync(file(HEAD), 'utf8'));
    expect(head).toMatchObject({ seq: 3, entries: 3, allowed: 2, day: new Date().toISOString().slice(0, 10) });
  });
  it('detects the newest row removed', () => {
    attack('DELETE FROM autonomy_log WHERE id=(SELECT MAX(id) FROM autonomy_log)');
    expectFailClosed('garden-plan', /newest/);
  });
  it('detects the whole log removed, also with every anchor file removed', () => {
    attack('DELETE FROM autonomy_log');
    for (const f of [KEY, HEAD, COPY]) fs.rmSync(file(f));
    expectFailClosed();
  });
  it('detects a row removed or edited in the middle, and one appended with a recomputed plain hash', () => {
    attack('DELETE FROM autonomy_log WHERE id=2');
    expectFailClosed();
    attack("UPDATE autonomy_log SET decision='DENY', evidence='{}' WHERE id=(SELECT MAX(id)-1 FROM autonomy_log)");
    expect(verifyAutonomyLog(sys).ok).toBe(false);
  });
  it('detects a forged ALLOW row, and an install never relies on one', () => {
    const files = [{ path: 'SKILL.md', content: `---\nname: pr-notes\ndescription: Write pull request notes.\n---\n# pr-notes\n\n${'Explain the change. '.repeat(20)}`, size: 1 }, { path: 'LICENSE', content: MIT, size: 1 }];
    const snap = writeSnapshot(sys, 'acme.pr-notes', files);
    upsertCapability(sys, { id: 'acme.pr-notes', name: 'pr-notes', description: 'Write pull request notes.', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md', license: { spdx: 'MIT', compatible: 'yes', evidence: 'LICENSE' }, security: { tier: 'A' } }, { status: 'approved', origin: 'discovered', ...snap, body: files[0].content });
    storeAudit(sys, 'capability', 'acme.pr-notes', snap.contentHash, auditPackage({ kind: 'skill', files, publisher: 'acme', provenanceVerified: true, settings: sys.settings() }));
    owner({ installRoots: [claudeRoot] });
    const at = new Date().toISOString();
    attack(`INSERT INTO autonomy_log (at, capability_id, action, decision, mode, actor, origin, task_id, reasons, evidence, prev_hash, hash) SELECT '${at}','acme.pr-notes','authorize','ALLOW','autonomous','policy:autonomy','cli',NULL,'[]','{"contentHash":"${snap.contentHash}","acted":1}', hash, '${'a'.repeat(64)}' FROM autonomy_log ORDER BY id DESC LIMIT 1`);
    expect(autonomyInstall(sys, deps(), 'acme.pr-notes', { origin: 'cli' })).toMatchObject({ decision: 'DENY', installed: false, reasons: [expect.stringMatching(/log-untrusted/)] });
    reanchorAutonomyLog(sys, { origin: 'owner-cli', reason: 'checked' });
    expect(autonomyInstall(sys, deps(), 'acme.pr-notes', { origin: 'cli' })).toMatchObject({ decision: 'DENY', reasons: [expect.stringMatching(/not authorized by policy/)] });
  });
  it('detects a missing, edited or foreign key and head file, each on its own', () => {
    for (const f of [KEY, HEAD, COPY]) {
      const was = fs.readFileSync(file(f));
      fs.rmSync(file(f));
      expect(verifyAutonomyLog(sys), `${f} removed`).toMatchObject({ ok: false });
      fs.writeFileSync(file(f), f === KEY ? 'b'.repeat(64) : was.toString('utf8').replace('"allowed":2', '"allowed":0'));
      expect(verifyAutonomyLog(sys), `${f} edited`).toMatchObject({ ok: false });
      expect(autonomyState(sys).acting).toBe(false);
      fs.writeFileSync(file(f), was);
      expect(verifyAutonomyLog(sys), `${f} restored`).toMatchObject({ ok: true });
    }
  });
  it('detects an older head put back with the matching rows removed, while the copy is current', () => {
    const old = fs.readFileSync(file(HEAD));
    expect(decide('garden-plan').acted).toBe(true);
    attack('DELETE FROM autonomy_log WHERE id=(SELECT MAX(id) FROM autonomy_log)');
    fs.writeFileSync(file(HEAD), old);
    expect(verifyAutonomyLog(sys).ok).toBe(false);
  });
  it('detects the profile widened by writing the settings table directly', () => {
    attack(`INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('autonomy.installRoots', '${JSON.stringify([claudeRoot]).replace(/'/g, "''")}', 'x')`);
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: false, reason: expect.stringMatching(/settings/) });
    emergencyStop(sys, { origin: 'web' });
    expect(getSettings(sys.db).autonomy.emergencyStop).toBe(true);
    expect(verifyAutonomyLog(sys).ok).toBe(false);
  });
  it('a batch run stops acting when the log breaks, and the budget survives a re-anchor', () => {
    owner({ dailyBudget: 2 });
    attack('DELETE FROM autonomy_log');
    expect(runAutonomy(sys, deps(), { origin: 'cli' }).authorized).toBe(0);
    reanchorAutonomyLog(sys, { origin: 'owner-cli', reason: 'checked' });
    expect(autonomyState(sys).allowedToday).toBe(2);
    expect(decide('garden-plan')).toMatchObject({ decision: 'RETRY', acted: false });
  });
  it('survives an interrupted write: a head written for a row that was never committed, or not yet finished', () => {
    const before = fs.readFileSync(file(HEAD));
    expect(() => sys.db.tx(() => {
      logAutonomy(sys, { action: 'proposal', decision: 'RECORDED', actor: 'router', origin: 'cli', reasons: ['x'] });
      throw new Error('the process stopped here');
    })).toThrow(/stopped here/);
    expect(fs.readFileSync(file(HEAD))).not.toEqual(before);
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: true, entries: 3 });
    expect(decide('garden-plan').acted).toBe(true);
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: true, entries: 4 });
  });
  it('does not take rows that were removed after an interrupted write for the interruption', () => {
    expect(() => sys.db.tx(() => {
      logAutonomy(sys, { action: 'proposal', decision: 'RECORDED', actor: 'router', origin: 'cli', reasons: ['x'] });
      throw new Error('the process stopped here');
    })).toThrow(/stopped here/);
    attack('DELETE FROM autonomy_log WHERE id=(SELECT MAX(id) FROM autonomy_log)');
    expectFailClosed('garden-plan', /newest entries are missing/);
  });
  it('is accepted as it is only with a reason', () => {
    const before = listAutonomyLog(sys);
    for (const reason of ['', '  ']) expect(() => reanchorAutonomyLog(sys, { origin: 'owner-cli', reason })).toThrow(/a reason is required/);
    expect(listAutonomyLog(sys)).toEqual(before);
  });
  it('after a re-anchor without its files counts what was authorized today, and nothing else', () => {
    attack("UPDATE autonomy_log SET at='2020-01-01T00:00:00.000Z' WHERE id=2");
    for (const f of [KEY, HEAD, COPY]) fs.rmSync(file(f));
    reanchorAutonomyLog(sys, { origin: 'owner-cli', reason: 'the files were lost' });
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: true, entries: 4 });
    expect(autonomyState(sys).allowedToday).toBe(1);
  });
  it('detects an entry changed after it was sealed by a re-anchor', () => {
    reanchorAutonomyLog(sys, { origin: 'owner-cli', reason: 'checked' });
    attack("UPDATE autonomy_log SET reasons='[]' WHERE id=1");
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: false, brokenAt: 3, reason: expect.stringMatching(/sealed at the last re-anchor/) });
    expect(verifyAutonomyLog(sys, { quick: true }).ok).toBe(true);
  });
  it('detects a changed link to the entry before', () => {
    attack("UPDATE autonomy_log SET prev_hash='x' WHERE id=2");
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: false, brokenAt: 2, reason: expect.stringMatching(/entry 2 was changed/) });
  });
  it('two handles on the same home append to one chain', () => {
    const other = openSystem(sys.home)!;
    try {
      for (let i = 0; i < 5; i++) for (const s of [sys, other]) logAutonomy(s, { action: 'proposal', decision: 'RECORDED', actor: 'router', origin: 'cli', reasons: [String(i)] });
      expect(verifyAutonomyLog(other)).toMatchObject({ ok: true, entries: 13 });
      expect(verifyAutonomyLog(sys)).toMatchObject({ ok: true, entries: 13 });
    } finally {
      other.close();
    }
  });
});

describe('a home whose log was never anchored', () => {
  it('starts an anchor with the owner\'s first profile; a log or an acting mode without one is not trusted', () => {
    expect(verifyAutonomyLog(sys)).toMatchObject({ ok: true, entries: 0 });
    setSetting(sys.db, 'autonomy.mode', 'autonomous');
    setSetting(sys.db, 'autonomy.localInventory', true);
    expect(autonomyState(sys)).toMatchObject({ acting: false });
    expect(decide('release-notes').acted).toBe(false);
  });
});

describe('per-task budget', () => {
  it('binds across calls for the same task, and a changed task text is another task', () => {
    owner({ mode: 'autonomous', localInventory: true, perTaskBudget: 1 });
    const task = 'Write the changelog and release notes documentation for version 2.3 from the merged changes';
    const a = autonomyForTask(sys, deps(), task, { origin: 'cli' });
    expect(a.decisions.filter((d) => d.acted)).toHaveLength(1);
    const b = autonomyForTask(sys, deps(), `  ${task.toUpperCase()}\n`, { origin: 'mcp' });
    expect(b.taskId).toBe(a.taskId);
    expect(decide('garden-plan', { taskId: b.taskId })).toMatchObject({ decision: 'RETRY', acted: false });
    expect(autonomyForTask(sys, deps(), 'another task', { origin: 'cli', dryRun: true }).taskId).not.toBe(a.taskId);
  });
});

describe('install roots and the mode (D-078 item 5, D-079)', () => {
  const approveDiscovered = () => {
    const files = [{ path: 'SKILL.md', content: `---\nname: pr-notes\ndescription: Write pull request notes.\n---\n# pr-notes\n\n${'Explain the change. '.repeat(20)}`, size: 1 }, { path: 'LICENSE', content: MIT, size: 1 }];
    const snap = writeSnapshot(sys, 'acme.pr-notes', files);
    upsertCapability(sys, { id: 'acme.pr-notes', name: 'pr-notes', description: 'Write pull request notes.', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md', license: { spdx: 'MIT', compatible: 'yes', evidence: 'LICENSE' }, security: { tier: 'A' } }, { status: 'approved', origin: 'discovered', ...snap, body: files[0].content });
    storeAudit(sys, 'capability', 'acme.pr-notes', snap.contentHash, auditPackage({ kind: 'skill', files, publisher: 'acme', provenanceVerified: true, settings: sys.settings() }));
    logAutonomy(sys, { capabilityId: 'acme.pr-notes', action: 'authorize', decision: 'ALLOW', actor: 'policy:autonomy', origin: 'test', reasons: ['fixture'], evidence: { contentHash: snap.contentHash, acted: 1 } });
  };
  it('are stored as real paths, and a root replaced by a junction afterwards authorizes nothing', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-roots-'));
    try {
      const realRoot = path.join(base, 'real');
      const link = path.join(base, 'link');
      fs.cpSync(claudeRoot, realRoot, { recursive: true });
      fs.symlinkSync(realRoot, link, 'junction');
      owner({ mode: 'autonomous', installRoots: [link] });
      expect(getSettings(sys.db).autonomy.installRoots).toEqual([fs.realpathSync.native(realRoot)]);
      approveDiscovered();
      const d = { connectors: buildConnectorRegistry(sys, { claudeRoot: realRoot }), adapters: buildAdapterRegistry({ claudeRoot: realRoot }) };
      expect(autonomyInstall(sys, d, 'acme.pr-notes', { origin: 'cli', dryRun: true }).decision).toBe('ALLOW');
      const elsewhere = path.join(base, 'elsewhere');
      fs.renameSync(realRoot, elsewhere);
      fs.symlinkSync(elsewhere, realRoot, 'junction');
      expect(autonomyInstall(sys, d, 'acme.pr-notes', { origin: 'cli' })).toMatchObject({ decision: 'DENY', installed: false, reasons: [expect.stringMatching(/outside the owner-authorized install roots/)] });
      expect(fs.existsSync(path.join(elsewhere, 'skills', 'pr-notes'))).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
  it('a single setting goes through the profile too: normalised, logged and anchored', async () => {
    owner({ mode: 'autonomous' });
    const tui = createApi(sys, { claudeRoot, origin: 'tui' });
    await tui.call('settings.set', { key: 'autonomy.installRoots', value: [path.join(claudeRoot, 'skills', '..')] });
    expect(getSettings(sys.db).autonomy.installRoots).toEqual([fs.realpathSync.native(claudeRoot)]);
    expect(listAutonomyLog(sys)[0]).toMatchObject({ action: 'profile', origin: 'tui' });
    expect(verifyAutonomyLog(sys).ok).toBe(true);
    await expect(tui.call('settings.set', { key: 'autonomy.mode', value: 'everything' })).rejects.toThrow(/mode/);
  });
  it('leaving an acting mode is the owner\'s: it would bring unapproved host skills back; stopping is anyone\'s', async () => {
    owner({ mode: 'extended', localInventory: true });
    const web = createApi(sys, { claudeRoot, origin: 'web' });
    for (const value of ['off', 'observe']) await expect(web.call('settings.set', { key: 'autonomy.mode', value })).rejects.toThrow(/only the owner/);
    await web.call('settings.set', { key: 'autonomy.mode', value: 'autonomous' });
    await web.call('autonomy.stop', {});
    expect(autonomyState(sys)).toMatchObject({ mode: 'autonomous', effective: 'stopped', acting: false });
    owner({ mode: 'observe' });
    await web.call('settings.set', { key: 'autonomy.mode', value: 'off' });
  });
});

describe('reinstating and self-approval (D-079)', () => {
  function twoVersions() {
    owner({ mode: 'off' });
    setSetting(sys.db, 'hosts.realInstallBudget', 5);
    const make = (text: string) => [{ path: 'SKILL.md', content: `---\nname: pr-notes\ndescription: Write pull request notes.\n---\n# pr-notes\n\n${text.repeat(12)}`, size: 1 }, { path: 'LICENSE', content: MIT, size: 1 }];
    const put = (text: string) => {
      const files = make(text);
      const snap = writeSnapshot(sys, 'acme.pr-notes', files);
      upsertCapability(sys, { id: 'acme.pr-notes', name: 'pr-notes', description: 'Write pull request notes.', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md', license: { spdx: 'MIT', compatible: 'yes', evidence: 'LICENSE' }, security: { tier: 'A' } }, { status: 'approved', origin: 'discovered', ...snap, body: files[0].content });
      install(sys, deps(), 'acme.pr-notes', { host: 'claude-code', scope: 'sandbox' });
      return install(sys, deps(), 'acme.pr-notes', { host: 'claude-code', scope: 'real', confirmReal: true });
    };
    put('First version. ');
    return put('Second version. ');
  }
  it('bringing an earlier version back into a real host is the owner\'s; removing one is anyone\'s', async () => {
    const v2 = twoVersions();
    const at = path.join(claudeRoot, 'skills', 'pr-notes', 'SKILL.md');
    const web = createApi(sys, { claudeRoot, origin: 'web' });
    await expect(web.call('installations.rollback', { id: v2.id })).rejects.toThrow(/owner's decision/);
    expect(fs.readFileSync(at, 'utf8')).toMatch(/Second version/);
    await web.call('installations.uninstall', { id: v2.id });
    expect(fs.existsSync(at)).toBe(false);
  });
  it('repair does not put a real install back once its capability is no longer approved', () => {
    const v2 = twoVersions();
    const dir = path.join(claudeRoot, 'skills', 'pr-notes');
    transitionCapability(sys, 'acme.pr-notes', 'registered', { reason: 'withdrawn', by: 'user' });
    fs.rmSync(dir, { recursive: true });
    expect(() => restoreMissingInstall(sys, deps(), v2.id)).toThrow(/not approved/);
    expect(fs.existsSync(dir)).toBe(false);
  });
});
