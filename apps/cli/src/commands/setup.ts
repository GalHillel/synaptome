import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import { PRODUCT, type Sys, cliOrigin, emit, isInside, localTime, pathsFor, privacyReport, purgeHistory, samePlace } from '@synaptome/core';
import { checkInstallations, listInstallations, restoreMissingInstall, rollback } from '@synaptome/acquisition';
import { createApi, disconnectHost, listHostConnections, listHosts, recoverHosts, registeredTasks, renewHosts, removeTask, runDiagnostics } from '@synaptome/service';
import { snapshotProvider } from '@synaptome/core';
import { CliError, type Ctx, EXIT, action, kv, whole } from '../ctx';
import { depsFor } from './acquisition';
import { applyBootstrap, bootstrapFromLock, bootstrappedProjects, planBootstrap, rollbackBootstrap } from '../bootstrap';
import { buildDesktopBundle } from '../mcpb';
import { stopRanker } from '../ranker-client';
import { bridgeInit, bridgeRemove, bridgeStatus, bridgeUpdate, bridgedProjects, hooksOfHost, launcherPath } from './routing';

const INSTALL_RECORD = 'install.json';
export const installRecordPath = (sys: Sys) => path.join(sys.home, INSTALL_RECORD);

export function newestBackup(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.db')).map((f) => path.join(dir, f));
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] ?? null;
}

function readInstallRecord(sys: Sys): { initialisedAt?: string } | null {
  try {
    const r = JSON.parse(fs.readFileSync(installRecordPath(sys), 'utf8'));
    return r && typeof r === 'object' ? r : null;
  } catch {
    return null;
  }
}

function writeInstallRecord(sys: Sys, extra: Record<string, unknown> = {}) {
  const file = installRecordPath(sys);
  const prev = readInstallRecord(sys) ?? {};
  const rec = { product: PRODUCT.name, version: PRODUCT.version, initialisedAt: prev.initialisedAt ?? new Date().toISOString(), updatedAt: new Date().toISOString(), launcher: launcherPath(), platform: `${process.platform}-${process.arch}`, node: process.versions.node, ...extra };
  fs.writeFileSync(file, JSON.stringify(rec, null, 2) + '\n');
  return rec;
}

export const PERMISSIONS = [
  'Discovery reads public sources within each source\'s terms and daily budget; downloads go to quarantine and are never executed.',
  'Nothing is installed into an AI host unless you run install; installs go to a sandbox copy first, and a real install needs --real --yes.',
  'Global Claude Code configuration is never changed. Connecting a project writes only into that project (bridge init / init --project).',
  'Task text is sent to a model provider only by commands that say so (forge, evaluations, agent teams), and only to providers the privacy setting allows.',
  'Credentials are read from the environment when a call is made and never stored.',
  'Everything Synaptome stores is in its home folder; uninstall --everything removes what it created elsewhere.',
];

