import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { getCandidate, getCapability, realPathOf, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { type Deps, approve, assertMayRollBack, checkInstallations, downgrade, getInstallation, hostLockKey, install, latestGate, reject, restoreMissingInstall, rollback, uninstall, withHostLock } from '../src/index';
import { addFoundSkill } from './found-skill';
import { refuseAt } from './refuse';

const id = 'acme.notes';
const sandbox = { host: 'claude-code', scope: 'sandbox' } as const;
const real = { host: 'claude-code', scope: 'real', confirmReal: true } as const;
let sys: ReturnType<typeof tempSystem>;
let root: string;
let hash: string;
let deps: Deps;

beforeEach(() => {
  sys = tempSystem();
  root = realPathOf(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-install-')));
  hash = addFoundSkill(sys, id).contentHash;
  deps = { connectors: new ConnectorRegistry(), adapters: buildAdapterRegistry({ claudeRoot: root }) };
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

const events = (type: string) => sys.db.all<{ payload: string }>('SELECT payload FROM events WHERE type=? ORDER BY id', type).map((e) => JSON.parse(e.payload));
const change = (patch: Record<string, unknown>) => sys.db.run('UPDATE capabilities SET record=? WHERE id=?', JSON.stringify({ ...getCapability(sys, id)!.record, ...patch }), id);
const code = (run: () => unknown) => { try { run(); } catch (e: any) { return e.code; } return 'passed'; };
const withHost = (patch: Record<string, unknown>): Deps => {
  const adapter = deps.adapters.get('claude-code');
  return { ...deps, adapters: { get: () => ({ ...adapter, ...patch }), list: () => [{ ...adapter, ...patch }] } as never };
};
const ready = { detect: () => ({ present: true }) };
const placed = () => {
  approve(sys, deps, id);
  return install(sys, deps, id, sandbox);
};

describe('an approval', () => {
  it('is only for something that is stored', () => {
    expect(() => approve(sys, deps, 'no.such')).toThrow('No capability "no.such"');
    expect(() => reject(sys, 'no.such', 'why')).toThrow('No capability "no.such"');
  });

  it('keeps the checks it was given with, and who gave it', () => {
    expect(latestGate(sys, id)).toBeNull();
    const { checks, decision } = approve(sys, deps, id, { by: 'a person' });
    expect(latestGate(sys, id)).toMatchObject({ checks, decision, decidedBy: 'a person', host: 'claude-code' });
  });

  it('writes down the reason for which a licence was accepted', () => {
    change({ license: { spdx: 'Proprietary', compatible: 'no', evidence: 'LICENSE' } });
    expect(code(() => approve(sys, deps, id))).toBe('blocked');
    approve(sys, deps, id, { acceptLicence: '  for my own use  ' });
    expect(events('licence.accepted')).toEqual([{ reason: 'for my own use' }]);
  });

  const moved = (more: object = {}) => sys.db.run('UPDATE candidates SET signals=?', JSON.stringify({ publisherChange: { from: { publisher: 'acme', repo: 'acme/skills' }, to: { publisher: 'other', repo: 'other/skills' }, ...more } }));
  const publisher = () => { const { publisher, repo, signals } = getCandidate(sys, `c-${id}`)!; return { publisher, repo, by: (signals.publisherChange as any)?.acknowledgedBy }; };

  it('takes over a new publisher once', () => {
    moved();
    approve(sys, deps, id, { by: 'user' });
    expect(publisher()).toEqual({ publisher: 'other', repo: 'other/skills', by: 'user' });
    expect(events('publisher.accepted')).toEqual([{ from: { publisher: 'acme', repo: 'acme/skills' }, to: { publisher: 'other', repo: 'other/skills' } }]);
  });

  it('leaves the publisher alone when the change was seen before, or when there is none', () => {
    moved({ acknowledgedAt: 'before', acknowledgedBy: 'someone' });
    approve(sys, deps, id);
    expect(publisher()).toEqual({ publisher: 'acme', repo: 'acme/skills', by: 'someone' });
    expect(events('publisher.accepted')).toEqual([]);
  });

  it('gives no repository to something that never had one', () => {
    sys.db.run('UPDATE candidates SET repo=NULL');
    moved();
    approve(sys, deps, id);
    expect(publisher()).toMatchObject({ publisher: 'other', repo: null });
  });

  it('that is taken back says why, also when no reason was given', () => {
    reject(sys, id, '');
    expect(sys.db.get("SELECT reason FROM capability_transitions WHERE to_status='rejected'")).toEqual({ reason: 'rejected' });
    expect(getCandidate(sys, `c-${id}`)!.state).toBe('rejected');
  });
});

describe('what is installed', () => {
  it('has to exist, be of a kind the host takes, and go to a host that is ready', () => {
    expect(code(() => install(sys, deps, 'no.such', sandbox))).toBe('not-found');
    approve(sys, deps, id);
    expect(() => install(sys, withHost({ supportedKinds: ['hook'] }), id, sandbox)).toThrow('cannot install kind "skill"');
    install(sys, deps, id, sandbox);
    expect(() => install(sys, withHost({ ...ready, status: 'EXPERIMENTAL' }), id, real)).toThrow('real installs are disabled');
    expect(install(sys, withHost({ status: 'EXPERIMENTAL' }), id, sandbox).status).toBe('installed');
  });

  it('is refused above the number of real installs, and a second install of the same thing does not count', () => {
    placed();
    setSetting(sys.db, 'hosts.realInstallBudget', 1);
    fs.mkdirSync(path.join(root, 'skills'), { recursive: true });
    expect(install(sys, withHost(ready), id, real).status).toBe('installed');
    expect(install(sys, withHost(ready), id, real).status).toBe('installed');
    addFoundSkill(sys, 'acme.poems', 'Other words.');
    approve(sys, deps, 'acme.poems');
    install(sys, deps, 'acme.poems', sandbox);
    expect(code(() => install(sys, withHost(ready), 'acme.poems', real))).toBe('budget');
  });

  it('is what was asked for, also when it changed while another process held the place', () => {
    approve(sys, deps, id);
    const target = deps.adapters.get('claude-code').targetFor(getCapability(sys, id)! as never, 'sandbox', sys.paths.sandboxHosts);
    let asked = 0;
    const slow = withHost({ targetFor: () => { if (!asked++) { sys.db.run('DELETE FROM candidates'); addFoundSkill(sys, id, 'A changed last line.'); sys.db.run("UPDATE capabilities SET status='approved' WHERE id=?", id); } return target; } });
    expect(code(() => install(sys, slow, id, sandbox))).toBe('conflict');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('is named by a hash, and an earlier version has to be recorded, tried and whole', () => {
    placed();
    expect(() => downgrade(sys, deps, id, { ...sandbox, contentHash: '' })).toThrow('Name the version to return to');
    for (const name of ['%', 'abc', 'not a hash', '1234567']) expect(code(() => install(sys, deps, id, { ...sandbox, contentHash: name }))).toBe('invalid');
    expect(code(() => downgrade(sys, deps, id, { ...sandbox, contentHash: 'abcdef12' }))).toBe('not-found');
    const old = 'e'.repeat(64);
    sys.db.run("INSERT INTO capability_versions (capability_id, content_hash, snapshot_path, created_at) VALUES (?,?,?,'x')", id, old, path.join(root, 'gone'));
    expect(code(() => downgrade(sys, deps, id, { ...sandbox, contentHash: old }))).toBe('not-approved');
    sys.db.run("INSERT INTO installations (id, capability_id, host, scope, target_path, content_hash, status, verified, created_at, updated_at) VALUES ('i-old',?,'claude-code','sandbox','t',?,'superseded',1,'x','x')", id, old);
    expect(() => downgrade(sys, deps, id, { ...sandbox, contentHash: old })).toThrow('is missing or fails its integrity check');
    fs.mkdirSync(path.join(root, 'gone'));
    fs.writeFileSync(path.join(root, 'gone', 'SKILL.md'), 'other text');
    expect(() => downgrade(sys, deps, id, { ...sandbox, contentHash: old })).toThrow('is missing or fails its integrity check');
  });

  it('leaves nothing behind when it fails in a new place, and says so', () => {
    approve(sys, deps, id);
    const adapter = deps.adapters.get('claude-code');
    const broken = withHost({ verify: () => ({ ok: false, detail: 'a file is missing' }) });
    expect(() => install(sys, broken, id, sandbox)).toThrow('Install failed and was reverted: verification failed: a file is missing');
    expect(fs.existsSync(adapter.targetFor(getCapability(sys, id)! as never, 'sandbox', sys.paths.sandboxHosts))).toBe(false);
    expect(events('install.failed')).toEqual([expect.objectContaining({ host: 'claude-code', scope: 'sandbox', error: 'verification failed: a file is missing', restoreProblem: null })]);
  });
});

describe('an installation that is looked for', () => {
  it('is missing, not ours, changed or right', () => {
    const { targetPath } = placed();
    const state = () => checkInstallations(sys, deps)[0].state;
    const mark = path.join(targetPath, '.synaptome.json');
    const kept = fs.readFileSync(mark);
    expect(state()).toBe('ok');
    fs.appendFileSync(path.join(targetPath, 'SKILL.md'), 'mine');
    expect(state()).toBe('modified');
    fs.rmSync(mark);
    expect(state()).toBe('not-ours');
    fs.rmSync(targetPath, { recursive: true });
    expect(state()).toBe('missing');
    fs.mkdirSync(targetPath);
    fs.writeFileSync(mark, kept);
    expect(state()).toBe('modified');
  });

  it('is put back with what was installed, and the repair is recorded', () => {
    const { id: at, targetPath } = placed();
    const before = fs.readFileSync(path.join(targetPath, 'SKILL.md'), 'utf8');
    expect(code(() => restoreMissingInstall(sys, deps, at))).toBe('conflict');
    fs.rmSync(targetPath, { recursive: true });
    sys.db.run('UPDATE installations SET tree_hash=NULL');
    expect(restoreMissingInstall(sys, deps, at)).toMatchObject({ id: at, state: 'ok' });
    expect(fs.readFileSync(path.join(targetPath, 'SKILL.md'), 'utf8')).toBe(before);
    expect(getInstallation(sys, at)).toMatchObject({ treeHash: expect.any(String), verifyDetail: expect.stringContaining('restored by repair') });
    expect(events('install.repaired')).toEqual([expect.objectContaining({ installationId: at, target: targetPath })]);
  });

  it('is not put back when it is not a live one of ours, or when nobody approves it any more', () => {
    const { id: at, targetPath } = placed();
    fs.rmSync(targetPath, { recursive: true });
    const set = (column: string, value: string) => sys.db.run(`UPDATE installations SET ${column}=? WHERE id=?`, value, at);
    expect(code(() => restoreMissingInstall(sys, deps, 'no-such'))).toBe('invalid');
    set('scope', 'external');
    expect(code(() => restoreMissingInstall(sys, deps, at))).toBe('invalid');
    set('scope', 'real');
    set('status', 'uninstalled');
    expect(code(() => restoreMissingInstall(sys, deps, at))).toBe('invalid');
    set('status', 'installed');
    sys.db.run("UPDATE capabilities SET status='rejected' WHERE id=?", id);
    expect(code(() => restoreMissingInstall(sys, deps, at))).toBe('not-approved');
    expect(fs.existsSync(targetPath)).toBe(false);
    set('scope', 'sandbox');
    expect(restoreMissingInstall(sys, deps, at).state).toBe('ok');
  });

  it('is not put back from a stored copy that was changed, or when the result is not right', () => {
    const { id: at, targetPath } = placed();
    fs.rmSync(targetPath, { recursive: true });
    expect(() => restoreMissingInstall(sys, withHost({ verify: () => ({ ok: false, detail: 'wrong' }) }), at)).toThrow('The files were not put back: verification failed: wrong');
    expect(fs.existsSync(targetPath)).toBe(false);
    fs.appendFileSync(path.join(getCapability(sys, id)!.snapshotPath!, 'SKILL.md'), 'changed');
    expect(() => restoreMissingInstall(sys, deps, at)).toThrow(/is missing or damaged; nothing was written/);
    expect(fs.existsSync(targetPath)).toBe(false);
  });

  it('is only removed when it is known and still ours', () => {
    expect(() => uninstall(sys, deps, 'no-such')).toThrow('No installation "no-such"');
    const { id: at, targetPath } = placed();
    fs.rmSync(path.join(targetPath, '.synaptome.json'));
    expect(code(() => uninstall(sys, deps, at, { force: true }))).toBe('conflict');
    expect(fs.existsSync(targetPath)).toBe(true);
  });

  it('is removed with a record of what happened', () => {
    const { id: at, targetPath } = placed();
    uninstall(sys, deps, at);
    expect(events('install.uninstalled')).toEqual([expect.objectContaining({ installationId: at, target: targetPath, restored: null, preserved: null })]);
    const again = install(sys, deps, id, sandbox);
    rollback(sys, deps, again.id);
    expect(events('install.rolled-back')).toEqual([expect.objectContaining({ installationId: again.id })]);
  });
});

it('only the owner brings an earlier version back into a real host', () => {
  const { id: at } = placed();
  const may = () => code(() => assertMayRollBack(sys, at, 'mcp')) !== 'passed';
  const set = (columns: string) => sys.db.run(`UPDATE installations SET ${columns}`);
  const refused = [];
  for (const scope of ['sandbox', 'real']) for (const earlier of ['previous_id=NULL, backup_path=NULL', "previous_id='i-0', backup_path=NULL", "previous_id=NULL, backup_path='b'"]) {
    set(`scope='${scope}', ${earlier}`);
    refused.push(may());
  }
  expect(refused).toEqual([false, false, false, false, true, true]);
  expect(code(() => assertMayRollBack(sys, at, 'owner-cli'))).toBe('passed');
});

it('a lock is taken over after ten minutes, also from a process that still runs', () => {
  const target = path.join(root, 'skills', 'notes');
  const held = (minutes: number) => sys.db.run('INSERT OR REPLACE INTO host_locks (lock_key, target, holder, pid, acquired_at) VALUES (?,?,?,?,?)', hostLockKey(target), target, 'another', process.pid, new Date(Date.now() - minutes * 60_000).toISOString());
  held(9);
  expect(code(() => withHostLock(sys, target, () => 'in', 50))).toBe('busy');
  held(11);
  expect(withHostLock(sys, target, () => 'in', 50)).toBe('in');
});

describe('a disk that refuses at any moment', { timeout: 60_000 }, () => {
  const notices = () => sys.db.all('SELECT title FROM notifications WHERE title=?', `Files of ${id} could not be deleted`);
  const all = () => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(root, path.join(f.parentPath, f.name)).replace(/\\/g, '/')).sort();

  const here = () => all().filter((f) => !f.includes('.removing-'));

  it.each(['install', 'uninstall', 'repair'])('%s leaves a state that is known, and can be done again', (step) => {
    uninstall(sys, deps, placed().id);
    const place = () => install(sys, deps, id, real);
    const before = here();
    const first = place();
    const installed = here();
    uninstall(sys, deps, first.id);
    expect(here()).toEqual(before);
    let failures = 0;
    let left = 0;
    for (let n = 1; ; n++) {
      const begun = step === 'install' ? null : place();
      if (step === 'repair') fs.rmSync(begun!.targetPath, { recursive: true });
      const work = { install: place, uninstall: () => uninstall(sys, deps, begun!.id), repair: () => restoreMissingInstall(sys, deps, begun!.id) }[step]!;
      const r = refuseAt(n, work);
      const known = checkInstallations(sys, deps);
      if (r.failed) {
        failures++;
        const now = here();
        expect([before, installed], `call ${n}: ${r.failed}`).toContainEqual(now);
        if (now.length === installed.length) expect(known, `call ${n}: ${r.failed}`).toMatchObject([{ state: 'ok' }]);
        else if (step !== 'repair') expect(known, `call ${n}: ${r.failed}`).toEqual([]);
        if (now.length === (step === 'uninstall' ? installed : before).length) expect(work, `call ${n}: ${r.failed}`).not.toThrow();
      }
      expect(here(), `call ${n}: ${r.failed}`).toEqual(step === 'uninstall' ? before : installed);
      if (all().length > here().length) {
        left++;
        expect(notices(), `call ${n}`).toHaveLength(left);
        expect(work, `call ${n}`).toThrow(/not installed/);
        place();
      }
      for (const c of checkInstallations(sys, deps)) uninstall(sys, deps, c.id);
      expect(all(), `call ${n}: ${r.failed}`).toEqual(before);
      if (r.calls < n) break;
    }
    expect(failures).toBeGreaterThan(0);
    expect(left).toBe(step === 'uninstall' ? 1 : 0);
  });
});
