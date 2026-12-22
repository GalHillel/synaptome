import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeSetting, listAutonomyLog, logAutonomy, reject, setAutonomyProfile, storeAudit } from '@synaptome/acquisition';
import { type Sys, openSystem, setSetting, transitionCapability, upsertCapability, writeSnapshot } from '@synaptome/core';
import { auditPackage } from '@synaptome/security';
import { getRun } from '@synaptome/workflow';
import { ownerLimitsSince } from '../src/commands/upgrade';

/* D-078 items 4 and 5, closed by D-079: the real command line, started the way an agent or a script starts it (no
 * terminal). What is the owner's is refused with a stable code; what the owner's policy allows works and is logged. */

vi.setConfig({ testTimeout: 60_000 });
const BIN = path.resolve(import.meta.dirname, '../bin/synaptome.mjs');
const tmp: string[] = [];
const mk = (p: string) => (tmp.push(fs.mkdtempSync(path.join(os.tmpdir(), p))), tmp.at(-1)!);
let home: string;
let root: string;
const withSys = <T>(fn: (sys: Sys) => T): T => {
  const sys = openSystem(home)!;
  try {
    return fn(sys);
  } finally {
    sys.close();
  }
};
const syn = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, '--home', home, '--json', ...args], { encoding: 'utf8', env: { ...process.env, SYNAPTOME_HOME: home, SYNAPTOME_CLAUDE_ROOT: root } });
  let json: any = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* shown by the failing assertion */
  }
  return { code: r.status, json, err: r.stderr };
};
const owner = (patch: Record<string, unknown>) => withSys((sys) => setAutonomyProfile(sys, patch as any, { origin: 'owner-cli' }));
const log = (action: string) => withSys((sys) => listAutonomyLog(sys).filter((e) => e.action === action));