export function registerSetup(program: Command) {
  const privacy = program.command('privacy').description('what this home keeps about your work, what leaves the machine, and a purge that removes your history');
  privacy
    .command('report', { isDefault: true })
    .description('stored history by kind (rows, since when, how long it is kept) and what is sent where')
    .action(
      action((ctx) => {
        const r = privacyReport(ctx.sys);
        const when = (s: string | null) => localTime(s).slice(0, 10) || '—';
        ctx.out(r, () =>
          [
            'stored in this home (never sent anywhere):',
            ...r.categories.map((c) => `  ${c.title.padEnd(22)} ${String(c.rows).padStart(7)} rows since ${when(c.oldest)}  (${c.kind}; ${c.retention})\n      ${c.holds}`),
            `  spool files waiting to be collected: ${r.spoolFiles}`,
            `  backups: ${r.backups.files} file(s): ${r.backups.note}`,
            `  automatic decisions: ${r.autonomyLog.rows} entries, ${r.autonomyLog.withTaskText} with task text: ${r.autonomyLog.note}`,
            '',
            'what leaves the machine:',
            ...r.leaves.map((l) => `  ${l}`),
            '',
            `remove history: ${PRODUCT.bin} privacy purge --routing --sessions --workflows [--before YYYY-MM-DD] --yes`,
          ].join('\n'),
        );
      }),
    );
  privacy
    .command('purge')
    .description('remove routed tasks, agent session records and/or finished workflow runs (all, or older than --before); capabilities, audits, policy decisions and your verdicts stay')
    .option('--routing', 'routed task text, served capabilities and gap samples')
    .option('--sessions', 'agent session records and the signals derived from them')
    .option('--workflows', 'finished workflow runs with their steps, notes and model call records')
    .option('--before <date>', 'only records older than this date')
    .option('--backups', 'also delete the database copies in backups/ (they hold the same history)')
    .option('--yes', 'do it (without it, only shows what would be removed)')
    .action(
      action(async (ctx, opts: { routing?: boolean; sessions?: boolean; workflows?: boolean; before?: string; backups?: boolean; yes?: boolean }) => {
        const kinds = (['routing', 'sessions', 'workflows'] as const).filter((k) => opts[k]);
        if (!kinds.length) throw new CliError('Name what to purge', EXIT.usage, '--routing, --sessions and/or --workflows');
        if (opts.before && Number.isNaN(Date.parse(opts.before))) throw new CliError(`not a date: ${opts.before}`, EXIT.usage, 'write it as YYYY-MM-DD');
        if (!opts.yes) {
          const r = privacyReport(ctx.sys);
          const sel = r.categories.filter((c) => kinds.includes(c.kind));
          ctx.out({ dryRun: true, kinds, before: opts.before ?? null, categories: sel, backups: opts.backups ? r.backups.files : 0 }, () => [`would remove${opts.before ? ` records older than ${opts.before} from` : ''}:`, ...sel.map((c) => `  ${c.title}: up to ${c.rows} rows`), ...(opts.backups ? [`  ${r.backups.files} backup file(s)`] : []), '', 'nothing changed; add --yes to do it'].join('\n'));
          return;
        }
        await stopRanker(ctx.sys.home);
        let res: ReturnType<typeof purgeHistory>;
        try {
          res = purgeHistory(ctx.sys, { kinds: [...kinds], before: opts.before, backups: opts.backups });
        } catch (e) {
          throw new CliError((e as Error).message, EXIT.usage);
        }
        ctx.out({ ok: true, ...res }, () => [`removed:`, ...Object.entries(res.removed).map(([t, n]) => `  ${t.padEnd(20)} ${n}`), ...(res.spoolFiles ? [`  spool files          ${res.spoolFiles}`] : []), ...(res.backups ? [`  backup files         ${res.backups}`] : []), ...(res.briefs ? [`  tasks in forge briefs ${res.briefs}`] : []),
          ...(res.unfinishedRuns ? [`kept: ${res.unfinishedRuns} workflow run(s) that are not finished; cancel them and purge again to remove them`] : []),
          res.overwritten ? 'deleted text is overwritten in the database file' : 'another program is reading this database, so the deleted text is still in its log file: close other Synaptome windows and servers, then run the same purge again',
        ].join('\n'));
      }),
    );
  const desktop = program.command('desktop').description('Claude Desktop: build an extension bundle you can install yourself');
  desktop
    .command('bundle')
    .description('write a Claude Desktop extension (.mcpb) that runs the Synaptome MCP server; installing it is your step in Claude Desktop (Settings, Extensions), nothing is installed by this command')
    .option('--from <dir>', 'a built package folder (default: this installed copy, or dist/ in a checkout)')
    .option('--out <dir>', 'where to write the .mcpb', '.')
    .action(
      action((ctx, opts: { from?: string; out: string }) => {
        const launcherDir = path.dirname(launcherPath());
        const candidates = opts.from ? [path.resolve(opts.from)] : [launcherDir, path.resolve(launcherDir, '..', '..', '..', 'dist')];
        const from = candidates.find((d) => fs.existsSync(path.join(d, 'cli.mjs')));
        if (!from) throw new CliError(`No built ${PRODUCT.name} package found (looked in ${candidates.join(', ')})`, EXIT.notFound, 'run npm run build in the checkout, or pass --from <dir>');
        let r: ReturnType<typeof buildDesktopBundle>;
        try {
          r = buildDesktopBundle(from, path.resolve(opts.out));
        } catch (e) {
          throw new CliError((e as Error).message, EXIT.usage);
        }
        ctx.out({ ok: true, ...r, from }, () => [`wrote ${r.file} (${PRODUCT.name} ${r.version})`, ...r.entries.map((e) => `  ${e.name.padEnd(28)} ${e.bytes} bytes`), '', 'to use it: open Claude Desktop, Settings, Extensions, and install this file (optionally choose the data folder)'].join('\n'));
      }),
    );
  program
    .command('bootstrap [dir]')
    .description('set a project up from what it evidently uses: a small bundle of approved skills, a lockfile, and an exact rollback (nothing outside the project changes)')
    .option('--dry-run', 'show the plan and change nothing')
    .option('--approve', 'approve the bundle items that still need it (one confirmation; executables and MCP servers are never in a bundle)')
    .option('--rollback', 'remove what bootstrap and the bridge wrote, each file only if unchanged')
    .option('--from-lock <file>', 'reproduce a lockfile (missing items are fetched from their source at the pinned version; different content is refused)')
    .option('--max <n>', 'at most this many capabilities (standard: 6)', '6')
    .action(
      action(async (ctx, dirArg: string | undefined, opts: { dryRun?: boolean; approve?: boolean; rollback?: boolean; fromLock?: string; max: string }) => {
        const dir = path.resolve(dirArg ?? process.cwd());
        if (!fs.existsSync(dir)) throw new CliError(`Directory does not exist: ${dir}`, EXIT.notFound);
        if (opts.rollback) {
          const r = rollbackBootstrap(ctx.sys, dir);
          if (!r.removed.length && !r.kept.length) throw new CliError(`Nothing to roll back in ${dir}: ${PRODUCT.bin} did not set it up`, EXIT.notFound);
          ctx.out(r, () => [`removed ${r.removed.length} file(s) or entr(ies)`, ...r.kept.map((k) => `kept: ${k}`)].join('\n'));
          return;
        }
        const deps = depsFor(ctx.sys, { project: dir });
        if (opts.fromLock) {
          let r: Awaited<ReturnType<typeof bootstrapFromLock>>;
          try {
            r = await bootstrapFromLock(ctx.sys, deps, dir, path.resolve(opts.fromLock), { approve: opts.approve, origin: cliOrigin(ctx.json) });
          } catch (e) {
            throw e instanceof CliError ? e : new CliError((e as Error).message, EXIT.blocked);
          }
          ctx.out(r, () => [`placed ${r.placed.length} capabilit(ies) from the lockfile`, ...r.notes.map((n) => `note: ${n}`), ...r.problems.map((p) => `problem: ${p}`), ...r.claims.map((c) => `the lockfile says ${c.capabilityId} was approved by "${c.approvedBy}": a claim, not checked and not used`), ...r.skipped.map((s) => `not placed: ${s.capabilityId} (${s.reason})`)].join('\n'));
          if (!r.ok) process.exitCode = EXIT.error;
          return;
        }
        const plan = planBootstrap(ctx.sys, dir, { max: whole(opts.max, '--max', { max: 12 }) });
        const text = () =>
          [
            `project: ${dir}`,
            `uses: ${[...plan.profile.stack, ...plan.profile.areas].join(', ') || 'nothing recognised'}`,
            ...plan.profile.evidence.slice(0, 8).map((e) => `  ${e}`),
            ...(plan.inventory.evidence.length ? ['already in the project:', ...plan.inventory.evidence.map((e) => `  ${e}`)] : []),
            '',
            plan.items.length ? 'bundle:' : 'bundle: empty',
            ...plan.items.map((i) => `  ${i.status === 'approved' ? '[ok]  ' : '[ask] '} ${i.name}  (${i.capabilityId}; for ${i.category}; ${i.basis}${i.alternatives.length ? `; also considered ${i.alternatives.join(', ')}` : ''})`),
            ...(plan.excluded.length ? ['left out:', ...plan.excluded.map((x) => `  ${x.name}: ${x.reason}`)] : []),
            ...plan.notes.map((n) => `note: ${n}`),
            `always-loaded context added: about ${plan.contextTokens} tokens`,
          ].join('\n');
        if (opts.dryRun) {
          ctx.out(plan, () => `${text()}\n\n(dry run: nothing was changed)`);
          return;
        }
        let r;
        try {
          r = applyBootstrap(ctx.sys, deps, plan, { approve: opts.approve, origin: cliOrigin(ctx.json) });
        } catch (e) {
          throw new CliError((e as Error).message, EXIT.blocked);
        }
        ctx.out({ plan, result: r }, () => [text(), '', `placed ${r.placed.length}: ${r.placed.join(', ') || 'none'}`, ...r.skipped.map((s) => `not placed: ${s.capabilityId} (${s.reason})`), `lockfile: ${r.lockfile}`, `undo everything: ${PRODUCT.bin} bootstrap "${dir}" --rollback`].join('\n'));
      }),
    );
  program
    .command('init')
    .description('set up Synaptome on this machine: system check, storage, hosts (read only), optional project connection, verification')
    .option('--project <dir>', "connect this project's Claude Code to Synaptome (writes only into that project)")
    .option('--no-hook', 'with --project: no prompt hook, only the MCP server, the bridge skill and the observer hooks')
    .option('--mcp', 'with --project: add the MCP server and the bridge skill next to the prompt hook (they take room in every turn)')
    .option('--no-observe', 'with --project: no observer hooks (session start and end, skill use, permission requests, subagents)')
    .option('--inventory', 'index and audit the skills already installed for the agents on this computer (read only)')
    .action(
      action(async (ctx, opts: { project?: string; hook: boolean; mcp?: boolean; observe: boolean; inventory?: boolean }) => {
        const sys = ctx.sys;
        const api = createApi(sys, { origin: 'cli' });
        const firstTime = !fs.existsSync(installRecordPath(sys));
        const major = Number(process.versions.node.split('.')[0]);
        const system = { os: `${os.type()} ${os.release()}`, platform: `${process.platform}-${process.arch}`, node: process.versions.node, nodeOk: major >= 24, shell: process.env.ComSpec && !process.env.PSModulePath ? 'cmd' : process.env.PSModulePath ? 'PowerShell' : (process.env.SHELL ?? 'unknown'), windowsTerminal: !!process.env.WT_SESSION };
        const schema = sys.db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')!.v;
        const hosts = listHosts(sys).hosts.filter((h) => h.lifecycle !== 'discontinued');
        const inventory = opts.inventory ? await api.call('inventory.run') : null;
        const before = opts.project ? bridgeStatus(opts.project, sys.home) : null;
        const bridge = before?.connected && before.home && samePlace(before.home, sys.home) ? { ...before, undo: null } : null;
        const connected = opts.project ? hooksOfHost(sys.home, opts.project) : null;
        const already = bridge ?? (connected ? { dir: path.resolve(opts.project!), ...connected } : null);
        const project = already ? { dir: already.dir, already: true, parts: already.parts, undo: already.undo } : opts.project ? { ...bridgeInit(sys, opts.project, { hook: opts.hook, mcp: opts.mcp, observe: opts.observe }), already: false, parts: bridgeStatus(opts.project, sys.home).parts, undo: null } : null;
        const checks = runDiagnostics(sys);
        const failing = checks.filter((c) => c.status === 'fail');
        const record = writeInstallRecord(sys);
        emit(sys.db, 'system.initialised', PRODUCT.version, { firstTime, project: project?.dir ?? null, inventory: !!inventory });
        const next = [
          `${PRODUCT.bin}                 open the Terminal Workbench (its Get started view lists the next steps)`,
          `${PRODUCT.bin} dashboard       open the Web Command Center`,
          ...(project || hosts.some((h) => h.connections.length) ? [] : [`${PRODUCT.bin} hosts connect ${hosts.find((h) => h.detected.program)?.id ?? '<host>'}   connect a host in this folder (shows every change first)`]),
          ...(inventory ? [] : [`${PRODUCT.bin} inventory       index the skills already on this machine (read only)`]),
        ];
        const result = { ok: !failing.length && system.nodeOk, firstTime, home: sys.home, schema, system, hosts: hosts.map((h) => ({ id: h.id, title: h.title, detected: h.detected.present, connected: h.connections.length > 0 })), permissions: PERMISSIONS, inventory: inventory ? { indexed: inventory.indexed, flagged: inventory.flagged.length } : null, project, checks, record, next };
        ctx.out(result, () =>
          [
            `${PRODUCT.name} ${PRODUCT.version} ${firstTime ? 'set up' : 'checked'} in ${sys.home}`,
            '',
            'SYSTEM',
            kv([['os', `${system.os} (${system.platform})`], ['node', `${system.node} ${system.nodeOk ? '(ok)' : '(needs 24 or later)'}`], ['shell', `${system.shell}${system.windowsTerminal ? ' in Windows Terminal' : ''}`]]),
            '',
            'STORAGE',
            kv([['home', sys.home], ['database', `schema version ${schema}`], ['state', firstTime ? 'created' : 'already set up; nothing was reset']]),
            '',
            'HOSTS (detected only; nothing is changed)',
            ...hosts.filter((h) => h.detected.present).map((h) => `  found  ${h.title}${h.connections.length ? ' (connected)' : ''}`),
            `  ${hosts.filter((h) => !h.detected.present).length} other supported hosts were not found (${PRODUCT.bin} hosts --all)`,
            '',
            'WHAT SYNAPTOME WILL AND WILL NOT DO',
            ...PERMISSIONS.map((p) => `  - ${p}`),
            ...(inventory ? ['', 'EXISTING SKILLS', `  ${inventory.indexed} indexed, ${inventory.flagged.length} flagged by the audit`] : []),
            ...(project ? ['', 'PROJECT', `  ${project.already ? 'was already connected' : 'connected'}: ${project.dir} (${project.parts.map((p) => `${p.name}${p.state === 'ok' ? '' : ` ${p.state}`}`).join(', ')})`, `  undo: ${project.undo ?? `${PRODUCT.bin} bridge remove "${project.dir}"`}`] : []),
            '',
            'VERIFICATION',
            `  ${checks.length - failing.length} of ${checks.length} checks pass${failing.length ? `; failing: ${failing.map((f) => `${f.label} (${f.detail})`).join('; ')}` : ''}`,
            '',
            'NEXT',
            ...next.map((n) => `  ${n}`),
          ].join('\n'),
        );
        if (!result.ok) process.exitCode = EXIT.error;
      }),
    );

  program
    .command('repair')
    .description('check the home folder, database, stored snapshots, installed files and connected projects; --fix applies the safe fixes')
    .option('--fix', 'apply the safe fixes (recreate folders, put back deleted installs from their stored version, reconnect projects whose files went missing)')
    .action(action(async (ctx, opts: { fix?: boolean }) => repair(ctx, !!opts.fix)));
}

