import { execFile, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db, PRODUCT, openSystem } from '@synaptome/core';
import { npmCliScript, rollbackDatabasePlan } from '../src/commands/upgrade';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NPM_CLI = npmCliScript() ?? (() => { throw new Error('npm-cli.js not found for this Node'); })();
// Versions above the current one (a pre-release such as 0.3.0-beta.1 counts as its x.y.z base): newer whatever we ship.
const [MAJ, MIN, PATCH] = PRODUCT.version.replace(/-.*/, '').split('.').map(Number);
const at = (d: number) => `${MAJ}.${MIN}.${PATCH + d}`;
const NEXT = at(99);
const FORGED = at(97);
const WRONG = at(96);
const esc = (v: string) => v.replace(/\./g, '\\.');

describe("npm's script", () => {
  it('is found beside node.exe (Windows layout) and in <prefix>/lib/node_modules (Linux and macOS layout)', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-npmcli-'));
    const place = (rel: string) => {
      fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
      fs.writeFileSync(path.join(base, rel), '');
    };
    place('win/node_modules/npm/bin/npm-cli.js');
    place('unix/lib/node_modules/npm/bin/npm-cli.js');
    expect(npmCliScript(path.join(base, 'win', 'node.exe'))).toBe(path.join(base, 'win', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    expect(npmCliScript(path.join(base, 'unix', 'bin', 'node'))).toBe(path.join(base, 'unix', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    expect(npmCliScript(path.join(base, 'none', 'bin', 'node'))).toBeNull();
    expect(npmCliScript()).not.toBeNull(); // the Node running these tests has one
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe('rollback database rule', () => {
  it('keeps the database when the schema did not change, restores it only when nothing happened since, and otherwise refuses unless told', () => {
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 8, 150, false)).toEqual({ action: 'keep', newerEvents: 50 });
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 9, 100, false)).toEqual({ action: 'restore', newerEvents: 0 });
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 9, 103, false)).toEqual({ action: 'refuse', newerEvents: 3 });
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 9, 103, true)).toEqual({ action: 'restore', newerEvents: 3 });
  });

  it('an older version refuses to open a database written by a newer one', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-newer-'));
    openSystem(home).close();
    const db = new Db(path.join(home, PRODUCT.dbFile));
    db.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'from the future', '2030-01-01')");
    db.close();
    expect(() => openSystem(home)).toThrow(/schema version 999, written by a newer Synaptome/);
    fs.rmSync(home, { recursive: true, force: true });
  });
});

