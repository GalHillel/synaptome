import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT, emit, listNotifications, tempSystem } from '@synaptome/core';
import { damagedDatabase } from '../src/ctx';
import { cachedVersionPanel, compareVersions, downloadVerified, isBreaking, launcherStaleness, launcherVersion, selfUpdateJob, updateCheck, versionPanel } from '../src/versions';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
let sys: ReturnType<typeof tempSystem>;
let work: string;
beforeEach(() => {
  sys = tempSystem();
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-versions-'));
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(work, { recursive: true, force: true });
});

const npmDoc = (latest: string | null, next?: string) => ({
  name: PRODUCT.bin,
  'dist-tags': { ...(latest ? { latest } : {}), ...(next ? { next } : {}) },
  versions: Object.fromEntries([latest, next].filter(Boolean).map((v) => [v, { version: v, dist: { integrity: `sha512-fake-${v}`, tarball: `https://registry.example/-/${PRODUCT.bin}-${v}.tgz` } }])),
});
const fakeFetch = (doc: unknown, status = 200) => {
  const urls: string[] = [];
  const f = async (url: string) => {
    urls.push(url);
    return { ok: status === 200, status, text: async () => JSON.stringify(doc) };
  };
  return Object.assign(f, { urls });
};
const fakeLauncher = (name: string, version: string) => {
  const dir = path.join(work, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: PRODUCT.bin, version }));
  fs.writeFileSync(path.join(dir, `${PRODUCT.bin}.mjs`), '');
  return path.join(dir, `${PRODUCT.bin}.mjs`);
};

describe('a damaged database', () => {
  it('is reported with its path and a safe next step, and nothing is written to it', () => {
    const home = path.join(work, 'damaged-home');
    fs.mkdirSync(home);
    const garbage = Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4080, 7)]);
    fs.writeFileSync(path.join(home, PRODUCT.dbFile), garbage);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'apps', 'cli', 'bin', `${PRODUCT.bin}.mjs`), '--home', home, '--json', 'status'], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    const err = JSON.parse(r.stdout).error;
    expect(err.message).toContain(`${path.join(home, PRODUCT.dbFile)} is damaged`);
    expect(err.message).toContain('Nothing was changed');
    expect(err.hint).toMatch(/copy the whole folder .* before anything else/);
    expect(fs.readFileSync(path.join(home, PRODUCT.dbFile)).equals(garbage)).toBe(true);
  });
  it('says "two data folders", not "damaged", when a Windows app package keeps its own copy (D-066)', () => {
    const copies = () => ({ redirected: false, copies: [{ package: 'Claude', path: 'P' }] });
    const e = damagedDatabase({ code: 'ERR_SQLITE_ERROR', errcode: 11, errstr: 'database disk image is malformed' }, work, copies)!;
    expect(e.message).toMatch(/mix of two .* data folders/);
    expect(e.message).not.toContain('is damaged');
    expect(e.hint).toContain('"Claude"');
    expect(damagedDatabase({ code: 'ERR_SQLITE_ERROR', errcode: 26, errstr: 'file is not a database' }, work, copies)!.message).toContain('is damaged');
  });
  it('leaves other errors alone', () => {
    expect(damagedDatabase(new Error('other'))).toBeNull();
    expect(damagedDatabase({ code: 'ERR_SQLITE_ERROR', errcode: 5, message: 'database is locked' })).toBeNull();
    expect(damagedDatabase({ code: 'ERR_SQLITE_ERROR', errcode: 26, errstr: 'file is not a database' }, work)?.message).toMatch(/is damaged \(SQLite: file is not a database\)/);
  });
});

describe('version order and breaking changes', () => {
  it('orders releases numerically and puts a pre-release before its release', () => {
    expect(compareVersions('0.2.10', '0.2.9')).toBeGreaterThan(0);
    expect(compareVersions('0.3.0-beta.2', '0.3.0')).toBeLessThan(0);
    expect(compareVersions('0.3.0-beta.10', '0.3.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('2.0.0-rc-1.2', '2.0.0-rc-1.1')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0+build-1', '2.0.0')).toBe(0);
  });
  it('treats a major change, or a 0.x minor change, as breaking', () => {
    expect(isBreaking('0.2.1', '0.2.5')).toBe(false);
    expect(isBreaking('0.2.1', '0.3.0')).toBe(true);
    expect(isBreaking('1.2.0', '1.9.0')).toBe(false);
    expect(isBreaking('1.2.0', '2.0.0')).toBe(true);
  });
});

