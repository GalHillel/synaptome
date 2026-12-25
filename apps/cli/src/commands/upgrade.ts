import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { backup } from 'node:sqlite';
import type { Command } from 'commander';
import { localTime, Db, PRODUCT, type Sys, assertOwner, cliOrigin, emit, isProtectedSetting, samePlace } from '@synaptome/core';
import { CliError, type Ctx, EXIT, action, kv } from '../ctx';
import { renameRetry, writeAtomic } from '@synaptome/ownership';
import { launcherPath } from './routing';
import { stopRanker } from '../ranker-client';

export interface Installation { pkgDir: string; prefix: string; layout: 'local' | 'global'; version: string }
export interface UpgradeRecord {
  from: string; to: string | null; spec: string; fromSchema: number; toSchema: number | null;
  previousPackage: string; dbBackup: string; eventsBefore: number; eventsAfter: number | null;
  prefix: string; layout: 'local' | 'global'; at: string; status: 'started' | 'completed' | 'failed-restored' | 'failed-unrestored' | 'rolled-back'; detail?: string;
}

export function locateInstallation(launcher = launcherPath(), platform: NodeJS.Platform = process.platform): Installation | null {
  const pkgDir = path.dirname(launcher);
  const pkgFile = path.join(pkgDir, 'package.json');
  if (path.basename(path.dirname(pkgDir)) !== 'node_modules' || !fs.existsSync(pkgFile)) return null;
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  if (pkg.name !== PRODUCT.bin) return null;
  const above = path.dirname(path.dirname(pkgDir));
  if (fs.existsSync(path.join(above, 'node_modules', '.bin', platform === 'win32' ? `${PRODUCT.bin}.cmd` : PRODUCT.bin))) return { pkgDir, prefix: above, layout: 'local', version: pkg.version };
  return { pkgDir, prefix: platform !== 'win32' && path.basename(above) === 'lib' ? path.dirname(above) : above, layout: 'global', version: pkg.version };
}

const isFile = (p: string) => !!fs.statSync(p, { throwIfNoEntry: false })?.isFile();