// Two real versions of the package, installed into a throw-away prefix exactly as npm would.
describe('upgrade and rollback of an installed copy', () => {
  let work: string;
  let tarballs: { current: string; next: string; broken: string };
  let prefix: string;
  let home: string;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(SYNAPTOME|DRELQAVO|TSX|NODE_OPTIONS)/.test(k)) env[k] = v;
  const launcher = () => path.join(prefix, 'node_modules', PRODUCT.bin, `${PRODUCT.bin}.mjs`);
  // Asynchronous, so the test worker stays responsive while npm installs run (long synchronous waits trip vitest's RPC timeout).
  const exec = (args: string[], opts: { cwd: string; env: Record<string, string> }) => new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => execFile(process.execPath, args, { ...opts, encoding: 'utf8', maxBuffer: 32 << 20 }, (e: any, stdout, stderr) => resolve({ status: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout, stderr })));
  const run = async (...args: string[]) => {
    const r = await exec([launcher(), '--home', home, ...args], { cwd: os.tmpdir(), env: { ...env, SYNAPTOME_CLAUDE_ROOT: path.join(work, 'no-claude') } });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
  };
  const pack = async (dir: string) => path.join(work, JSON.parse((await exec([NPM_CLI, 'pack', dir, '--json', '--pack-destination', work], { cwd: work, env: { ...env, npm_config_update_notifier: 'false' } })).stdout)[0].filename);

  beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-upgrade-'));
    const dist = path.join(work, 'dist');
    const b = await exec(['--disable-warning=ExperimentalWarning', '--import', 'tsx', path.join(ROOT, 'scripts', 'build.ts'), dist], { cwd: ROOT, env });
    if (b.status !== 0) throw new Error(b.stderr);
    // The "next" version: the same build with another version number (in the product identity and the manifest).
    const derive = (name: string, version: string, patch?: (cli: string) => string) => {
      const d = path.join(work, name);
      fs.cpSync(dist, d, { recursive: true });
      let cli = fs.readFileSync(path.join(d, 'cli.mjs'), 'utf8');
      const before = cli;
      cli = cli.replace(new RegExp(`(bin: "${PRODUCT.bin}",\\s*version: )"${PRODUCT.version.replace(/\./g, '\\.')}"`), `$1"${version}"`);
      if (cli === before) throw new Error('version not found in the bundle');
      fs.writeFileSync(path.join(d, 'cli.mjs'), patch ? patch(cli) : cli);
      const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
      fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ ...pkg, version }, null, 2));
      return d;
    };
    tarballs = {
      current: await pack(dist),
      next: await pack(derive('next', NEXT)),
      // A version that installs but cannot start: the upgrade must undo itself.
      broken: await pack(derive('broken', '0.2.98', (cli) => `throw new Error('broken build');\n${cli}`)),
    };
    prefix = path.join(work, 'prefix');
    fs.mkdirSync(prefix);
    home = path.join(work, 'home');
    const i = await exec([NPM_CLI, 'install', '--prefix', prefix, tarballs.current, '--offline', '--no-audit', '--no-fund'], { cwd: prefix, env: { ...env, npm_config_update_notifier: 'false' } });
    if (i.status !== 0) throw new Error(i.stderr);
  }, 180_000);
  afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

  it('a source checkout is told that upgrade applies to installed copies', () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'apps', 'cli', 'bin', 'synaptome.mjs'), '--home', path.join(work, 'src-home'), '--json', 'upgrade', 'x'], { encoding: 'utf8' });
    expect(r.status).toBe(3);
    expect(r.stdout).toMatch(/source checkout/);
    // Self-update never targets a development checkout (plan NG M9).
    const u = spawnSync(process.execPath, [path.join(ROOT, 'apps', 'cli', 'bin', 'synaptome.mjs'), '--home', path.join(work, 'src-home'), '--json', 'self-update', 'apply'], { encoding: 'utf8' });
    expect(u.status).toBe(3);
    expect(u.stdout).toMatch(/development checkout/);
  });

  it('upgrades in place, keeping the previous version and a database copy, then rolls back keeping the data', async () => {
    expect((await run('init')).code).toBe(0);
    expect((await run('config', 'set', 'ui.theme', 'dark')).code).toBe(0); // some data that must survive both ways
    const up = await run('--json', 'upgrade', tarballs.next);
    expect(up.code, up.out + up.err).toBe(0);
    expect(up.json).toMatchObject({ ok: true, from: PRODUCT.version, to: NEXT, status: 'completed' });
    expect(fs.existsSync(up.json.previousPackage)).toBe(true);
    expect(fs.existsSync(up.json.dbBackup)).toBe(true);
    expect((await run('--version')).out).toBe(NEXT);
    expect((await run('--json', 'doctor')).code).toBe(0);

    expect((await run('config', 'set', 'ui.theme', 'light')).code).toBe(0); // changed after the upgrade
    const back = await run('--json', 'upgrade', '--rollback');
    expect(back.code, back.out + back.err).toBe(0);
    expect(back.json).toMatchObject({ ok: true, version: PRODUCT.version, database: 'keep' });
    expect((await run('--version')).out).toBe(PRODUCT.version);
    expect((await run('--json', 'config', 'get', 'ui.theme')).out).toContain('light'); // nothing written after the upgrade was lost
    expect((await run('--json', 'upgrade', '--status')).json.records.map((r: any) => r.status)).toEqual(['rolled-back']);
  }, 180_000);

  it('a new version that does not start is removed again and the previous one put back', async () => {
    const r = await run('--json', 'upgrade', tarballs.broken);
    expect(r.code).toBe(1);
    expect(r.json.error.message).toMatch(/failed and was undone: the new version does not start/);
    expect((await run('--version')).out).toBe(PRODUCT.version);
    expect((await run('--json', 'doctor')).code).toBe(0);
    expect((await run('--json', 'upgrade', '--status')).json.records.at(-1)).toMatchObject({ status: 'failed-restored', from: PRODUCT.version });
  }, 180_000);

  // Update Center (plan NG M9): the same flow driven by a registry. A local registry serves the package document and
  // the package files, so npm's own integrity check runs exactly as against npmjs.org; the npm cache is a scratch folder.
  it('update check and apply go through the registry, npm rejects a package that does not match its published integrity, and a session started before the upgrade is shown on the old version', async () => {
    const sri = (f: string) => `sha512-${crypto.createHash('sha512').update(fs.readFileSync(f)).digest('base64')}`;
    let doc: any = {};
    const server = http.createServer((req, res) => {
      if (req.url === `/${PRODUCT.bin}`) return res.setHeader('content-type', 'application/json'), res.end(JSON.stringify(doc));
      const m = /^\/-\/([^/]+\.tgz)$/.exec(req.url ?? '');
      if (m && fs.existsSync(path.join(work, m[1]))) return res.setHeader('content-type', 'application/octet-stream'), res.end(fs.readFileSync(path.join(work, m[1])));
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const reg = `http://127.0.0.1:${(server.address() as any).port}/`;
    const manifest = JSON.parse(fs.readFileSync(path.join(work, 'next', 'package.json'), 'utf8'));
    const entry = (version: string, file: string, integrity = sri(file)) => ({ ...manifest, version, dist: { tarball: `${reg}-/${path.basename(file)}`, integrity } });
    const regEnv = { npm_config_registry: reg, npm_config_cache: path.join(work, 'npm-cache'), npm_config_update_notifier: 'false' };
    const runReg = async (...args: string[]) => {
      const r = await exec([launcher(), '--home', home, ...args], { cwd: os.tmpdir(), env: { ...env, ...regEnv, SYNAPTOME_CLAUDE_ROOT: path.join(work, 'no-claude') } });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
    };
    try {
      // 1a. A version whose served file does not match its published integrity: self-update downloads and checks it
      //     first, so the installed copy is never touched and no upgrade is started.
      const forged = `sha512-${crypto.createHash('sha512').update('bytes that were never published').digest('base64')}`;
      doc = { name: PRODUCT.bin, 'dist-tags': { latest: FORGED }, versions: { [FORGED]: entry(FORGED, tarballs.next, forged) } };
      const chk = await runReg('--json', 'self-update', 'check');
      expect(chk.json).toMatchObject({ current: PRODUCT.version, available: FORGED, newer: true, breaking: false, integrity: forged });
      const recordsBefore = (await runReg('--json', 'self-update', 'history')).json.length;
      const launcherBytes = fs.readFileSync(launcher());
      const bad = await runReg('--json', 'self-update', 'apply');
      expect(bad.code, bad.out + bad.err).toBe(3);
      expect(bad.json.error.message).toMatch(/does not match its published integrity .*nothing was installed/);
      expect(fs.readFileSync(launcher()).equals(launcherBytes)).toBe(true);
      expect((await runReg('--json', 'self-update', 'history')).json.length).toBe(recordsBefore);
      expect((await runReg('--version')).out).toBe(PRODUCT.version);

      // 1b. The same version through plain 'upgrade <spec>', which leaves the check to npm: npm rejects the file, may
      //     leave the package half written, and the restore must still end with a copy that starts (repeated, since
      //     how far npm gets before it stops varies).
      for (let i = 0; i < 3; i++) {
        const viaNpm = await runReg('--json', 'upgrade', `${PRODUCT.bin}@${FORGED}`);
        expect(viaNpm.code, viaNpm.out + viaNpm.err).toBe(1);
        expect(viaNpm.json.error.message).toMatch(new RegExp(`failed and was undone: npm install synaptome@${esc(FORGED)} failed.*integrity`, 'is'));
        const after = await runReg('--version');
        expect(after.out, `${viaNpm.json.error.message}\n${after.err}`).toBe(PRODUCT.version);
        // Which repair it took varies with how far npm got; reported for the evidence, not asserted.
        console.info(`[npm-integrity restore ${i + 1}] ${/half-written package folder was moved/.test(viaNpm.json.error.message) ? 'half-written copy moved aside, reinstalled afresh' : 'plain reinstall sufficed'}`);
      }

      // 1c. Metadata that names other, valid bytes (here the running version's own package, with its true integrity):
      //     the file passes the integrity check, npm installs it, and the upgrade sees that the installed version is not
      //     the one published under that number and undoes itself.
      doc = { name: PRODUCT.bin, 'dist-tags': { latest: WRONG }, versions: { [WRONG]: entry(WRONG, tarballs.current) } };
      const wrong = await runReg('--json', 'self-update', 'apply');
      expect(wrong.code, wrong.out + wrong.err).toBe(1);
      expect(wrong.json.error.message).toContain(`npm installed version ${PRODUCT.version}, not the requested ${WRONG}`);
      expect((await runReg('--version')).out).toBe(PRODUCT.version);

      // 2. A Claude Code session that started before the upgrade.
      const db = new Db(path.join(home, PRODUCT.dbFile));
      db.run('INSERT INTO host_sessions (id, host, project, started_at, last_seen_at) VALUES (?,?,?,?,?)', 'sess-before-upgrade', 'claude-code', work, new Date(Date.now() - 60_000).toISOString(), new Date().toISOString());
      db.close();

      // 3. The real next version: applied, and the version panel shows where everything stands.
      doc = { name: PRODUCT.bin, 'dist-tags': { latest: NEXT }, versions: { [NEXT]: entry(NEXT, tarballs.next) } };
      // Staging downloads and verifies, and installs nothing.
      const staged = await runReg('--json', 'self-update', 'stage');
      expect(staged.code, staged.out + staged.err).toBe(0);
      expect(staged.json).toMatchObject({ ok: true, available: NEXT, integrity: sri(tarballs.next) });
      expect(fs.readFileSync(staged.json.staged).equals(fs.readFileSync(tarballs.next))).toBe(true);
      expect((await runReg('--version')).out).toBe(PRODUCT.version);
      // A running service for this home holds it: apply refuses until it is stopped.
      const svc = new Db(path.join(home, PRODUCT.dbFile));
      svc.run("INSERT OR REPLACE INTO watch_state (id, owner, pid, host, started_at, heartbeat_at) VALUES ('discover', 'test-owner', 4242, 'h', ?, ?)", new Date().toISOString(), new Date().toISOString());
      svc.close();
      const busy = await runReg('--json', 'self-update', 'apply');
      expect(busy.code).toBe(3);
      expect(busy.json.error.message).toMatch(/service is running for this home \(process 4242\)/);
      const svc2 = new Db(path.join(home, PRODUCT.dbFile));
      svc2.run("UPDATE watch_state SET owner = NULL, stopped_at = ?, stop_reason = 'stopped' WHERE id = 'discover'", new Date().toISOString());
      svc2.close();
      const ok = await runReg('--json', 'self-update', 'apply');
      expect(ok.code, ok.out + ok.err).toBe(0);
      expect(ok.json).toMatchObject({ ok: true, from: PRODUCT.version, to: NEXT, status: 'completed' });
      expect(path.basename(ok.json.spec)).toBe(`${PRODUCT.bin}-${NEXT}.tgz`); // installed from the verified download
      const panel = (await runReg('--json', 'versions')).json;
      expect(panel.running).toMatchObject({ version: NEXT, where: 'installed package' });
      expect(panel.npm).toMatchObject({ latest: NEXT, integrity: { [NEXT]: sri(tarballs.next) } });
      expect(panel.schema.database).toBe(panel.schema.code);
      expect(panel.lastUpgrade).toMatchObject({ from: PRODUCT.version, to: NEXT, status: 'completed' });
      expect(panel.sessions.find((s: any) => s.id === 'sess-before-upgrade').note).toMatch(new RegExp(`runs ${PRODUCT.version.replace(/\./g, '\\.')} until restarted`));
      expect((await runReg('--json', 'self-update', 'check')).json).toMatchObject({ newer: false, note: 'up to date' });

      // 4. Back to the previous version, keeping the data.
      const back = await runReg('--json', 'self-update', 'rollback');
      expect(back.code, back.out + back.err).toBe(0);
      expect((await runReg('--version')).out).toBe(PRODUCT.version);
      // 1b three times and 1c failed and were undone; the applied version is marked rolled back.
      expect((await runReg('--json', 'self-update', 'history')).json.slice(-5).map((r: any) => r.status)).toEqual(['failed-restored', 'failed-restored', 'failed-restored', 'failed-restored', 'rolled-back']);
    } finally {
      server.close();
    }
  }, 300_000);
});