describe('launchers of connected projects', () => {
  it('reads the version of the package a launcher belongs to, skipping workspace packages', () => {
    expect(launcherVersion(fakeLauncher('a', '0.1.9'))).toBe('0.1.9');
    const root = path.join(work, 'checkout');
    fs.mkdirSync(path.join(root, 'apps', 'cli', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: PRODUCT.bin, version: '0.2.7' }));
    fs.writeFileSync(path.join(root, 'apps', 'cli', 'package.json'), JSON.stringify({ name: `@${PRODUCT.bin}/cli`, version: '0.1.0' }));
    expect(launcherVersion(path.join(root, 'apps', 'cli', 'bin', `${PRODUCT.bin}.mjs`))).toBe('0.2.7');
  });

  it('marks a bridge stale when its launcher is gone, unrecorded, or another version; current when it is this copy', () => {
    const running = fakeLauncher('running', PRODUCT.version);
    expect(launcherStaleness({ present: true, launcher: running, old: false }, running)).toBeNull();
    expect(launcherStaleness({ present: true, launcher: fakeLauncher('same', PRODUCT.version), old: false }, running)).toBeNull();
    expect(launcherStaleness({ present: true, launcher: fakeLauncher('old', '0.1.0'), old: false }, running)).toMatch(/starts version 0\.1\.0/);
    expect(launcherStaleness({ present: true, launcher: path.join(work, 'deleted', 'x.mjs'), old: false }, running)).toMatch(/no longer exists/);
    expect(launcherStaleness({ present: true, launcher: null, old: false }, running)).toMatch(/no launcher recorded/);
    expect(launcherStaleness({ present: false, launcher: null, old: false }, running)).toMatch(/record is gone/);
    const older = fakeLauncher('older', '0.1.0');
    if (process.platform !== 'linux') expect(launcherStaleness({ present: true, launcher: older.toUpperCase(), old: false }, older)).toBeNull();
  });
});

