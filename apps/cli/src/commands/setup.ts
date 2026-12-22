import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import { PRODUCT, type Sys, cliOrigin, emit, pathsFor, privacyReport, purgeHistory } from '@synaptome/core';
import { checkInstallations, listInstallations, restoreMissingInstall, rollback } from '@synaptome/acquisition';
import { createApi, disconnectHost, listHostConnections, listHosts, recoverHosts, runDiagnostics } from '@synaptome/service';
import { snapshotProvider } from '@synaptome/core';
import { CliError, type Ctx, EXIT, action, kv } from '../ctx';
import { depsFor } from './acquisition';
import { applyBootstrap, bootstrapFromLock, planBootstrap, rollbackBootstrap } from '../bootstrap';
import { buildDesktopBundle } from '../mcpb';
import { bridgeInit, bridgeRemove, bridgeStatus, bridgeUpdate, bridgedProjects, launcherPath } from './routing';

/**
 * Installation lifecycle on this machine (Phase 10): `init` sets up and verifies, `repair` finds and fixes what drifted,
 * `uninstall --everything` removes what Synaptome created. None of them changes a host or a project the user did not
 * name, and data is deleted only when asked by name.
 */

const INSTALL_RECORD = 'install.json';
export const installRecordPath = (sys: Sys) => path.join(sys.home, INSTALL_RECORD);

function writeInstallRecord(sys: Sys, extra: Record<string, unknown> = {}) {
  const file = installRecordPath(sys);
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const rec = { product: PRODUCT.name, version: PRODUCT.version, initialisedAt: prev.initialisedAt ?? new Date().toISOString(), updatedAt: new Date().toISOString(), launcher: launcherPath(), platform: `${process.platform}-${process.arch}`, node: process.versions.node, ...extra };
  fs.writeFileSync(file, JSON.stringify(rec, null, 2) + '\n');
  return rec;
}