export function packageSpec(spec: string): string {
  if (isFile(spec)) return path.resolve(spec);
  if (/^https?:\/\/[^\s"]+\.tgz$/.test(spec)) return spec;
  if (/\.t(ar\.)?gz$/.test(spec)) throw new CliError(`There is no such file: ${spec}`, EXIT.notFound);
  const version = spec === PRODUCT.bin ? 'latest' : spec.startsWith(`${PRODUCT.bin}@`) ? spec.slice(PRODUCT.bin.length + 1) : spec;
  if (!/^[\^~]?[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) throw new CliError(`"${spec}" is not a version of ${PRODUCT.bin}`, EXIT.usage, 'use a version such as 1.1.0, a tag such as latest, or a package file');
  return `${PRODUCT.bin}@${version}`;
}

export function npmCliScript(execPath = process.execPath): string | null {
  const dir = path.dirname(execPath);
  for (const c of [path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]) if (fs.existsSync(c)) return path.resolve(c);
  return null;
}

function npm(args: string[], cwd: string) {
  const cli = npmCliScript();
  const env = { ...process.env, npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };
  if (cli) return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env });
  const bad = args.find((a) => /["&|<>^%!`$;]/.test(a));
  if (bad) throw new CliError(`"${bad}" contains characters that cannot be passed to npm safely here`, EXIT.usage, 'use a package file path or a plain version spec such as synaptome@0.3.0');
  return spawnSync(['npm', ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' '), { cwd, encoding: 'utf8', env, shell: true });
}
function moveDir(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e;
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}
function npmInstall(inst: Installation, spec: string, extra: string[] = []) {
  const r = npm(['install', ...(inst.layout === 'global' ? ['--global'] : []), '--prefix', inst.prefix, spec, '--no-audit', '--no-fund', ...extra], inst.prefix);
  if (r.status !== 0) throw new Error(`npm install ${spec} failed: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').slice(-3).join(' ')}`);
}
function runInstalled(inst: Installation, home: string, args: string[]) {
  const env = { ...process.env };
  delete env[`${PRODUCT.envPrefix}_LAUNCHER`];
  return spawnSync(process.execPath, [path.join(inst.pkgDir, `${PRODUCT.bin}.mjs`), '--home', home, ...args], { encoding: 'utf8', env });
}

const recordsFile = (home: string) => path.join(home, 'upgrades.json');
export function readRecords(home: string): UpgradeRecord[] {
  const file = recordsFile(home);
  if (!fs.existsSync(file)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(list)) return list;
  } catch {
  }
  throw new CliError(`The upgrade history ${file} is damaged and was left as it is`, EXIT.error, 'rename the file to start a new history; the kept versions and database copies stay in the versions and backups folders');
}
const saveRecords = (home: string, r: UpgradeRecord[]) => writeAtomic(recordsFile(home), JSON.stringify(r, null, 2) + '\n');
const schemaOf = (db: Db) => db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0;
const lastEvent = (db: Db) => db.get<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM events')!.m;

export function upgradeToUndo(records: UpgradeRecord[], installed: string, schema: number): UpgradeRecord | null {
  for (const r of [...records].reverse()) {
    if (r.status === 'rolled-back') continue;
    if (r.status === 'completed') {
      if (r.to === installed) return r;
      throw new CliError(`Version ${installed} is in place, but it was not installed by an upgrade of this home; the last one went from ${r.from} to ${r.to}`, EXIT.blocked, `install the version you want with npm, for example: ${PRODUCT.bin} upgrade ${r.from}`);
    }
    if (schema > r.fromSchema || (r.status !== 'failed-restored' && r.from !== installed)) return r;
  }
  return null;
}

export function rollbackDatabasePlan(rec: Pick<UpgradeRecord, 'fromSchema' | 'eventsAfter'> & { eventsBefore?: number }, currentSchema: number, lastEventId: number, discardNewer: boolean): { action: 'keep' | 'restore' | 'refuse'; newerEvents: number } {
  const newerEvents = Math.max(0, lastEventId - (rec.eventsAfter ?? rec.eventsBefore ?? lastEventId));
  if (currentSchema <= rec.fromSchema) return { action: 'keep', newerEvents };
  if (newerEvents > 0 && !discardNewer) return { action: 'refuse', newerEvents };
  return { action: 'restore', newerEvents };
}

const inUse = (what: string) => new CliError(`${what}, but another program has the database open`, EXIT.blocked, 'close open agent sessions, dashboards and the service of this home, then try again');

function restoreDatabase(dbFile: string, from: string, backupsDir: string): string {
  const aside = path.join(backupsDir, `${PRODUCT.bin}-pre-rollback-${Date.now()}.db`);
  fs.copyFileSync(dbFile, aside);
  const part = `${dbFile}.part`;
  try {
    fs.copyFileSync(from, part);
  } catch (e) {
    try {
      fs.rmSync(part, { force: true });
    } catch {
    }
    throw e;
  }
  for (const s of ['-wal', '-shm']) fs.rmSync(dbFile + s, { force: true });
  renameRetry(part, dbFile);
  return aside;
}

export function failedChecks(report: string): string {
  try {
    const { checks } = JSON.parse(report) as { checks: { label: string; status: string; detail: string }[] };
    return checks.filter((c) => c.status === 'fail').map((c) => `${c.label}: ${c.detail}`).join('; ');
  } catch {
    return '';
  }
}

const KEPT_COPIES = 3;
export function dropOldCopies(versions: string, records: UpgradeRecord[]): void {
  const needed = new Set(records.slice(-KEPT_COPIES).map((r) => path.resolve(r.previousPackage)));
  for (const r of records.slice(0, -KEPT_COPIES)) {
    const file = path.resolve(r.previousPackage);
    if (path.dirname(file) === path.resolve(versions) && !needed.has(file)) fs.rmSync(file, { force: true });
  }
  for (const name of fs.readdirSync(versions)) {
    const file = path.resolve(versions, name);
    const copy = name.startsWith(`${PRODUCT.bin}-`) && name.endsWith('.tgz') && !needed.has(file);
    if (copy || /^half-written-\d+$/.test(name)) fs.rmSync(file, { recursive: true, force: true });
  }
}

function keepCopy(inst: Installation, versions: string): string {
  fs.mkdirSync(versions, { recursive: true });
  const pack = npm(['pack', inst.pkgDir, '--pack-destination', versions, '--json'], versions);
  if (pack.status !== 0) throw new CliError(`Could not keep a copy of version ${inst.version}: ${pack.stderr.trim()}`, EXIT.error, 'nothing was changed');
  return path.join(versions, JSON.parse(pack.stdout)[0].filename);
}

function putBack(inst: Installation, pkg: string, home: string, versions: string): { ok: boolean; detail: string } {
  let detail = '';
  for (const attempt of ['reinstall', 'fresh'] as const) {
    if (attempt === 'fresh') {
      const aside = path.join(versions, `half-written-${Date.now()}`);
      try {
        moveDir(inst.pkgDir, aside);
        detail += `; the half-written package folder was moved to ${aside}`;
      } catch (e: any) {
        detail += `; could not move the half-written package folder aside (${e.message})`;
        break;
      }
    }
    try {
      npmInstall(inst, pkg);
    } catch (e: any) {
      detail += `; reinstalling ${inst.version} failed (${e.message})`;
    }
    if (runInstalled(inst, home, ['--version']).stdout.trim() === inst.version) return { ok: true, detail };
    if (attempt === 'reinstall') detail += `; the reinstalled ${inst.version} did not start`;
  }
  return { ok: false, detail: `${detail}; reinstall it with: npm install ${inst.layout === 'global' ? '--global ' : ''}--prefix "${inst.prefix}" "${pkg}"` };
}

function schemaAfter(inst: Installation, dbCopy: string, versions: string): number {
  const home = path.join(versions, `trial-${Date.now()}`);
  fs.mkdirSync(home, { recursive: true });
  try {
    const file = path.join(home, PRODUCT.dbFile);
    fs.copyFileSync(dbCopy, file);
    const r = runInstalled(inst, home, ['--json', 'config', 'get', 'ui.theme']);
    if (r.status !== 0) throw new Error(`the new version cannot open a copy of this database: ${(r.stdout + r.stderr).trim().slice(0, 300)}`);
    const db = new Db(file);
    try {
      return schemaOf(db);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

export function registerUpgrade(program: Command) {
  program
    .command('upgrade [spec]')
    .description('upgrade this installed copy to another version (a version, a tag such as latest, or a package file); keeps the previous version and a database copy for --rollback')
    .option('--rollback', 'return to the version before the last upgrade')
    .option('--discard-newer-data', 'with --rollback: allowed to replace a database that was changed after an upgrade that changed its schema (the current one is copied to backups first)')
    .option('--status', 'show the upgrade history of this home')
    .action(
      action(async (ctx, spec: string | undefined, opts: { rollback?: boolean; discardNewerData?: boolean; status?: boolean }) => {
        const records = readRecords(ctx.sys.home);
        if (opts.status || (!spec && !opts.rollback)) {
          const inst = locateInstallation();
          ctx.out({ installation: inst, records }, () => [kv([['running', `${PRODUCT.name} ${PRODUCT.version}`], ['installed in', inst ? `${inst.prefix} (${inst.layout})` : 'a source checkout (upgrade applies to installed copies)']]), '', ...(records.length ? records.map((r) => `${localTime(r.at).slice(0, 16)}  ${r.from} -> ${r.to ?? r.spec}  ${r.status}${r.detail ? `  (${r.detail})` : ''}`) : ['no upgrades recorded'])].join('\n'));
          return;
        }
        const inst = locateInstallation();
        if (!inst) throw new CliError('This copy runs from a source checkout, not an installed package', EXIT.blocked, 'upgrade applies to a copy installed with npm; in a checkout use git');
        await stopRanker(ctx.sys.home);
        if (opts.rollback) return rollbackUpgrade(ctx, inst, records, !!opts.discardNewerData);
        return upgrade(ctx, inst, spec!, records);
      }),
    );
}

export async function upgrade(ctx: Ctx, inst: Installation, spec: string, records: UpgradeRecord[], opts: { expect?: string } = {}) {
  const sys = ctx.sys;
  const specArg = packageSpec(spec);
  const named = specArg.startsWith(`${PRODUCT.bin}@`) ? specArg.slice(PRODUCT.bin.length + 1) : null;
  const versions = path.join(sys.home, 'versions');
  fs.mkdirSync(versions, { recursive: true });
  fs.mkdirSync(sys.paths.backups, { recursive: true });
  if (!named) {
    const look = npm(['pack', specArg, '--dry-run', '--json'], versions);
    if (look.status !== 0) throw new CliError(`npm cannot read ${spec}: ${(look.stderr || look.stdout).trim().split('\n').slice(-3).join(' ')}`, EXIT.error, 'nothing was changed');
    const name = JSON.parse(look.stdout)[0].name;
    if (name !== PRODUCT.bin) throw new CliError(`${spec} is a package of "${name}", not of ${PRODUCT.bin}`, EXIT.usage, 'nothing was changed');
  }
  const previousPackage = keepCopy(inst, versions);
  const dbBackup = path.join(sys.paths.backups, `${PRODUCT.bin}-pre-upgrade-${inst.version}-${Date.now()}.db`);
  await backup(sys.db.raw, dbBackup);
  const rec: UpgradeRecord = { from: inst.version, to: null, spec, fromSchema: schemaOf(sys.db), toSchema: null, previousPackage, dbBackup, eventsBefore: lastEvent(sys.db), eventsAfter: null, prefix: inst.prefix, layout: inst.layout, at: new Date().toISOString(), status: 'started' };
  records.push(rec);
  saveRecords(sys.home, records);

  let problem: string | null = null;
  let blocked: CliError | null = null;
  try {
    npmInstall(inst, specArg);
    const v = runInstalled(inst, sys.home, ['--version']);
    rec.to = v.stdout.trim();
    if (v.status !== 0 || !rec.to) throw new Error(`the new version does not start: ${v.stderr.trim().slice(0, 300)}`);
    const asked = opts.expect ?? named;
    if (asked && /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(asked) && rec.to !== asked) throw new Error(`npm installed version ${rec.to}, not the requested ${asked}`);
    if (named && rec.to === inst.version) {
      records.pop();
      saveRecords(sys.home, records);
      return ctx.out({ ok: true, changed: false, from: rec.from, to: rec.to }, () => `${PRODUCT.bin}@${named} is ${rec.to}, the version that is already installed in ${inst.prefix}`);
    }
    const next = schemaAfter(inst, dbBackup, versions);
    if (next > rec.fromSchema) {
      if (!sys.db.seize()) throw (blocked = inUse(`Version ${rec.to} changes the database (schema ${rec.fromSchema} -> ${next})`));
      sys.db.release();
    }
    const d = runInstalled(inst, sys.home, ['--json', 'doctor']);
    if (d.status !== 0) throw new Error(`the new version's doctor failed: ${failedChecks(d.stdout) || (d.stdout + d.stderr).trim().slice(0, 300)}`);
  } catch (e: any) {
    problem = e.message;
  }

  const home = sys.home;
  const dbFile = sys.paths.db;
  const backupsDir = sys.paths.backups;
  if (problem) {
    const back = putBack(inst, previousPackage, home, versions);
    const ok = back.ok;
    let detail = problem + back.detail;
    if (schemaOf(sys.db) > rec.fromSchema) {
      if (sys.db.seize()) {
        sys.close();
        try {
          const aside = restoreDatabase(dbFile, dbBackup, backupsDir);
          detail += `; database restored from before the upgrade (the migrated one is kept at ${aside})`;
        } catch (e: any) {
          detail += `; the database was already changed for the new version and could not be put back (${e.message}); make room on the disk and put this copy back as ${dbFile}: ${dbBackup}`;
        }
      } else detail += `; the database was already changed for the new version and another program has it open, so it was left; close that program and put this copy back as ${dbFile}: ${dbBackup}`;
    }
    rec.status = ok ? 'failed-restored' : 'failed-unrestored';
    rec.detail = detail;
    saveRecords(home, records);
    const db = new Db(dbFile);
    emit(db, 'system.upgrade-failed', spec, { from: rec.from, detail });
    db.close();
    throw new CliError(ok ? `Upgrade to ${spec} failed and was undone: ${detail}` : `Upgrade to ${spec} failed and the previous version could not be put back: ${detail}`, blocked && ok ? blocked.code : EXIT.error, blocked?.hint);
  }

  const db = new Db(dbFile);
  rec.toSchema = schemaOf(db);
  emit(db, 'system.upgraded', rec.to, { from: rec.from, to: rec.to, fromSchema: rec.fromSchema, toSchema: rec.toSchema });
  rec.eventsAfter = lastEvent(db);
  db.close();
  rec.status = 'completed';
  saveRecords(home, records);
  dropOldCopies(versions, records);
  ctx.out({ ok: true, ...rec }, () =>
    [`upgraded ${rec.from} -> ${rec.to} in ${inst.prefix}`, kv([['database', rec.toSchema === rec.fromSchema ? `schema ${rec.toSchema} (unchanged)` : `schema ${rec.fromSchema} -> ${rec.toSchema}`], ['previous version', previousPackage], ['database copy', dbBackup], ['undo', `${PRODUCT.bin} upgrade --rollback`]]), `connected projects and hosts keep the files of ${rec.from} until you run: ${PRODUCT.bin} repair --fix`].join('\n'),
  );
}

export function ownerLimitsSince(sys: Sys, at: string): string[] {
  const n = sys.db.get<{ n: number }>("SELECT (SELECT COUNT(*) FROM decision_ledger WHERE (action='revoke' AND at >= ?) OR undone_at >= ?) + (SELECT COUNT(*) FROM capability_transitions WHERE to_status='rejected' AND at >= ?) n", at, at, at)!.n;
  const keys = sys.db.all<{ key: string }>('SELECT key FROM settings WHERE updated_at >= ? ORDER BY key', at).map((r) => r.key).filter(isProtectedSetting);
  return [...(n ? [`${n} withdrawal(s) or rejection(s)`] : []), ...(keys.length ? [`settings ${keys.join(', ')}`] : [])];
}

export function rollbackUpgrade(ctx: Ctx, inst: Installation, records: UpgradeRecord[], discardNewer: boolean) {
  const sys = ctx.sys;
  const schema = schemaOf(sys.db);
  const rec = upgradeToUndo(records, inst.version, schema);
  if (!rec) throw new CliError('No upgrade to roll back', EXIT.notFound, `see the history with: ${PRODUCT.bin} upgrade --status`);
  if (!fs.existsSync(rec.previousPackage)) throw new CliError(`The kept copy of version ${rec.from} is missing: ${rec.previousPackage}`, EXIT.blocked);
  if (!samePlace(rec.prefix, inst.prefix)) throw new CliError(`The last upgrade of this home was made by the copy in ${rec.prefix}, and this one is in ${inst.prefix}`, EXIT.blocked, 'run the rollback with that copy');
  const plan = rollbackDatabasePlan(rec, schema, lastEvent(sys.db), discardNewer);
  if (plan.action === 'refuse')
    throw new CliError(`${plan.newerEvents} change(s) were recorded after the upgrade, and the upgrade changed the database schema (${rec.fromSchema} -> ${schema}); version ${rec.from} cannot read the current database and returning to the pre-upgrade copy would drop those changes. Nothing was changed.`, EXIT.blocked, `keep version ${inst.version}; or, to return anyway, repeat with --discard-newer-data (the current database is copied to backups first)`);
  const limits = plan.action === 'restore' ? ownerLimitsSince(sys, rec.at) : [];
  if (limits.length) assertOwner(cliOrigin(ctx.json), `Going back to the database of before the upgrade, which drops limits set since (${limits.join('; ')}),`);
  if (plan.action === 'restore' && !fs.existsSync(rec.dbBackup)) throw new CliError(`The pre-upgrade database copy is missing: ${rec.dbBackup}`, EXIT.blocked, 'nothing was changed');

  const home = sys.home;
  const dbFile = sys.paths.db;
  const backupsDir = sys.paths.backups;
  const versions = path.join(home, 'versions');
  const current = keepCopy(inst, versions);
  if (plan.action === 'restore' && !sys.db.seize()) throw inUse(`Going back to ${rec.from} replaces the database with the copy from before the upgrade`);
  try {
    npmInstall(inst, rec.previousPackage);
    const started = runInstalled(inst, home, ['--version']);
    if (started.stdout.trim() !== rec.from) throw new Error(started.stdout.trim() ? `npm installed ${started.stdout.trim()} instead of ${rec.from}` : `version ${rec.from} does not start: ${started.stderr.trim().slice(0, 300)}`);
  } catch (e: any) {
    const back = putBack(inst, current, home, versions);
    if (plan.action === 'restore') sys.db.release();
    throw new CliError(`${back.ok ? `Nothing was rolled back; version ${inst.version} is in place` : `The rollback failed and version ${inst.version} could not be put back`}: ${e.message}${back.detail}`, EXIT.error);
  }
  let aside: string | null = null;
  if (plan.action === 'restore') {
    sys.close();
    try {
      aside = restoreDatabase(dbFile, rec.dbBackup, backupsDir);
    } catch (e: any) {
      const back = putBack(inst, current, home, versions);
      throw new CliError(`${back.ok ? `Nothing was rolled back; version ${inst.version} is in place` : `The rollback failed and version ${inst.version} could not be put back`}: the database could not be replaced (${e.message})${back.detail}`, EXIT.error);
    }
  }
  const d = runInstalled(inst, home, ['--json', 'doctor']);
  rec.status = 'rolled-back';
  rec.detail = plan.action === 'restore' ? `database restored from before the upgrade${plan.newerEvents ? ` (${plan.newerEvents} later change(s) discarded as asked)` : ''}; the replaced one is kept at ${aside}` : 'database kept (schema unchanged)';
  saveRecords(home, records);
  const db = new Db(dbFile);
  emit(db, 'system.rolled-back', rec.from, { from: inst.version, to: rec.from, database: plan.action, newerEvents: plan.newerEvents });
  db.close();
  ctx.out({ ok: d.status === 0, version: rec.from, doctor: d.status === 0 ? 'ok' : 'failed', database: plan.action, keptAt: aside }, () => [`returned to ${rec.from} in ${inst.prefix}`, kv([['database', rec.detail], ['doctor', d.status === 0 ? 'all checks pass' : `failing: ${(d.stdout + d.stderr).trim().slice(0, 200)}`]])].join('\n'));
  if (d.status !== 0) process.exitCode = EXIT.error;
}