describe('version panel', () => {
  it('shows npm tags with integrity, the schema, the service version and sessions started before the last upgrade', async () => {
    const f = fakeFetch(npmDoc('0.2.5', '0.3.0-beta.1'));
    sys.db.run("INSERT INTO watch_state (id, owner, pid, started_at, heartbeat_at) VALUES ('discover', 'o', ?, '2026-11-18T09:00:00Z', ?)", process.pid, new Date().toISOString());
    emit(sys.db, 'watch.started', 'discover', { pid: 1, version: '0.2.0' }, 'watch');
    fs.writeFileSync(path.join(sys.home, 'upgrades.json'), JSON.stringify([{ from: '0.2.0', to: PRODUCT.version, spec: 'x', at: '2026-11-18T12:00:00.000Z', status: 'completed' }]));
    const now = new Date().toISOString();
    const session = (id: string, started: string, ended: string | null = null) => sys.db.run('INSERT INTO host_sessions (id, host, project, started_at, last_seen_at, ended_at) VALUES (?,?,?,?,?,?)', id, 'claude-code', 'p', started, now, ended);
    session('before-upgrade', '2026-11-18T11:00:00.000Z');
    session('after-upgrade', '2026-11-18T13:00:00.000Z');
    session('ended', '2026-11-18T10:00:00.000Z', now);
    sys.db.run('INSERT INTO host_sessions (id, host, project, started_at, last_seen_at) VALUES (?,?,?,?,?)', 'no-start-recorded', 'claude-code', 'p', null, now);
    sys.db.run("INSERT INTO host_events (session_id, ts, event) VALUES ('no-start-recorded', '2026-11-18T11:30:00.000Z', 'UserPromptSubmit')");
    emit(sys.db, 'bridge.initialised', path.join(work, 'gone-project'), {});

    const p = await versionPanel(sys, { fetchImpl: f, launcher: fakeLauncher('running', PRODUCT.version) });
    expect(f.urls).toEqual([`https://registry.npmjs.org/${PRODUCT.bin}`]);
    expect(p.npm).toEqual({
      latest: '0.2.5',
      next: '0.3.0-beta.1',
      integrity: { '0.2.5': 'sha512-fake-0.2.5', '0.3.0-beta.1': 'sha512-fake-0.3.0-beta.1' },
      tarball: { '0.2.5': `https://registry.example/-/${PRODUCT.bin}-0.2.5.tgz`, '0.3.0-beta.1': `https://registry.example/-/${PRODUCT.bin}-0.3.0-beta.1.tgz` },
    });
    expect(p.running).toMatchObject({ version: PRODUCT.version, where: 'development checkout' });
    expect(p.schema.database).toBe(p.schema.code);
    expect(p.service).toMatchObject({ state: 'running', version: '0.2.0' });
    expect(p.lastUpgrade).toMatchObject({ from: '0.2.0', to: PRODUCT.version });
    const notes = Object.fromEntries(p.sessions.map((s) => [s.id, s.note]));
    expect(Object.keys(notes).sort()).toEqual(['after-upgrade', 'before-upgrade', 'no-start-recorded']);
    expect(notes['before-upgrade']).toMatch(/^started before the upgrade .*runs 0\.2\.0 until restarted/);
    expect(notes['no-start-recorded']).toMatch(/^seen before the upgrade .*runs 0\.2\.0 until restarted/);
    expect(notes['after-upgrade']).toBeNull();
    expect(p.projects).toEqual([expect.objectContaining({ dir: path.join(work, 'gone-project'), stale: expect.stringMatching(/record is gone/) })]);
  });

  it('says that the service does not answer when it was killed or its last sign of life is old', async () => {
    const state = async (pid: number, seen: string) => {
      sys.db.run("INSERT OR REPLACE INTO watch_state (id, owner, pid, host, started_at, heartbeat_at) VALUES ('discover', 'o', ?, ?, '2026-11-18T09:00:00Z', ?)", pid, os.hostname(), seen);
      return (await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc('1.0.0')) })).service;
    };
    const now = new Date().toISOString();
    const killed = spawnSync(process.execPath, ['-e', '']).pid;
    expect(await state(process.pid, now)).toMatchObject({ state: 'running', since: '2026-11-18T09:00:00Z' });
    expect(await state(killed, now)).toMatchObject({ state: 'not responding', since: now });
    expect(await state(process.pid, '2026-11-18T10:00:00Z')).toMatchObject({ state: 'not responding', since: '2026-11-18T10:00:00Z' });
  });

  it('names the version that an old session started with, also after two upgrades', async () => {
    const upgrade = (from: string, to: string, at: string, status = 'completed') => ({ from, to, spec: 'x', at, status });
    fs.writeFileSync(path.join(sys.home, 'upgrades.json'), JSON.stringify([
      upgrade('0.9.0', '1.0.0', '2026-11-01T12:00:00.000Z'),
      upgrade('1.0.0', '1.1.0', '2026-11-10T12:00:00.000Z', 'failed'),
      upgrade('1.0.0', '1.1.0', '2026-11-18T12:00:00.000Z'),
      upgrade('1.1.0', '1.2.0', '2026-11-20T12:00:00.000Z'),
    ]));
    for (const [id, at] of [['first', '2026-11-05T11:00:00.000Z'], ['second', '2026-11-19T11:00:00.000Z']]) {
      sys.db.run('INSERT INTO host_sessions (id, host, project, started_at, last_seen_at) VALUES (?,?,?,?,?)', id, 'claude-code', 'p', at, new Date().toISOString());
    }
    const { sessions } = await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc('1.2.0')) });
    const notes = Object.fromEntries(sessions.map((s) => [s.id, s.note]));
    expect(notes.first).toMatch(/upgrade 1\.0\.0 -> 1\.1\.0 .*runs 1\.0\.0 until/);
    expect(notes.second).toMatch(/upgrade 1\.1\.0 -> 1\.2\.0 .*runs 1\.1\.0 until/);
  });

  it('reports an unreachable registry instead of failing', async () => {
    const p = await versionPanel(sys, { fetchImpl: fakeFetch({}, 503) });
    expect(p.npm).toMatchObject({ latest: null, error: 'the npm registry answered 503' });
    expect(updateCheck(sys, p).note).toMatch(/could not read the npm registry/);
  });

  it('asks again soon after the registry could not be reached, and not again while it holds an answer', async () => {
    let up = false;
    let asked = 0;
    const panel = cachedVersionPanel(sys, 600_000, async () => {
      asked++;
      return { ok: up, status: up ? 200 : 503, text: async () => JSON.stringify(npmDoc('9.0.0')) };
    });
    expect((await panel()).npm.error).toMatch(/503/);
    up = true;
    expect((await panel()).npm.latest).toBe('9.0.0');
    await panel();
    expect(asked).toBe(2);
  });

  it('an update check without the registry ends as unavailable, and a damaged history is named without hiding the rest', () => {
    fs.writeFileSync(path.join(sys.home, 'upgrades.json'), '[{"from": "1.0');
    const cli = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'apps', 'cli', 'bin', `${PRODUCT.bin}.mjs`), '--home', sys.home, '--json', ...args], { encoding: 'utf8', env: { ...process.env, npm_config_registry: 'http://127.0.0.1:9/' } });
      return { code: r.status, json: JSON.parse(r.stdout) };
    };
    expect(cli('self-update', 'check')).toMatchObject({ code: 5, json: { ok: false, available: null } });
    expect(cli('versions')).toMatchObject({ code: 0, json: { running: { version: PRODUCT.version }, lastUpgrade: null, historyProblem: expect.stringContaining('upgrades.json') } });
    expect(cli('upgrade', '--status')).toMatchObject({ code: 1, json: { error: { message: expect.stringContaining('upgrades.json'), hint: expect.stringMatching(/rename/) } } });
  });
});