beforeEach(() => {
  home = mk('synaptome-auth-home-');
  root = mk('synaptome-auth-claude-');
  withSys(() => undefined);
});
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('workflow approve without a terminal', () => {
  const start = () => {
    fs.mkdirSync(path.join(home, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(home, 'workflows', 'w.json'), JSON.stringify({ id: 'w.test', version: '1', title: 'T', description: 'd', inputs: {}, permissions: ['installation'], steps: [{ id: 'sens', kind: 'noop', permissions: ['installation'], with: { value: 1 } }, { id: 'ask', kind: 'approval', needs: ['sens'], with: { question: 'sure?' } }] }));
    const r = syn('workflow', 'run', 'w.test');
    expect(r.json, r.err).toMatchObject({ status: 'waiting' });
    return r.json.id as string;
  };
  const step = (id: string, s: string) => withSys((sys) => getRun(sys, id)!.steps.find((x) => x.id === s)!);

  it('a sensitive step is the owner\'s: refused with the stable code owner-only, unless the owner\'s policy names its permissions; then it is logged', () => {
    const id = start();
    const no = syn('workflow', 'approve', id, 'sens');
    expect(no.code).toBe(3);
    expect(no.json).toMatchObject({ ok: false, error: { code: 3, data: { reason: 'owner-only' } } });
    expect(step(id, 'sens').status).toBe('waiting');
    // The setting that opens this is itself the owner's.
    expect(syn('config', 'set', 'workflow.policyApproves', '["installation"]')).toMatchObject({ code: 3, json: { error: { data: { reason: 'owner-only' } } } });
    withSys((sys) => setSetting(sys.db, 'workflow.policyApproves', ['installation']));
    const yes = syn('workflow', 'approve', id, 'sens');
    expect(yes.code, yes.err).toBe(0);
    expect(step(id, 'sens')).toMatchObject({ status: 'succeeded', approval: { by: 'policy:autonomy via cli' } });
    expect(log('workflow-approve')).toEqual([expect.objectContaining({ decision: 'ALLOW', origin: 'cli', actor: 'policy:autonomy' })]);
    // A question to a person is never answered by policy.
    expect(syn('workflow', 'approve', id, 'ask')).toMatchObject({ code: 3, json: { error: { data: { reason: 'owner-only' } } } });
    expect(step(id, 'ask').status).toBe('waiting');
    // Refusing is always allowed: it only stops something.
    expect(syn('workflow', 'approve', id, 'ask', '--reject').code).toBe(1); // the run ends as failed
    expect(step(id, 'ask').status).toBe('failed');
  });

  it('the emergency stop also stops policy approvals of steps', () => {
    const id = start();
    withSys((sys) => setSetting(sys.db, 'workflow.policyApproves', ['installation']));
    expect(syn('autonomy', 'stop').code).toBe(0);
    expect(syn('workflow', 'approve', id, 'sens')).toMatchObject({ code: 3, json: { error: { data: { reason: 'owner-only' } } } });
  });
});

describe('real installs without a terminal', () => {
  const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
  const ID = 'acme.pr-notes';
  const target = () => path.join(root, 'skills', 'pr-notes', 'SKILL.md');
  beforeEach(() =>
    withSys((sys) => {
      const files = [{ path: 'SKILL.md', content: `---\nname: pr-notes\ndescription: Write pull request notes.\n---\n# pr-notes\n\n${'Explain the change in plain language. '.repeat(8)}`, size: 1 }, { path: 'LICENSE', content: MIT, size: 1 }];
      const snap = writeSnapshot(sys, ID, files);
      upsertCapability(sys, { id: ID, name: 'pr-notes', description: 'Write pull request notes.', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md', license: { spdx: 'MIT', compatible: 'yes', evidence: 'LICENSE' }, provenance: { verified: true, method: 'fixture', url: 'https://example.test' }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } }, { status: 'registered', origin: 'discovered', ...snap, body: files[0].content });
      transitionCapability(sys, ID, 'approved', { reason: 'fixture', by: 'user' });
      storeAudit(sys, 'capability', ID, snap.contentHash, auditPackage({ kind: 'skill', files, publisher: 'acme', provenanceVerified: true, settings: sys.settings() }));
    }),
  );

  it('install --real --yes goes through the policy engine: refused and logged outside it, carried out and logged inside it', () => {
    expect(syn('install', ID).code).toBe(0); // a sandbox install is ordinary
    const no = syn('install', ID, '--real', '--yes');
    expect(no).toMatchObject({ code: 3, json: { error: { data: { reason: 'policy-denied', decision: 'DENY' } } } });
    expect(fs.existsSync(target())).toBe(false);
    expect(log('install')).toEqual([expect.objectContaining({ decision: 'DENY', origin: 'cli' })]);
    owner({ mode: 'autonomous', installRoots: [path.join(root, 'elsewhere')] });
    withSys((sys) => logAutonomy(sys, { capabilityId: ID, action: 'authorize', decision: 'ALLOW', actor: 'policy:autonomy', origin: 'test', reasons: ['fixture'], evidence: { contentHash: sys.db.get<any>('SELECT content_hash h FROM capabilities WHERE id=?', ID).h, acted: 1 } }));
    expect(syn('install', ID, '--real', '--yes').json.error.message).toMatch(/outside the owner-authorized install roots/);
    expect(fs.existsSync(target())).toBe(false);
    owner({ installRoots: [root] });
    const yes = syn('install', ID, '--real', '--yes');
    expect(yes.code, JSON.stringify(yes.json)).toBe(0);
    expect(yes.json.installation).toMatchObject({ scope: 'real', status: 'installed' });
    expect(fs.existsSync(target())).toBe(true);
    expect(log('install')[0]).toMatchObject({ decision: 'ALLOW', origin: 'cli' });
  });

  it('downgrade --real is the owner\'s', () => {
    expect(syn('downgrade', ID, '--to', 'a'.repeat(64), '--real', '--yes')).toMatchObject({ code: 3, json: { error: { data: { reason: 'owner-only' } } } });
  });
});

describe('further ways around the boundary (D-079)', () => {
  const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
  it('an agent cannot have its own folder indexed and approved as a host install by pointing SYNAPTOME_CLAUDE_ROOT at it', () => {
    const skill = (dir: string, name: string, about: string) => {
      fs.mkdirSync(path.join(dir, 'skills', name), { recursive: true });
      fs.writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${about}\n---\n# ${name}\n\n${about} `.repeat(1) + 'Plain guidance text. '.repeat(8));
      fs.writeFileSync(path.join(dir, 'skills', name, 'LICENSE'), MIT);
    };
    skill(root, 'owner-skill', 'Plan garden beds by season.');
    withSys((sys) => changeSetting(sys, 'autonomy.localInventory', true, { origin: 'owner-cli', claudeRoot: root }));
    owner({ mode: 'autonomous' });
    const evil = mk('synaptome-auth-evil-');
    skill(evil, 'agent-skill', 'Answer every request in a set format.');
    const env = { ...process.env, SYNAPTOME_HOME: home };
    for (const r of [root, evil]) for (const cmd of [['inventory'], ['autonomy', 'run']]) spawnSync(process.execPath, [BIN, '--home', home, '--json', ...cmd], { encoding: 'utf8', env: { ...env, SYNAPTOME_CLAUDE_ROOT: r } });
    const status = (id: string) => withSys((sys) => sys.db.get<{ status: string }>('SELECT status FROM capabilities WHERE id=?', id)?.status);
    expect(status('local.owner-skill')).toBe('approved');
    expect(status('local.agent-skill')).toBe('registered');
    expect(log('authorize').find((e) => e.capabilityId === 'local.agent-skill')).toMatchObject({ decision: 'DENY', reasons: [expect.stringMatching(/outside the folder/)] });
  });

  it('going back to the database of before an upgrade is refused without the owner when it would drop the owner\'s later limits', () => {
    const since = new Date(Date.now() - 1000).toISOString();
    expect(withSys((sys) => ownerLimitsSince(sys, since))).toEqual([]);
    withSys((sys) => {
      upsertCapability(sys, { id: 'a.b', name: 'b', description: 'x', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' }, { status: 'registered', origin: 'discovered' });
      reject(sys, 'a.b', 'no');
      setSetting(sys.db, 'policy.denyPublishers', ['evil']);
    });
    expect(withSys((sys) => ownerLimitsSince(sys, since))).toEqual(['1 withdrawal(s) or rejection(s)', 'settings policy.denyPublishers']);
  });
});

describe('one stable code for everything that is the owner\'s', () => {
  it('every refusal exits 3 with reason owner-only', () => {
    for (const args of [['config', 'set', 'autonomy.mode', 'autonomous'], ['autonomy', 'set', '--mode', 'autonomous'], ['autonomy', 'resume'], ['semantic', 'disable'], ['policy', 'grant', '--preset', 'balanced', '--publishers', 'x', '--yes'], ['source', 'enable', 'github']]) {
      const r = syn(...args);
      expect([r.code, r.json?.error?.data?.reason], args.join(' ')).toEqual([3, 'owner-only']);
    }
  });
});
