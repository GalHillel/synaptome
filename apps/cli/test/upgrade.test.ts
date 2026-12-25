import { execFile, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db, PRODUCT, openSystem } from '@synaptome/core';
import { readNote, writeNote } from '../src/ranker-client';
import { type UpgradeRecord, dropOldCopies, failedChecks, locateInstallation, npmCliScript, packageSpec, readRecords, rollbackDatabasePlan, upgradeToUndo } from '../src/commands/upgrade';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NPM_CLI = npmCliScript() ?? (() => { throw new Error('npm-cli.js not found for this Node'); })();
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
    expect(npmCliScript()).not.toBeNull();
    fs.rmSync(base, { recursive: true, force: true });
  });
});

describe('where and what npm installs', () => {
  let base: string;
  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-where-'));
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  it('finds the prefix npm needs for a global copy on Linux and macOS, for one on Windows and for a local one', () => {
    const place = (...dir: string[]) => {
      const pkg = path.join(base, ...dir, 'node_modules', PRODUCT.bin);
      fs.mkdirSync(pkg, { recursive: true });
      fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: PRODUCT.bin, version: '1.0.0' }));
      return path.join(pkg, `${PRODUCT.bin}.mjs`);
    };
    const unix = place('usr', 'lib');
    expect(locateInstallation(unix, 'linux')).toMatchObject({ prefix: path.join(base, 'usr'), layout: 'global' });
    expect(locateInstallation(unix, 'darwin')).toMatchObject({ prefix: path.join(base, 'usr'), layout: 'global' });
    expect(locateInstallation(unix, 'win32')).toMatchObject({ prefix: path.join(base, 'usr', 'lib'), layout: 'global' });
    const local = place('work', 'lib');
    fs.mkdirSync(path.join(base, 'work', 'lib', 'node_modules', '.bin'));
    fs.writeFileSync(path.join(base, 'work', 'lib', 'node_modules', '.bin', PRODUCT.bin), '');
    expect(locateInstallation(local, 'linux')).toMatchObject({ prefix: path.join(base, 'work', 'lib'), layout: 'local' });
  });

  it('asks npm for this package only, whatever form the version has', () => {
    for (const v of ['latest', 'beta', '1.1.0', '^1.1.0', '2.0.0-rc.1']) expect(packageSpec(v)).toBe(`${PRODUCT.bin}@${v}`);
    expect(packageSpec(`${PRODUCT.bin}@1.1.0`)).toBe(`${PRODUCT.bin}@1.1.0`);
    expect(packageSpec(PRODUCT.bin)).toBe(`${PRODUCT.bin}@latest`);
    const file = path.join(base, 'copy.tgz');
    fs.writeFileSync(file, '');
    expect(packageSpec(file)).toBe(file);
    for (const other of ['left-pad@1.0.0', '@scope/thing', 'someone/repo', 'git+https://example.com/x.git', path.join(base, 'missing.tgz'), base, '1.0.0 --global', '']) expect(() => packageSpec(other), other).toThrow(/is not a version of synaptome|no such file/);
  });

  it('names a damaged history file and leaves it as it is', () => {
    const home = fs.mkdtempSync(path.join(base, 'home-'));
    fs.writeFileSync(path.join(home, 'upgrades.json'), '[{"from": "1.0');
    expect(() => readRecords(home)).toThrow(path.join(home, 'upgrades.json'));
    expect(fs.readFileSync(path.join(home, 'upgrades.json'), 'utf8')).toBe('[{"from": "1.0');
  });
});