describe('update check', () => {
  it('notifies once per newer version, flags breaking versions, and installs nothing', async () => {
    const [maj, min, patch] = PRODUCT.version.replace(/-.*/, '').split('.').map(Number);
    const compatible = `${maj}.${min}.${patch + 1}`;
    const breaking = maj === 0 ? `0.${min + 1}.0` : `${maj + 1}.0.0`;
    const r1 = updateCheck(sys, await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc(compatible)) }));
    expect(r1).toMatchObject({ available: compatible, newer: true, breaking: false, integrity: `sha512-fake-${compatible}` });
    updateCheck(sys, await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc(compatible)) }));
    expect(listNotifications(sys).filter((n) => n.kind === 'update')).toHaveLength(1);
    const r2 = updateCheck(sys, await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc(breaking)) }));
    expect(r2).toMatchObject({ newer: true, breaking: true });
    expect(listNotifications(sys).find((n) => n.title.includes(breaking))?.level).toBe('action');
    expect(updateCheck(sys, await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc(PRODUCT.version)) })).note).toBe('up to date');
  });

  it('the beta channel takes next only when it is ahead of latest', async () => {
    const p1 = await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc('9.0.0', '9.1.0-beta.1')) });
    expect(updateCheck(sys, p1, 'beta').available).toBe('9.1.0-beta.1');
    expect(updateCheck(sys, p1, 'stable').available).toBe('9.0.0');
    const p2 = await versionPanel(sys, { fetchImpl: fakeFetch(npmDoc('9.2.0', '9.1.0-beta.1')) });
    expect(updateCheck(sys, p2, 'beta').available).toBe('9.2.0');
  });

  it('keeps a downloaded package only when it matches the published integrity', async () => {
    const bytes = Buffer.from('package bytes');
    const sri = `sha512-${crypto.createHash('sha512').update(bytes).digest('base64')}`;
    const serve = (b: Buffer, status = 200) => async () => ({ ok: status === 200, status, arrayBuffer: async () => new Uint8Array(b).buffer });
    const dir = path.join(work, 'downloads');
    const file = await downloadVerified('https://registry.example/-/pkg-1.0.0.tgz', sri, dir, serve(bytes));
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    expect(path.basename(file)).toBe('pkg-1.0.0.tgz');
    const sha1 = `sha1-${crypto.createHash('sha1').update(bytes).digest('base64')}`;
    await expect(downloadVerified('https://registry.example/-/pkg-1.0.1.tgz', `${sha1} sha512-bm9wZQ== ${sri}`, dir, serve(bytes))).resolves.toMatch(/pkg-1\.0\.1\.tgz$/);
    await expect(downloadVerified('https://registry.example/-/pkg-1.0.2.tgz', sha1, dir, serve(bytes))).resolves.toMatch(/pkg-1\.0\.2\.tgz$/);
    await expect(downloadVerified('https://registry.example/-/pkg-1.0.3.tgz', `${sha1} sha512-bm9wZQ==`, dir, serve(bytes))).rejects.toThrow(/does not match its published integrity/);
    await expect(downloadVerified('https://registry.example/-/pkg-1.0.4.tgz', 'md5-bm9wZQ==', dir, serve(bytes))).rejects.toThrow(/does not match its published integrity/);
    await expect(downloadVerified('https://registry.example/-/pkg-2.0.0.tgz', sri, dir, serve(Buffer.from('other bytes')))).rejects.toThrow(/does not match its published integrity/);
    expect(fs.existsSync(path.join(dir, 'pkg-2.0.0.tgz'))).toBe(false);
    await expect(downloadVerified('https://registry.example/-/pkg-3.0.0.tgz', sri, dir, serve(bytes, 404))).rejects.toThrow(/answered 404/);
  });

  it('gives a package of 200 MB time to arrive at one megabit a second', async () => {
    const limit = vi.spyOn(AbortSignal, 'timeout');
    const bytes = Buffer.from('package');
    const sri = `sha512-${crypto.createHash('sha512').update(bytes).digest('base64')}`;
    await downloadVerified('https://registry.example/-/pkg-1.0.0.tgz', sri, work, async () => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array(bytes).buffer }));
    expect(limit.mock.calls.at(-1)![0]).toBeGreaterThanOrEqual((200 * 8) * 1000);
    limit.mockRestore();
  });

  it('runs as a daily service job', async () => {
    const job = selfUpdateJob(sys, fakeFetch(npmDoc(PRODUCT.version)));
    expect([job.id, job.cadence]).toEqual(['self-update', 'daily']);
    expect(await job.run()).toMatch(/up to date/);
    await expect(selfUpdateJob(sys, fakeFetch({}, 503)).run()).rejects.toThrow(/npm registry answered 503/);
  });
});