/** What Synaptome promises before it is used; printed by init. */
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
        const when = (s: string | null) => (s ? s.slice(0, 10) : '—');
        ctx.out(r, () =>
          [
            'stored in this home (never sent anywhere):',
            ...r.categories.map((c) => `  ${c.title.padEnd(22)} ${String(c.rows).padStart(7)} rows since ${when(c.oldest)}  (${c.kind}; ${c.retention})\n      ${c.holds}`),
            `  spool files waiting to be collected: ${r.spoolFiles}`,
            `  backups: ${r.backups.files} file(s): ${r.backups.note}`,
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
    .description('remove routed tasks, Claude Code session records and/or finished workflow runs (all, or older than --before); capabilities, audits, policy decisions and your verdicts stay')
    .option('--routing', 'routed task text, served capabilities and gap samples')
    .option('--sessions', 'Claude Code session records and the signals derived from them')
    .option('--workflows', 'finished workflow runs with their steps, notes and model call records')
    .option('--before <date>', 'only records older than this date')
    .option('--backups', 'also delete the database copies in backups/ (they hold the same history)')
    .option('--yes', 'do it (without it, only shows what would be removed)')
    .action(
      action((ctx, opts: { routing?: boolean; sessions?: boolean; workflows?: boolean; before?: string; backups?: boolean; yes?: boolean }) => {
        const kinds = (['routing', 'sessions', 'workflows'] as const).filter((k) => opts[k]);
        if (!kinds.length) throw new CliError('Name what to purge', EXIT.usage, '--routing, --sessions and/or --workflows');
        if (!opts.yes) {
          const r = privacyReport(ctx.sys);
          const sel = r.categories.filter((c) => kinds.includes(c.kind));
          ctx.out({ dryRun: true, kinds, before: opts.before ?? null, categories: sel, backups: opts.backups ? r.backups.files : 0 }, () => [`would remove${opts.before ? ` records older than ${opts.before} from` : ''}:`, ...sel.map((c) => `  ${c.title}: up to ${c.rows} rows`), ...(opts.backups ? [`  ${r.backups.files} backup file(s)`] : []), '', 'nothing changed; add --yes to do it'].join('\n'));
          return;
        }
        let res: ReturnType<typeof purgeHistory>;
        try {
          res = purgeHistory(ctx.sys, { kinds: [...kinds], before: opts.before, backups: opts.backups });
        } catch (e) {
          throw new CliError((e as Error).message, EXIT.usage);
        }
        ctx.out({ ok: true, ...res }, () => [`removed:`, ...Object.entries(res.removed).map(([t, n]) => `  ${t.padEnd(20)} ${n}`), ...(res.spoolFiles ? [`  spool files          ${res.spoolFiles}`] : []), ...(res.backups ? [`  backup files         ${res.backups}`] : []), 'deleted text is overwritten in the database file'].join('\n'));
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
          ctx.out(r, () => [`removed ${r.removed.length} file(s) or entr(ies)`, ...r.kept.map((k) => `kept (changed after bootstrap): ${k}`)].join('\n'));
          return;
        }
        const deps = depsFor(ctx.sys, { project: dir });
        if (opts.fromLock) {
          const r = await bootstrapFromLock(ctx.sys, deps, dir, path.resolve(opts.fromLock), { approve: opts.approve, origin: cliOrigin(ctx.json) });
          ctx.out(r, () => [`placed ${r.placed.length} capabilit(ies) from the lockfile`, ...r.problems.map((p) => `problem: ${p}`), ...r.claims.map((c) => `the lockfile says ${c.capabilityId} was approved by "${c.approvedBy}": a claim, not checked and not used`), ...r.skipped.map((s) => `not placed: ${s.capabilityId} (${s.reason})`)].join('\n'));
          return;
        }
        const plan = planBootstrap(ctx.sys, dir, { max: Number(opts.max) });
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
    .option('--no-hook', 'with --project: no prompt hook, only the MCP server and the bridge skill')
    .option('--inventory', 'index and audit the skills already installed for Claude Code (read only)')
    .action(
      action(async (ctx, opts: { project?: string; hook: boolean; inventory?: boolean }) => {
        const sys = ctx.sys;
        const api = createApi(sys, { origin: 'cli' });
        const firstTime = !fs.existsSync(installRecordPath(sys));
        const major = Number(process.versions.node.split('.')[0]);
        const system = { os: `${os.type()} ${os.release()}`, platform: `${process.platform}-${process.arch}`, node: process.versions.node, nodeOk: major >= 24, shell: process.env.ComSpec && !process.env.PSModulePath ? 'cmd' : process.env.PSModulePath ? 'PowerShell' : (process.env.SHELL ?? 'unknown'), windowsTerminal: !!process.env.WT_SESSION };
        const schema = sys.db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')!.v;
        const hosts = listHosts(sys).hosts.filter((h) => h.lifecycle !== 'discontinued');
        const inventory = opts.inventory ? await api.call('inventory.run') : null;
        const project = opts.project ? bridgeInit(sys, opts.project, { hook: opts.hook }) : null;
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
            ...(project ? ['', 'PROJECT', `  connected ${project.dir}${project.hook ? ' (MCP server, bridge skill, prompt hook)' : ' (MCP server, bridge skill)'}`, `  undo: ${PRODUCT.bin} bridge remove "${project.dir}"`] : []),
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

  // 1. Home folder layout.
  const p = pathsFor(sys.home);
  for (const [name, dir] of Object.entries(p).filter(([k]) => !['home', 'db'].includes(k))) if (!fs.existsSync(dir)) add({ area: 'home', item: name, problem: `${dir} is missing`, fix: 'recreate the empty folder' }, () => fs.mkdirSync(dir, { recursive: true }));
  if (!fs.existsSync(installRecordPath(sys))) add({ area: 'home', item: INSTALL_RECORD, problem: 'no installation record (init never ran here, or it was deleted)', fix: 'write it' }, () => writeInstallRecord(sys));

  // 2. Database: an integrity failure is reported, never "fixed" by rewriting data.
  const integrity = sys.db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check;
  if (integrity !== 'ok') {
    const backups = fs.existsSync(p.backups) ? fs.readdirSync(p.backups).filter((f) => f.endsWith('.db')).sort() : [];
    add({ area: 'database', item: PRODUCT.dbFile, problem: `integrity check: ${integrity}`, fix: null });
    if (backups.length) found[found.length - 1].problem += `; latest backup: ${path.join(p.backups, backups[backups.length - 1])}`;
  }

  // 3. Stored snapshots: each one is re-hashed against its recorded content hash.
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

  // 4. Installed files against the fingerprint taken at install time.
  for (const c of checkInstallations(sys, deps)) {
    if (c.state === 'ok') continue;
    add({ area: 'install', item: `${c.id} ${c.capabilityId} (${c.scope})`, problem: `${c.target}: ${c.detail}`, fix: c.state === 'missing' ? 'put it back from the stored version' : null }, c.state === 'missing' ? () => void restoreMissingInstall(sys, deps, c.id) : undefined);
  }

  // 5. Connected projects: record gone, files gone, or pointing at a launcher that no longer exists.
  for (const c of listHostConnections(sys)) {
    if (c.status === 'applying') add({ area: 'host', item: c.id, problem: 'connecting this host was interrupted halfway', fix: 'put its files back as they were' }, () => void recoverHosts(sys));
    else for (const p of c.parts.filter((x) => x.state !== 'ok')) add({ area: 'host', item: c.id, problem: `${p.part} in ${p.file} is ${p.state}`, fix: null });
  }
  for (const b of bridgedProjects(sys)) {
    if (!b.present) {
      add({ area: 'project', item: b.dir, problem: 'the bridge record is gone from the project (removed by hand?)', fix: 'forget the project' }, () => void emit(sys.db, 'bridge.removed', b.dir, { by: 'repair' }));
      continue;
    }
    const state = bridgeStatus(b.dir, sys.home);
    const problems = [
      ...state.parts.filter((p) => p.state === 'missing').map((p) => `${p.name} missing`),
      b.launcher && !fs.existsSync(b.launcher) && `launcher ${b.launcher} no longer exists`,
      b.launcher && path.resolve(b.launcher) !== path.resolve(launcherPath()) && fs.existsSync(launcherPath()) && `points at another installation (${b.launcher})`,
      state.format === 1 && 'recorded in the old format (no ownership hashes)',
    ].filter(Boolean) as string[];
    // Updated in place, part by part: anything the user changed in the project is kept (never remove-then-add).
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

/**
 * Everything Synaptome created outside its home folder, undone: every live managed installation is rolled back
 * (newest first, so each puts back exactly what it replaced) and every connected project is disconnected. Without
 * --yes it only lists what it would do. The home folder (registry, history, backups) is kept unless --delete-data
 * is given too. Edited installs are left in place unless --force (then the edits are copied to the backups first,
 * which --delete-data would remove, so the two are refused together).
 */
export async function uninstallEverything(ctx: Ctx, opts: { yes?: boolean; deleteData?: boolean; force?: boolean }) {
  const sys = ctx.sys;
  const deps = depsFor(sys);
  if (opts.deleteData && opts.force) throw new CliError('--force keeps copies of edited files in the home folder, which --delete-data would delete', EXIT.usage, 'run uninstall --everything --force --yes first, move the copies you want, then --delete-data');
  const installs = listInstallations(sys, { managedOnly: true, status: 'installed', limit: 10_000 });
  const projects = bridgedProjects(sys).filter((b) => b.present);
  const connections = listHostConnections(sys);
  const home = sys.home;
  const plan = {
    installs: installs.map((i) => ({ id: i.id, capabilityId: i.capabilityId, scope: i.scope, target: i.targetPath })),
    projects: projects.map((b) => b.dir),
    hosts: connections.map((c) => c.id),
    deleteData: !!opts.deleteData,
    home,
  };
  if (!opts.yes) {
    ctx.out({ ok: true, dryRun: true, plan }, () =>
      [
        'Nothing was changed. With --yes this would:',
        `  roll back ${installs.length} installation(s)${installs.some((i) => i.scope === 'real') ? `, ${installs.filter((i) => i.scope === 'real').length} of them in real host folders` : ''}`,
        ...installs.map((i) => `    ${i.id}  ${i.capabilityId}  (${i.scope})  ${i.targetPath}`),
        `  disconnect ${projects.length} project(s)`,
        ...projects.map((b) => `    ${b.dir}`),
        `  disconnect ${connections.length} host connection(s)`,
        ...connections.map((c) => `    ${c.host}  ${c.project ?? 'user account'}`),
        opts.deleteData ? `  then DELETE the home folder ${home} (registry, history, backups)` : `  keep the home folder ${home} (add --delete-data to delete it)`,
        '',
        `Then remove the program itself with: npm uninstall -g ${PRODUCT.bin}`,
      ].join('\n'),
    );
    return;
  }

  const done: { installs: { id: string; result: string }[]; projects: { dir: string; result: string }[]; dataDeleted: boolean } = { installs: [], projects: [], dataDeleted: false };
  // Newest first; a rollback can bring back an older installation, which the loop then rolls back too.
  for (let guard = 0; guard < 10_000; guard++) {
    const next = listInstallations(sys, { managedOnly: true, status: 'installed', limit: 10_000 }).find((i) => !done.installs.some((d) => d.id === i.id && d.result !== 'rolled back'));
    if (!next) break;
    try {
      const r = rollback(sys, deps, next.id, { force: !!opts.force });
      done.installs.push({ id: next.id, result: `rolled back${r.preserved ? `; edited files copied to ${r.preserved}` : ''}` });
    } catch (e: any) {
      done.installs.push({ id: next.id, result: `kept: ${e.message}` });
    }
  }
  for (const b of projects) {
    try {
      const r = bridgeRemove(sys, b.dir);
      done.projects.push({ dir: b.dir, result: r.kept.length ? `disconnected; kept what you changed: ${r.kept.join(', ')}` : 'disconnected' });
    } catch (e: any) {
      done.projects.push({ dir: b.dir, result: `kept: ${e.message}` });
    }
  }
  for (const c of connections) {
    try {
      const r = disconnectHost(sys, c.id);
      done.projects.push({ dir: `${c.host}: ${c.project ?? 'user account'}`, result: r.kept.length ? `disconnected; kept what you changed: ${r.kept.join(', ')}` : 'disconnected' });
    } catch (e: any) {
      done.projects.push({ dir: c.id, result: `kept: ${e.message}` });
    }
  }
  const kept = [...done.installs, ...done.projects].filter((x) => x.result.startsWith('kept'));
  emit(sys.db, 'system.uninstalled', PRODUCT.version, { installs: done.installs.length, projects: done.projects.length, kept: kept.length, deleteData: !!opts.deleteData });
  if (opts.deleteData) {
    if (kept.length) throw new CliError(`${kept.length} item(s) could not be undone, so the home folder (which records them) was kept`, EXIT.blocked, 'resolve them (see above) and run again');
    // Only a folder that is a Synaptome home, and never a drive root or the user's own home folder.
    const resolved = path.resolve(home);
    if (!fs.existsSync(path.join(resolved, PRODUCT.dbFile)) || resolved === path.parse(resolved).root || resolved === path.resolve(os.homedir())) throw new CliError(`${resolved} does not look like a ${PRODUCT.name} home folder; not deleting it`, EXIT.blocked);
    sys.close();
    fs.rmSync(resolved, { recursive: true, force: true });
    done.dataDeleted = true;
  }
  ctx.out({ ok: !kept.length, ...done, home }, () =>
    [
      ...done.installs.map((d) => `${d.result.startsWith('kept') ? 'kept   ' : 'removed'}  installation ${d.id}: ${d.result}`),
      ...done.projects.map((d) => `${d.result.startsWith('kept') ? 'kept   ' : 'removed'}  project ${d.dir}: ${d.result}`),
      done.dataDeleted ? `deleted  ${home}` : `kept     ${home} (your registry and history; delete it with --delete-data)`,
      '',
      `Remove the program itself with: npm uninstall -g ${PRODUCT.bin}`,
    ].join('\n'),
  );
  if (kept.length) process.exitCode = EXIT.blocked;
}