describe('rollback database rule', () => {
  it('keeps the database when the schema did not change, restores it only when nothing happened since, and otherwise refuses unless told', () => {
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 8, 150, false)).toEqual({ action: 'keep', newerEvents: 50 });
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 9, 100, false)).toEqual({ action: 'restore', newerEvents: 0 });
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 9, 103, false)).toEqual({ action: 'refuse', newerEvents: 3 });
    expect(rollbackDatabasePlan({ fromSchema: 8, eventsAfter: 100 }, 9, 103, true)).toEqual({ action: 'restore', newerEvents: 3 });
  });

  it('undoes the upgrade that is in place, also one that was cut off, and never skips to an older one', () => {
    const rec = (from: string, to: string | null, status: UpgradeRecord['status'], more: Partial<UpgradeRecord> = {}) => ({ from, to, status, spec: to ?? 'latest', fromSchema: 5, toSchema: 5, previousPackage: '', dbBackup: '', eventsBefore: 10, eventsAfter: 12, prefix: '', layout: 'global', at: '', ...more }) as UpgradeRecord;
    const first = rec('1.0.0', '1.1.0', 'completed');
    const cut = rec('1.1.0', null, 'started', { eventsAfter: null, toSchema: null });
    expect(upgradeToUndo([first], '1.1.0', 5)).toBe(first);
    expect(upgradeToUndo([first, cut], '1.2.0', 6)).toBe(cut);
    expect(upgradeToUndo([first, cut], '1.1.0', 6)).toBe(cut);
    expect(upgradeToUndo([first, cut], '1.1.0', 5)).toBe(first);
    expect(upgradeToUndo([first, rec('1.1.0', '1.2.0', 'failed-unrestored')], '1.2.0', 5)?.from).toBe('1.1.0');
    expect(upgradeToUndo([first, rec('1.1.0', '1.2.0', 'failed-restored'), rec('1.1.0', '1.2.0', 'rolled-back')], '1.1.0', 5)).toBe(first);
    expect(upgradeToUndo([], '1.1.0', 5)).toBeNull();
    expect(() => upgradeToUndo([first], '1.3.0', 5)).toThrow(/1\.3\.0 .*not installed by an upgrade/);
    expect(rollbackDatabasePlan(cut, 6, 14, false)).toEqual({ action: 'refuse', newerEvents: 4 });
  });

  it('names the checks that failed, and nothing when the answer is not a report', () => {
    const checks = [{ label: 'Node.js runtime', status: 'ok', detail: 'v24' }, { label: 'Database schema', status: 'fail', detail: 'version 999 of 25' }, { label: 'Hosts', status: 'warn', detail: 'none' }];
    expect(failedChecks(JSON.stringify({ checks }))).toBe('Database schema: version 999 of 25');
    expect(failedChecks('Error: no report')).toBe('');
  });

  it('keeps the packages of the last three upgrades and removes only its own older ones', () => {
    const versions = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-copies-'));
    const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-copies-')), 'mine.tgz');
    const files = ['1', '2', '3', '4', '5'].map((n) => path.join(versions, `${n}.tgz`));
    for (const f of [...files, outside]) fs.writeFileSync(f, 'x');
    const used = [outside, files[0], files[1], files[2], files[3], files[1]].map((previousPackage) => ({ previousPackage }) as UpgradeRecord);
    const kept = path.join(versions, `${PRODUCT.bin}-1.0.0.tgz`);
    for (const f of [kept, path.join(versions, `${PRODUCT.bin}-1.5.0.tgz`), path.join(versions, 'half-written-notes')]) fs.writeFileSync(f, 'x');
    fs.mkdirSync(path.join(versions, 'half-written-17', 'package'), { recursive: true });
    dropOldCopies(versions, [...used.slice(0, -1), { previousPackage: kept } as UpgradeRecord, used.at(-1)!]);
    expect(fs.readdirSync(versions).sort()).toEqual(['2.tgz', '4.tgz', '5.tgz', 'half-written-notes', path.basename(kept)].sort());
    expect(fs.existsSync(outside)).toBe(true);
    for (const d of [versions, path.dirname(outside)]) fs.rmSync(d, { recursive: true });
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

describe('upgrade and rollback of an installed copy', () => {
  let work: string;
  let tarballs: { current: string; next: string; broken: string; migrating: string; spoiled: string; other: string };
  let prefix: string;
  let home: string;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(SYNAPTOME|DRELQAVO|TSX|NODE_OPTIONS)/.test(k)) env[k] = v;
  const launcher = () => path.join(prefix, 'node_modules', PRODUCT.bin, `${PRODUCT.bin}.mjs`);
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
    for (const model of ['encoder', 'language']) fs.rmSync(path.join(dist, model), { recursive: true, force: true });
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
    const migrates = (cli: string) => cli.replace(/\bMIGRATIONS = \[/, (m) => `${m}{ version: 999, name: 'later', sql: 'CREATE TABLE later (a);' },`).replace(/\bDATABASE_VERSION = \d+/, 'DATABASE_VERSION = 999');
    tarballs = {
      current: await pack(dist),
      next: await pack(derive('next', NEXT)),
      migrating: await pack(derive('migrating', at(98), migrates)),
      spoiled: await pack(derive('spoiled', at(95), (cli) => `if (process.argv.includes('doctor')) { process.once('exit', () => (process.exitCode = 1)); }\n${migrates(cli)}`)),
      other: await pack((() => {
        const d = path.join(work, 'other');
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'not-this-one', version: '1.0.0' }));
        return d;
      })()),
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
    const u = spawnSync(process.execPath, [path.join(ROOT, 'apps', 'cli', 'bin', 'synaptome.mjs'), '--home', path.join(work, 'src-home'), '--json', 'self-update', 'apply'], { encoding: 'utf8' });
    expect(u.status).toBe(3);
    expect(u.stdout).toMatch(/development checkout/);
  });

  it('upgrades in place, keeping the previous version and a database copy, then rolls back keeping the data', async () => {
    expect((await run('init')).code).toBe(0);
    expect((await run('config', 'set', 'ui.theme', 'dark')).code).toBe(0);
    const up = await run('--json', 'upgrade', tarballs.next);
    expect(up.code, up.out + up.err).toBe(0);
    expect(up.json).toMatchObject({ ok: true, from: PRODUCT.version, to: NEXT, status: 'completed' });
    expect(fs.existsSync(up.json.previousPackage)).toBe(true);
    expect(fs.existsSync(up.json.dbBackup)).toBe(true);
    expect((await run('--version')).out).toBe(NEXT);
    expect((await run('--json', 'doctor')).code).toBe(0);

    expect((await run('config', 'set', 'ui.theme', 'light')).code).toBe(0);
    const back = await run('--json', 'upgrade', '--rollback');
    expect(back.code, back.out + back.err).toBe(0);
    expect(back.json).toMatchObject({ ok: true, version: PRODUCT.version, database: 'keep' });
    expect((await run('--version')).out).toBe(PRODUCT.version);
    expect((await run('--json', 'config', 'get', 'ui.theme')).out).toContain('light');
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

  it('a package file of another program is refused before anything is installed', async () => {
    const r = await run('--json', 'upgrade', tarballs.other);
    expect([r.code, r.json.error.message]).toEqual([2, expect.stringContaining('not-this-one')]);
    expect(fs.existsSync(path.join(prefix, 'node_modules', 'not-this-one'))).toBe(false);
  }, 60_000);

  it('a version that changes the database waits until no other program has it open, on the way there and back', async () => {
    const file = path.join(home, PRODUCT.dbFile);
    const schema = () => {
      const db = new Db(file);
      try {
        return db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')!.v;
      } finally {
        db.close();
      }
    };
    const before = schema();
    const whileOpen = async (...args: string[]) => {
      const other = new Db(file);
      other.get('SELECT 1 FROM settings');
      try {
        return await run('--json', ...args);
      } finally {
        other.close();
      }
    };
    const there = await whileOpen('upgrade', tarballs.migrating);
    expect([there.code, there.json.error.message]).toEqual([3, expect.stringMatching(/another program has .* open/)]);
    expect([(await run('--version')).out, schema()]).toEqual([PRODUCT.version, before]);

    const up = await run('--json', 'upgrade', tarballs.migrating);
    expect(up.json, up.out + up.err).toMatchObject({ ok: true, to: at(98), toSchema: 999 });
    const back = await whileOpen('upgrade', '--rollback', '--discard-newer-data');
    expect([back.code, back.json.error.message]).toEqual([3, expect.stringMatching(/another program has .* open/)]);
    expect([(await run('--version')).out, schema()]).toEqual([at(98), 999]);

    const inTheWay = `${file}.part`;
    fs.mkdirSync(inTheWay);
    const full = await run('--json', 'upgrade', '--rollback', '--discard-newer-data');
    expect([full.code, full.json.error.message]).toEqual([1, expect.stringMatching(/Nothing was rolled back; .*the database could not be replaced/)]);
    expect([(await run('--version')).out, schema(), readRecords(home).at(-1)!.status]).toEqual([at(98), 999, 'completed']);
    fs.rmdirSync(inTheWay);

    const records = readRecords(home);
    const kept = records.at(-1)!.previousPackage;
    const good = fs.readFileSync(kept);
    fs.writeFileSync(kept, 'cut short');
    const failed = await run('--json', 'upgrade', '--rollback', '--discard-newer-data');
    expect([failed.code, failed.json.error.message]).toEqual([1, expect.stringMatching(/Nothing was rolled back/)]);
    expect([(await run('--version')).out, schema(), readRecords(home).at(-1)!.status]).toEqual([at(98), 999, 'completed']);
    fs.writeFileSync(kept, good);

    fs.writeFileSync(path.join(home, 'upgrades.json'), JSON.stringify([...records.slice(0, -1), { ...records.at(-1), prefix: path.join(work, 'elsewhere') }]));
    const wrongCopy = await run('--json', 'upgrade', '--rollback', '--discard-newer-data');
    expect([wrongCopy.code, wrongCopy.json.error.message]).toEqual([3, expect.stringContaining(path.join(work, 'elsewhere'))]);
    fs.writeFileSync(path.join(home, 'upgrades.json'), JSON.stringify(records));

    const older = { ...records.at(-1), from: '0.0.1', to: PRODUCT.version, previousPackage: tarballs.next };
    fs.writeFileSync(path.join(home, 'upgrades.json'), JSON.stringify([older, { ...records.at(-1), to: null, toSchema: null, eventsAfter: null, status: 'started' }]));

    const ok = await run('--json', 'upgrade', '--rollback', '--discard-newer-data');
    expect(ok.json, ok.out + ok.err).toMatchObject({ ok: true, version: PRODUCT.version, database: 'restore', doctor: 'ok' });
    expect(schema()).toBe(before);
    const aside = new Db(ok.json.keptAt);
    expect(aside.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')!.v).toBe(999);
    aside.close();
    fs.rmSync(path.join(home, 'upgrades.json'));

    const undone = await run('--json', 'upgrade', tarballs.spoiled);
    expect([undone.code, undone.json.error.message]).toEqual([1, expect.stringMatching(/failed and was undone: [^]*database restored from before the upgrade/)]);
    expect([(await run('--version')).out, schema()]).toEqual([PRODUCT.version, before]);
    fs.mkdirSync(inTheWay);
    const half = await run('--json', 'upgrade', tarballs.spoiled);
    const { dbBackup } = readRecords(home).at(-1)!;
    expect([half.code, half.json.error.message]).toEqual([1, expect.stringMatching(/could not be put back [^]*put this copy back as/)]);
    expect(half.json.error.message).toContain(dbBackup);
    fs.rmdirSync(inTheWay);
    fs.copyFileSync(dbBackup, file);
    expect([(await run('--version')).out, schema(), (await run('--json', 'doctor')).code]).toEqual([PRODUCT.version, before, 0]);
    fs.rmSync(path.join(home, 'upgrades.json'));
  }, 400_000);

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

      for (let i = 0; i < 3; i++) {
        const viaNpm = await runReg('--json', 'upgrade', `${PRODUCT.bin}@${FORGED}`);
        expect(viaNpm.code, viaNpm.out + viaNpm.err).toBe(1);
        expect(viaNpm.json.error.message).toMatch(new RegExp(`failed and was undone: npm install synaptome@${esc(FORGED)} failed.*integrity`, 'is'));
        const after = await runReg('--version');
        expect(after.out, `${viaNpm.json.error.message}\n${after.err}`).toBe(PRODUCT.version);
        console.info(`[npm-integrity restore ${i + 1}] ${/half-written package folder was moved/.test(viaNpm.json.error.message) ? 'half-written copy moved aside, reinstalled afresh' : 'plain reinstall sufficed'}`);
      }

      doc = { name: PRODUCT.bin, 'dist-tags': { latest: WRONG }, versions: { [WRONG]: entry(WRONG, tarballs.current) } };
      const wrong = await runReg('--json', 'self-update', 'apply');
      expect(wrong.code, wrong.out + wrong.err).toBe(1);
      expect(wrong.json.error.message).toContain(`npm installed version ${PRODUCT.version}, not the requested ${WRONG}`);
      expect((await runReg('--version')).out).toBe(PRODUCT.version);

      const db = new Db(path.join(home, PRODUCT.dbFile));
      db.run('INSERT INTO host_sessions (id, host, project, started_at, last_seen_at) VALUES (?,?,?,?,?)', 'sess-before-upgrade', 'claude-code', work, new Date(Date.now() - 60_000).toISOString(), new Date().toISOString());
      db.close();

      doc = { name: PRODUCT.bin, 'dist-tags': { latest: NEXT }, versions: { [NEXT]: entry(NEXT, tarballs.next) } };
      const staged = await runReg('--json', 'self-update', 'stage');
      expect(staged.code, staged.out + staged.err).toBe(0);
      expect(staged.json).toMatchObject({ ok: true, available: NEXT, integrity: sri(tarballs.next) });
      expect(fs.readFileSync(staged.json.staged).equals(fs.readFileSync(tarballs.next))).toBe(true);
      expect((await runReg('--version')).out).toBe(PRODUCT.version);
      const svc = new Db(path.join(home, PRODUCT.dbFile));
      svc.run("INSERT OR REPLACE INTO watch_state (id, owner, pid, host, started_at, heartbeat_at) VALUES ('discover', 'test-owner', 4242, 'h', ?, ?)", new Date().toISOString(), new Date().toISOString());
      svc.close();
      const busy = await runReg('--json', 'self-update', 'apply');
      expect(busy.code).toBe(3);
      expect(busy.json.error.message).toMatch(/service is running for this home \(process 4242\)/);
      const svc2 = new Db(path.join(home, PRODUCT.dbFile));
      svc2.run("UPDATE watch_state SET owner = NULL, stopped_at = ?, stop_reason = 'stopped' WHERE id = 'discover'", new Date().toISOString());
      svc2.close();
      const ranking = { version: PRODUCT.version, pid: 999_999_999, at: Date.now(), port: 1, secret: 'ab'.repeat(32) };
      writeNote(home, ranking);
      const ok = await runReg('--json', 'self-update', 'apply');
      expect(ok.code, ok.out + ok.err).toBe(0);
      expect([readNote(home), fs.existsSync(staged.json.staged)]).toEqual([null, false]);
      expect(ok.json).toMatchObject({ ok: true, from: PRODUCT.version, to: NEXT, status: 'completed' });
      expect(path.basename(ok.json.spec)).toBe(`${PRODUCT.bin}-${NEXT}.tgz`);
      const panel = (await runReg('--json', 'versions')).json;
      expect(panel.running).toMatchObject({ version: NEXT, where: 'installed package' });
      expect(panel.npm).toMatchObject({ latest: NEXT, integrity: { [NEXT]: sri(tarballs.next) } });
      expect(panel.schema.database).toBe(panel.schema.code);
      expect(panel.lastUpgrade).toMatchObject({ from: PRODUCT.version, to: NEXT, status: 'completed' });
      expect(panel.sessions.find((s: any) => s.id === 'sess-before-upgrade').note).toMatch(new RegExp(`runs ${PRODUCT.version.replace(/\./g, '\\.')} until restarted`));
      expect((await runReg('--json', 'self-update', 'check')).json).toMatchObject({ newer: false, note: 'up to date' });
      const again = await runReg('--json', 'upgrade', 'latest');
      expect([again.code, again.json]).toEqual([0, expect.objectContaining({ ok: true, changed: false, to: NEXT })]);

      writeNote(home, ranking);
      const back = await runReg('--json', 'self-update', 'rollback');
      expect(back.code, back.out + back.err).toBe(0);
      expect(readNote(home)).toBeNull();
      expect((await runReg('--version')).out).toBe(PRODUCT.version);
      expect((await runReg('--json', 'self-update', 'history')).json.slice(-5).map((r: any) => r.status)).toEqual(['failed-restored', 'failed-restored', 'failed-restored', 'failed-restored', 'rolled-back']);
    } finally {
      server.close();
    }
  }, 300_000);
});