interface Finding { area: string; item: string; problem: string; fix: string | null; fixed: boolean }

async function repair(ctx: Ctx, fix: boolean) {
  const sys = ctx.sys;
  const deps = depsFor(sys);
  const found: Finding[] = [];
  const add = (f: Omit<Finding, 'fixed'>, apply?: () => void) => {
    let fixed = false;
    if (fix && apply) {
      try {
        apply();
        fixed = true;
      } catch (e: any) {
        f = { ...f, problem: `${f.problem}; fix failed: ${e.message}` };
      }
    }
    found.push({ ...f, fixed });
  };

  const p = pathsFor(sys.home);
  for (const [name, dir] of Object.entries(p).filter(([k]) => !['home', 'db'].includes(k))) if (!fs.existsSync(dir)) add({ area: 'home', item: name, problem: `${dir} is missing`, fix: 'recreate the empty folder' }, () => fs.mkdirSync(dir, { recursive: true }));
  if (!readInstallRecord(sys)) add({ area: 'home', item: INSTALL_RECORD, problem: fs.existsSync(installRecordPath(sys)) ? 'the installation record is damaged' : 'no installation record (init never ran here, or it was deleted)', fix: 'write it' }, () => writeInstallRecord(sys));

  const retired = [path.join(sys.home, 'addons', 'semantic'), path.join(sys.home, 'models', 'Xenova', 'all-MiniLM-L6-v2')].filter((dir) => fs.existsSync(dir));
  if (retired.length) add({ area: 'home', item: 'meaning check', problem: `files of the meaning check of an earlier version, which nothing uses: ${retired.join(', ')}`, fix: 'delete them' }, () => retired.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

  const integrity = sys.db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check;
  if (integrity !== 'ok') {
    const backup = newestBackup(p.backups);
    add({ area: 'database', item: PRODUCT.dbFile, problem: `integrity check: ${integrity}`, fix: null });
    if (backup) found[found.length - 1].problem += `; latest backup: ${backup}`;
  }

  const snaps = sys.db.all<{ id: string; snapshot_path: string }>('SELECT id, snapshot_path FROM capabilities WHERE snapshot_path IS NOT NULL');
  const store = snapshotProvider(sys);
  for (const s of snaps) {
    let problem: string | null = null;
    try {
      if (!store.read(s.id)) problem = 'stored copy is missing';
    } catch (e: any) {
      problem = e.message;
    }
    if (problem) add({ area: 'snapshot', item: s.id, problem, fix: null });
  }

  for (const c of checkInstallations(sys, deps)) {
    if (c.state === 'ok') continue;
    add({ area: 'install', item: `${c.id} ${c.capabilityId} (${c.scope})`, problem: `${c.target}: ${c.detail}`, fix: c.state === 'missing' ? 'put it back from the stored version' : null }, c.state === 'missing' ? () => void restoreMissingInstall(sys, deps, c.id) : undefined);
  }

  const connections = listHostConnections(sys);
  const old = connections.filter((c) => c.outdated && !c.parts.some((p) => p.state === 'changed'));
  let renewed: ReturnType<typeof renewHosts> | undefined;
  const renew = (id: string) => {
    renewed ??= renewHosts(sys, old.map((c) => c.id));
    const error = renewed.find((r) => r.id === id)?.error;
    if (error) throw new Error(error);
  };
  for (const c of connections) {
    if (c.outdated) add({ area: 'host', item: c.id, problem: c.outdated, fix: old.includes(c) ? 'write the files of this version' : null }, old.includes(c) ? () => renew(c.id) : undefined);
    if (c.status === 'applying') add({ area: 'host', item: c.id, problem: 'connecting this host was interrupted halfway', fix: 'put its files back as they were' }, () => void recoverHosts(sys));
    else for (const p of c.parts.filter((x) => x.state !== 'ok')) add({ area: 'host', item: c.id, problem: `${p.part} in ${p.file} is ${p.state}`, fix: null });
  }
  for (const b of bridgedProjects(sys)) {
    if (!b.present) {
      add({ area: 'project', item: b.dir, problem: fs.existsSync(b.dir) ? 'the bridge record is gone from the project (removed by hand?)' : 'the folder is not there: deleted, moved, or on a drive that is not connected now', fix: fs.existsSync(b.dir) ? 'forget the project' : 'forget the project; connect its drive first if you still use it' }, () => void emit(sys.db, 'bridge.removed', b.dir, { by: 'repair' }));
      continue;
    }
    const state = bridgeStatus(b.dir, sys.home);
    const problems = [
      ...state.parts.filter((p) => p.state === 'missing').map((p) => `${p.name} missing`),
      b.launcher && !fs.existsSync(b.launcher) && `launcher ${b.launcher} no longer exists`,
      b.old && 'its files were written by another version',
      b.launcher && !samePlace(b.launcher, launcherPath()) && fs.existsSync(launcherPath()) && `points at another installation (${b.launcher})`,
      state.format === 1 && 'recorded in the old format (no ownership hashes)',
    ].filter(Boolean) as string[];
    if (problems.length) add({ area: 'project', item: b.dir, problem: problems.join('; '), fix: 'update the bridge in place for this installation (parts you changed are kept)' }, () => void bridgeUpdate(sys, b.dir));
  }

  const open = found.filter((f) => !f.fixed);
  ctx.out({ ok: !open.length, checked: { snapshots: snaps.length, installations: listInstallations(sys, { managedOnly: true, status: 'installed', limit: 10_000 }).length, projects: bridgedProjects(sys).length }, findings: found }, () =>
    found.length
      ? [
          ...found.map((f) => `${f.fixed ? 'fixed  ' : f.fix ? 'fixable' : 'manual '}  ${f.area.padEnd(8)} ${f.item}\n           ${f.problem}${f.fixed ? '' : f.fix ? `\n           fix: ${f.fix} (run: ${PRODUCT.bin} repair --fix)` : ''}`),
          '',
          open.length ? `${open.length} problem(s) left${open.some((f) => !f.fix) ? '; the ones marked manual need a decision (see above)' : ''}` : 'everything that was found is fixed',
        ].join('\n')
      : `nothing to repair: home folder, database, ${snaps.length} snapshot(s), installed files and connected projects all check out`,
  );
  if (open.length) process.exitCode = EXIT.error;
}

const DATA_NAMES = new Set([
  ...Object.values(pathsFor('.')).map((p) => path.basename(p)),
  ...['addons', 'capsules', 'connections', 'connectors', 'hosts', 'logs', 'models', 'plugins', 'spool', 'versions', 'workflows'],
  ...['.location', '.migration.json', 'autonomy.key', 'autonomy-head.json', 'autonomy-head.copy.json', INSTALL_RECORD, 'launch.mjs', 'project.key', 'ranker.json', 'upgrades.json'],
  ...['.ds_store', 'desktop.ini', 'thumbs.db'],
]);

export function notOurs(names: string[]): string[] {
  const ours = (name: string) => DATA_NAMES.has(name.toLowerCase()) || name.startsWith(PRODUCT.dbFile) || name.startsWith('.write-probe-') || (name.endsWith('.tmp') && [...DATA_NAMES].some((n) => name.startsWith(`${n}.`)));
  return names.filter((name) => !ours(name)).sort();
}

function deleteFolder(dir: string) {
  const doomed = process.platform === 'win32' ? `${dir}.deleting-${process.pid}` : dir;
  if (doomed !== dir) {
    try {
      fs.renameSync(dir, doomed);
    } catch (e) {
      throw new CliError(`${dir} is in use by another program, so nothing in it was deleted (${(e as NodeJS.ErrnoException).code})`, EXIT.unavailable, 'close the programs and windows that use this folder and run it again');
    }
  }
  fs.rmSync(doomed, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export async function uninstallEverything(ctx: Ctx, opts: { yes?: boolean; deleteData?: boolean; force?: boolean }) {
  const sys = ctx.sys;
  const deps = depsFor(sys);
  if (opts.deleteData && opts.force) throw new CliError('--force keeps copies of edited files in the home folder, which --delete-data would delete', EXIT.usage, 'run uninstall --everything --force --yes first, move the copies you want, then --delete-data');
  const installs = listInstallations(sys, { managedOnly: true, status: 'installed', limit: 10_000 });
  const bridged = bridgedProjects(sys);
  const connected = bridged.filter((b) => b.present).map((b) => b.dir);
  const projects = [...connected, ...bootstrappedProjects(sys).filter((d) => !connected.some((c) => samePlace(c, d)))];
  const missing = bridged.filter((b) => !b.present).map((b) => b.dir);
  const missingText = missing.length ? [`  not found, so not disconnected: ${missing.length} project(s). If one was moved, run this for its new folder before you remove the program: ${PRODUCT.bin} bridge remove "<folder>"`, ...missing.map((d) => `    ${d}`)] : [];
  const connections = listHostConnections(sys);
  const home = sys.home;
  const tasks = await registeredTasks(home);
  const cronText = process.platform === 'win32' ? [] : [`  if you added the cron line of "${PRODUCT.bin} schedule", remove it with: crontab -e`];
  const plan = {
    installs: installs.map((i) => ({ id: i.id, capabilityId: i.capabilityId, scope: i.scope, target: i.targetPath })),
    projects,
    missingProjects: missing,
    hosts: connections.map((c) => c.id),
    tasks,
    deleteData: !!opts.deleteData,
    notOurs: opts.deleteData ? notOurs(fs.readdirSync(home)) : [],
    home,
  };
  if (!opts.yes) {
    ctx.out({ ok: true, dryRun: true, plan }, () =>
      [
        'Nothing was changed. With --yes this would:',
        `  roll back ${installs.length} installation(s)${installs.some((i) => i.scope === 'real') ? `, ${installs.filter((i) => i.scope === 'real').length} of them in real host folders` : ''}`,
        ...installs.map((i) => `    ${i.id}  ${i.capabilityId}  (${i.scope})  ${i.targetPath}`),
        `  disconnect ${projects.length} project(s)`,
        ...projects.map((d) => `    ${d}`),
        ...missingText,
        `  disconnect ${connections.length} host connection(s)`,
        ...connections.map((c) => `    ${c.host}  ${c.project ?? 'user account'}`),
        ...(tasks.length ? [`  remove ${tasks.length} task(s) from Windows Task Scheduler`, ...tasks.map((t) => `    ${t}`)] : []),
        ...cronText,
        opts.deleteData ? plan.notOurs.length ? `  NOT delete the home folder ${home}: it also holds ${plan.notOurs.join(', ')}` : `  then DELETE the home folder ${home} (registry, history, backups)` : `  keep the home folder ${home} (add --delete-data to delete it)`,
        '',
        `Then remove the program itself with: npm uninstall -g ${PRODUCT.bin}`,
      ].join('\n'),
    );
    return;
  }

  await stopRanker(sys.home);
  const resolved = path.resolve(home);
  if (opts.deleteData) {
    if (!fs.existsSync(path.join(resolved, PRODUCT.dbFile)) || resolved === path.parse(resolved).root || isInside(os.homedir(), resolved)) throw new CliError(`${resolved} does not look like a ${PRODUCT.name} home folder; not deleting it`, EXIT.blocked);
    if (plan.notOurs.length) throw new CliError(`${resolved} also holds files that ${PRODUCT.name} did not put there, so nothing was changed: ${plan.notOurs.join(', ')}`, EXIT.blocked, 'move them somewhere else and run it again, or leave out --delete-data');
    if (!sys.db.seize()) throw new CliError('Another program is using this home, so nothing was changed', EXIT.unavailable, `close the agent sessions, dashboards and services that use ${PRODUCT.name}, then run it again`);
    sys.db.release();
  }

  const done: { installs: { id: string; result: string }[]; projects: { dir: string; result: string }[]; tasks: { name: string; result: string }[]; missingProjects: string[]; dataDeleted: boolean } = { installs: [], projects: [], tasks: [], missingProjects: missing, dataDeleted: false };
  for (let guard = 0; guard < 10_000; guard++) {
    const next = listInstallations(sys, { managedOnly: true, status: 'installed', limit: 10_000 }).find((i) => !done.installs.some((d) => d.id === i.id && d.result !== 'rolled back'));
    if (!next) break;
    try {
      const r = rollback(sys, deps, next.id, { force: !!opts.force });
      done.installs.push({ id: next.id, result: `rolled back${r.preserved ? `; edited files copied to ${r.preserved}` : ''}${r.leftBehind.length ? `; could not delete ${r.leftBehind.join(', ')}` : ''}` });
    } catch (e: any) {
      done.installs.push({ id: next.id, result: `kept: ${e.message}` });
    }
  }
  for (const dir of projects) {
    try {
      const r = rollbackBootstrap(sys, dir);
      done.projects.push({ dir, result: r.kept.length ? `disconnected; kept: ${r.kept.join(', ')}` : 'disconnected' });
    } catch (e: any) {
      done.projects.push({ dir, result: `kept: ${e.message}` });
    }
  }
  for (const c of connections) {
    try {
      const r = disconnectHost(sys, c.id);
      done.projects.push({ dir: `${c.host}: ${c.project ?? 'user account'}`, result: r.kept.length ? `disconnected; kept: ${r.kept.join(', ')}` : 'disconnected' });
    } catch (e: any) {
      done.projects.push({ dir: c.id, result: `kept: ${e.message}` });
    }
  }
  for (const name of tasks) done.tasks.push({ name, result: await removeTask(name) });
  const kept = [...done.installs, ...done.projects, ...done.tasks].filter((x) => x.result.startsWith('kept'));
  emit(sys.db, 'system.uninstalled', PRODUCT.version, { installs: done.installs.length, projects: done.projects.length, kept: kept.length, deleteData: !!opts.deleteData });
  if (opts.deleteData) {
    if (kept.length) throw new CliError(`${kept.length} item(s) could not be undone, so the home folder (which records them) was kept:\n${kept.map((k) => `  ${'id' in k ? k.id : 'dir' in k ? k.dir : k.name}: ${k.result}`).join('\n')}`, EXIT.blocked, 'resolve them and run again', done);
    sys.close();
    deleteFolder(resolved);
    done.dataDeleted = true;
  }
  ctx.out({ ok: !kept.length, ...done, home }, () =>
    [
      ...done.installs.map((d) => `${d.result.startsWith('kept') ? 'kept   ' : 'removed'}  installation ${d.id}: ${d.result}`),
      ...done.projects.map((d) => `${d.result.startsWith('kept') ? 'kept   ' : 'removed'}  project ${d.dir}: ${d.result}`),
      ...done.tasks.map((d) => `${d.result.startsWith('kept') ? 'kept   ' : 'removed'}  scheduled task ${d.name}: ${d.result}`),
      ...[...missingText, ...cronText].map((l) => l.replace(/^ {2}/, '')),
      done.dataDeleted ? `deleted  ${home}` : `kept     ${home} (your registry and history; delete it with --delete-data)`,
      '',
      `Remove the program itself with: npm uninstall -g ${PRODUCT.bin}`,
    ].join('\n'),
  );
  if (kept.length) process.exitCode = EXIT.blocked;
}
