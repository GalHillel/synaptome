import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { createLocalClaudeConnector } from '@synaptome/connectors';
import { AUDIT_RULES, type CandidateDraft, type DiscoveryConnector, type FetchedFile, type HostAdapter, getCapability, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import {
  type Deps, adoptHostCapability, applyAutonomy, applySuspensions, applyUpdate, approve, assertMayRollBack, autonomyInstall, autonomyVerifyInstalls, downgrade, evaluateCandidate, getInstallation, ingestInventory, inspectUpdate, install, listInstallations,
  readCapabilityEntry, restoreMissingInstall, reviewHostCapability, riskClass, rollback, setAutonomyProfile, uninstall,
} from '../src/index';

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
const file = (p: string, content: string): FetchedFile => ({ path: p, content, size: content.length });
const skillMd = (name: string, extra = '') =>
  `---\nname: ${name}\ndescription: Write clear ${name} from a list of merged changes. Use when the user asks for a changelog or release summary.\n---\n# ${name}\n\n## Workflow\n1. Group changes by type.\n2. Lead with what users notice.\n\n${'Explain each entry in plain language. '.repeat(10)}\n${extra}`;

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
let deps: Deps;
let upstream: Record<string, { ref: string; files: FetchedFile[]; licence?: string }>;
let during: { write?: (target: string) => void; restore?: () => void; find?: () => void; removed?: () => void; absent?: boolean };

const connector = (): DiscoveryConnector => ({
  id: 'fx', kind: 'fixture', title: 'Fixture', description: '', official: false,
  health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
  search: async () => ({ drafts: Object.entries(upstream).map(([name, u]): CandidateDraft => ({ externalId: `acme/skills:${name}`, kind: 'skill', name, description: `${name} for changelog writing tasks`, repo: 'acme/skills', path: name, ref: u.ref, upstreamVersion: u.ref, publisher: 'acme', licenseSpdx: u.licence, stars: 900, pushedAt: new Date().toISOString() })) }),
  fetchPackage: async (c) => ({ files: upstream[c.path!].files, ref: c.ref ?? upstream[c.path!].ref, skipped: [], provenance: { url: `https://example.test/${c.path}`, method: 'fixture pinned ref', verified: true } }),
  checkUpdate: async (c) => ({ changed: upstream[c.path!].ref !== c.ref, ref: upstream[c.path!].ref }),
});
const id = (name: string) => `acme.${name}`;
const candidate = (name: string) => sys.db.get<{ id: string }>("SELECT id FROM candidates WHERE path=? AND source_id='fx'", name)!.id;
const discover = () => scan(sys, deps.connectors.get('fx'), { mode: 'broad' });
const allow = (name: string) => void (getCapability(sys, id(name))!.status === 'approved' || approve(sys, deps, id(name), { by: 'owner' }));
async function register(name: string) {
  await discover();
  await evaluateCandidate(sys, deps, candidate(name));
  allow(name);
}
async function release(name: string, files: FetchedFile[]) {
  upstream[name] = { ref: String.fromCharCode(upstream[name].ref.charCodeAt(0) + 1).repeat(40), files };
  await discover();
  const report = await applyUpdate(sys, deps, candidate(name));
  allow(name);
  return report;
}
const stage = (name: string) => install(sys, deps, id(name), { host: 'claude-code', scope: 'sandbox' });
const place = (name: string) => (stage(name), install(sys, deps, id(name), { host: 'claude-code', scope: 'real', confirmReal: true }));
const live = () => listInstallations(sys, { managedOnly: true, status: 'installed' });
const markBad = (contentHash: string) => sys.db.run("INSERT INTO audits (subject_type, subject_id, content_hash, tier, trust, license, findings, permissions, summary, critical, rules, created_at) VALUES ('capability','x',?,'C','BLOCKED','{}','[]','{}','bad',1,?,?)", contentHash, AUDIT_RULES, new Date().toISOString());
const second = () => release('notes', [file('SKILL.md', skillMd('notes', 'Mention the date.')), file('LICENSE', MIT)]);

beforeEach(async () => {
  sys = tempSystem();
  during = {};
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  fs.mkdirSync(path.join(claudeRoot, 'skills'), { recursive: true });
  const adapters = buildAdapterRegistry({ claudeRoot });
  const real = adapters.get('claude-code');
  const watched: HostAdapter = {
    ...real,
    detect: () => ({ present: !during.absent, detail: 'test', root: claudeRoot }),
    remove: (target) => (real.remove(target), during.removed?.()),
    materialize: (cap, files, target) => (during.write?.(target), real.materialize(cap, files, target)),
    ops: { ...real.ops, restore: (dir, target) => (during.restore?.(), real.ops.restore(dir, target)) },
  };
  adapters.register(watched);
  const get = adapters.get.bind(adapters);
  adapters.get = (host) => {
    const act = during.find;
    during.find = undefined;
    act?.();
    return get(host);
  };
  deps = { connectors: new ConnectorRegistry().register(connector()).register(createLocalClaudeConnector({ claudeRoot })), adapters };
  syncSources(sys, deps.connectors);
  upstream = { notes: { ref: 'a'.repeat(40), files: [file('SKILL.md', skillMd('notes')), file('LICENSE', MIT)] } };
  await register('notes');
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

describe('a version that a later audit found dangerous', () => {
  it('is not brought back by a downgrade, a rollback or a repair', async () => {
    const first = stage('notes');
    await second();
    const next = stage('notes');
    markBad(first.contentHash);
    expect(() => downgrade(sys, deps, id('notes'), { host: 'claude-code', scope: 'sandbox', contentHash: first.contentHash })).toThrow(/critical/);
    expect(() => rollback(sys, deps, next.id)).toThrow(/critical/);
    expect(live().map((i) => i.id)).toEqual([next.id]);
    fs.rmSync(next.targetPath, { recursive: true });
    markBad(next.contentHash);
    expect(() => restoreMissingInstall(sys, deps, next.id)).toThrow(/critical/);
    expect(fs.existsSync(next.targetPath)).toBe(false);
    expect(uninstall(sys, deps, next.id).status).toBe('uninstalled');
  });
});

describe('a capability whose new version has another name', () => {
  const renamed = () => release('notes', [file('SKILL.md', skillMd('release-letters')), file('LICENSE', MIT)]);

  it('leaves only the new folder in the host', async () => {
    const old = stage('notes');
    await renamed();
    const now = stage('notes');
    expect(now.targetPath).not.toBe(old.targetPath);
    expect(fs.existsSync(old.targetPath)).toBe(false);
    expect(live().map((i) => i.id)).toEqual([now.id]);
  });

  it('keeps an old folder that was edited, and keeps a record of it', async () => {
    const old = stage('notes');
    await renamed();
    fs.appendFileSync(path.join(old.targetPath, 'SKILL.md'), '\nmy own line');
    const now = stage('notes');
    expect(fs.readFileSync(path.join(old.targetPath, 'SKILL.md'), 'utf8')).toMatch(/my own line/);
    expect(live().map((i) => i.id).sort()).toEqual([old.id, now.id].sort());
  });
});

describe('installations', () => {
  it('a repair does not bring back what was uninstalled while it waited', () => {
    const placed = stage('notes');
    fs.rmSync(placed.targetPath, { recursive: true });
    during.find = () => uninstall(sys, deps, placed.id);
    expect(() => restoreMissingInstall(sys, deps, placed.id)).toThrow(/not a live managed installation/);
    expect(fs.existsSync(placed.targetPath)).toBe(false);
  });

  it('the limit for real hosts holds when another install finishes meanwhile', () => {
    setSetting(sys.db, 'hosts.realInstallBudget', 1);
    stage('notes');
    during.write = () => {
      during.write = undefined;
      sys.db.run("INSERT INTO installations (id, capability_id, host, scope, target_path, content_hash, status, verified, created_at, updated_at) VALUES ('i-other','acme.other','claude-code','real','elsewhere','0','installed',1,'2026-01-01','2026-01-01')");
    };
    expect(() => install(sys, deps, id('notes'), { host: 'claude-code', scope: 'real', confirmReal: true })).toThrow(/budget/);
    expect(fs.readdirSync(path.join(claudeRoot, 'skills'))).toEqual([]);
  });

  it('an upgrade whose removal step fails after the files are gone puts them back', async () => {
    const first = stage('notes');
    await second();
    during.removed = () => {
      throw new Error('the disk went away');
    };
    expect(() => stage('notes')).toThrow(/was reverted/);
    expect(fs.readFileSync(path.join(first.targetPath, 'SKILL.md'), 'utf8')).toMatch(/Group changes by type/);
    expect(live().map((i) => i.id)).toEqual([first.id]);
  });

  it.runIf(process.platform === 'win32')('a folder that another program works in is left whole', async () => {
    await release('notes', [...upstream.notes.files, file('references/style.md', 'Short sentences.')]);
    const first = stage('notes');
    await second();
    const content = () => (fs.readdirSync(first.targetPath, { recursive: true }) as string[]).sort();
    const before = content();
    const inside = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { cwd: path.join(first.targetPath, 'references'), stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((ready) => inside.stdout.once('data', ready));
    try {
      expect(() => stage('notes')).toThrow();
      expect(() => uninstall(sys, deps, first.id)).toThrow();
      expect(content()).toEqual(before);
      expect(fs.readdirSync(path.dirname(first.targetPath))).toEqual([path.basename(first.targetPath)]);
    } finally {
      const ended = new Promise((done) => inside.once('close', done));
      inside.kill();
      await ended;
    }
    expect(live().map((i) => i.id)).toEqual([first.id]);
  }, 30_000);

  it('an automatic install that is refused before anything is written does not count as a failure', () => {
    setAutonomyProfile(sys, { mode: 'autonomous', publishers: ['acme'], installRoots: [claudeRoot] }, { origin: 'owner-cli' });
    sys.db.run("UPDATE capabilities SET status='registered'");
    applyAutonomy(sys, deps, id('notes'), { origin: 'cli' });
    during.absent = true;
    expect(autonomyInstall(sys, deps, id('notes'), { origin: 'cli' })).toMatchObject({ decision: 'DENY', installed: false });
  });

  it('a rollback that cannot put the earlier files back says where they are', async () => {
    stage('notes');
    await second();
    const next = stage('notes');
    during.restore = () => {
      throw new Error('disk full');
    };
    expect(() => rollback(sys, deps, next.id)).toThrow(next.backupPath!);
    during.restore = undefined;
    expect(restoreMissingInstall(sys, deps, next.id).state).toBe('ok');
  });

  it('only the owner brings files back into a real host, also when no earlier record exists', () => {
    const placed = place('notes');
    sys.db.run("UPDATE installations SET status='uninstalled' WHERE id=?", placed.id);
    const again = install(sys, deps, id('notes'), { host: 'claude-code', scope: 'real', confirmReal: true });
    expect(getInstallation(sys, again.id)).toMatchObject({ previousId: null, backupPath: expect.any(String) });
    expect(() => assertMayRollBack(sys, again.id, 'mcp')).toThrow();
  });

  it('a folder the user deleted is not replaced by an earlier version', async () => {
    setAutonomyProfile(sys, { mode: 'autonomous', publishers: ['acme'], installRoots: [claudeRoot] }, { origin: 'owner-cli' });
    sys.db.run("UPDATE capabilities SET status='registered'");
    const put = () => {
      applyAutonomy(sys, deps, id('notes'), { origin: 'cli' });
      const r = autonomyInstall(sys, deps, id('notes'), { origin: 'cli' });
      expect(r.installed, r.reasons.join('; ')).toBe(true);
      return getInstallation(sys, r.installationId!)!;
    };
    put();
    upstream.notes = { ref: 'b'.repeat(40), files: [file('SKILL.md', skillMd('notes', 'Mention the date.')), file('LICENSE', MIT)] };
    await discover();
    await applyUpdate(sys, deps, candidate('notes'));
    const next = put();
    fs.rmSync(next.targetPath, { recursive: true });
    autonomyVerifyInstalls(sys, deps, { origin: 'cli' });
    expect(fs.existsSync(next.targetPath)).toBe(false);
    expect(live().filter((i) => i.scope === 'real')).toEqual([]);
  });
});

describe('approvals', () => {
  it('a person who approves a deprecated capability again keeps it', () => {
    sys.db.run("UPDATE candidates SET upstream_status='deprecated', upstream_status_at=? WHERE id=?", new Date(Date.now() + 5).toISOString(), candidate('notes'));
    expect(applySuspensions(sys)).toHaveLength(1);
    sys.db.run('UPDATE candidates SET upstream_status_at=? WHERE id=?', '2026-01-01T00:00:00.000Z', candidate('notes'));
    approve(sys, deps, id('notes'), { by: 'owner' });
    expect(applySuspensions(sys)).toEqual([]);
    expect(getCapability(sys, id('notes'))!.status).toBe('approved');
  });

  it('a registered capability follows its source also when the new text equals another one', async () => {
    upstream.more = { ref: 'a'.repeat(40), files: [file('SKILL.md', skillMd('more', 'Write one line for each pull request.')), file('LICENSE', MIT)] };
    await register('more');
    const report = await release('more', upstream.notes.files);
    expect(report.capabilityId).toBe(id('more'));
    expect(getCapability(sys, id('more'))!.contentHash).toBe(getCapability(sys, id('notes'))!.contentHash);
    expect(sys.db.get('SELECT update_available, state FROM candidates WHERE id=?', candidate('more'))).toEqual({ update_available: 0, state: 'registered' });
  });
});

describe('an update of a package whose licence only the listing states', () => {
  it('is not reported as a change of licence', async () => {
    upstream.listed = { ref: 'a'.repeat(40), licence: 'MIT', files: [file('SKILL.md', skillMd('listed'))] };
    await discover();
    await evaluateCandidate(sys, deps, candidate('listed'));
    upstream.listed = { ref: 'b'.repeat(40), licence: 'MIT', files: [file('SKILL.md', skillMd('listed', 'Mention the date.'))] };
    await discover();
    const seen = await inspectUpdate(sys, deps, candidate('listed'));
    expect(seen.licence).toEqual({ from: 'MIT', to: 'MIT' });
    expect(seen.reasons).toEqual([]);
  });
});

describe('skills already on the computer', () => {
  const folder = () => path.join(claudeRoot, 'skills', 'mine');
  const write = (text: string) => {
    fs.mkdirSync(folder(), { recursive: true });
    fs.writeFileSync(path.join(folder(), 'SKILL.md'), text);
  };

  it('an accepted licence stays accepted while its terms are the same', async () => {
    write(skillMd('mine'));
    await ingestInventory(sys, deps);
    adoptHostCapability(sys, deps, 'local.mine', { fingerprint: reviewHostCapability(sys, deps, 'local.mine').fingerprint, by: 'owner@terminal', acceptLicence: 'my own work' });
    write(skillMd('mine', 'One more line.'));
    await ingestInventory(sys, deps);
    expect(reviewHostCapability(sys, deps, 'local.mine').licence.accepted).toBe('my own work');
  });

  it('text that the audit could not read is not served, and is not called instruction-only', async () => {
    write(skillMd('mine', 'x'.repeat(3_000_000)));
    fs.writeFileSync(path.join(folder(), 'LICENSE'), MIT);
    await ingestInventory(sys, deps);
    expect(readCapabilityEntry(sys, 'local.mine')).toBeNull();
    expect(riskClass(sys, 'local.mine').reasons.join(' ')).toMatch(/could not be read/);
  });
});
