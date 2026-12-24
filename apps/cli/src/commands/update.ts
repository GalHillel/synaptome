import type { Command } from 'commander';
import { localTime, PRODUCT } from '@synaptome/core';
import { CliError, type Ctx, EXIT, action, kv } from '../ctx';
import fs from 'node:fs';
import path from 'node:path';
import { stopRanker } from '../ranker-client';
import { downloadVerified, launcherStaleness, updateCheck, versionPanel } from '../versions';
import { bridgeUpdate, bridgedProjects } from './bridge';
import { locateInstallation, readRecords, rollbackUpgrade, upgrade } from './upgrade';

const when = (s?: string | null) => (s ? localTime(s).slice(0, 16) : '');
const channelOf = (c?: string): 'stable' | 'beta' => {
  if (!c || c === 'stable') return 'stable';
  if (c === 'beta') return 'beta';
  throw new CliError(`unknown channel "${c}"`, EXIT.usage, 'use stable or beta');
};

export function registerUpdate(program: Command) {
  program
    .command('versions')
    .description('every version in play: this copy, the database schema, npm latest and next, the service, each connected project and open sessions')
    .action(
      action(async (ctx) => {
        const p = await versionPanel(ctx.sys);
        const stale = p.projects.filter((x) => x.stale);
        const old = p.sessions.filter((s) => s.note);
        const staleHosts = p.hosts.filter((x) => x.stale);
        ctx.out(p, () =>
          [
            kv([
              ['running', `${PRODUCT.name} ${p.running.version} (${p.running.where}: ${p.running.path})`],
              ['database schema', `${p.schema.database} (this copy knows ${p.schema.code}: ${p.schema.note})`],
              ['npm', p.npm.error ? `unavailable: ${p.npm.error}` : `latest ${p.npm.latest ?? 'none'}, next ${p.npm.next ?? 'none'}`],
              ['service', `${p.service.state}${p.service.since ? ` since ${when(p.service.since)}` : ''}${p.service.version ? `, version ${p.service.version}` : p.service.state === 'never run' ? '' : ', version not recorded (started by 0.2.1 or earlier)'}`],
              ['last upgrade', p.lastUpgrade ? `${p.lastUpgrade.from} -> ${p.lastUpgrade.to ?? '?'} ${p.lastUpgrade.status} ${when(p.lastUpgrade.at)}` : p.historyProblem ?? 'none recorded'],
            ]),
            '',
            `connected projects (${p.projects.length}, ${stale.length} stale):`,
            ...(p.projects.length ? p.projects.map((x) => `  ${x.stale ? '!' : ' '} ${x.dir}  ${x.stale ?? `version ${x.launcherVersion ?? PRODUCT.version}`}`) : ['  none']),
            ...(stale.length ? [`  repair: ${PRODUCT.bin} self-update launchers --fix`] : []),
            '',
            `connected hosts (${p.hosts.length}, ${staleHosts.length} stale):`,
            ...(p.hosts.length ? p.hosts.map((x) => `  ${x.stale ? '!' : ' '} ${x.host}  ${x.project ?? 'user account'}${x.stale ? `  ${x.stale}` : ''}`) : ['  none']),
            ...(staleHosts.length ? [`  repair: ${PRODUCT.bin} repair --fix`] : []),
            '',
            `sessions not ended (${p.sessions.length}; active = seen in the last 10 minutes):`,
            ...(p.sessions.length ? p.sessions.slice(0, 10).map((s) => `    ${s.id.slice(0, 12).padEnd(12)}  ${s.state.padEnd(6)}  ${s.startedAt ? `started ${when(s.startedAt)}` : 'start not recorded'}, last seen ${when(s.lastSeenAt)}  ${s.project ?? ''}${s.note ? `\n      ${s.note}` : ''}`) : ['  none']),
            ...(p.sessions.length > 10 ? [`    … and ${p.sessions.length - 10} more (--json lists them)`] : []),
            ...(old.length ? ['', `${old.length} session(s) still run the version from before the last upgrade; restart them to load the new one.`] : []),
          ].join('\n'),
        );
      }),
    );

  const update = program.command('self-update').description('check for, apply and undo updates of Synaptome itself; repair project launchers');
  update
    .command('check')
    .description('compare this copy with npm (notifies once per new version; installs nothing)')
    .option('--channel <channel>', 'stable (dist-tag latest) or beta (dist-tag next)', 'stable')
    .action(
      action(async (ctx, opts: { channel?: string }) => {
        const channel = channelOf(opts.channel);
        const panel = await versionPanel(ctx.sys);
        const r = { ok: !panel.npm.error, ...updateCheck(ctx.sys, panel, channel) };
        if (!r.ok) process.exitCode = EXIT.unavailable;
        ctx.out(r, () => kv([['this copy', r.current], [`available (${r.channel})`, r.available ?? 'none'], ['result', r.note], ...(r.integrity ? [['integrity', r.integrity] as [string, string]] : [])]));
      }),
    );
  async function fetchVerified(ctx: Ctx, channel: string | undefined, acceptBreaking: boolean) {
    const panel = await versionPanel(ctx.sys);
    const r = updateCheck(ctx.sys, panel, channelOf(channel));
    if (!r.available) throw new CliError(`Nothing to apply: ${r.note}`, EXIT.unavailable);
    if (!r.newer) return { r, file: null };
    if (r.breaking && !acceptBreaking) throw new CliError(`${r.available} is a breaking version for ${r.current}`, EXIT.blocked, 'read its release notes, then add --accept-breaking');
    const tarball = panel.npm.tarball[r.available];
    if (!tarball || !r.integrity) throw new CliError(`The registry publishes no package file or integrity for ${r.available}`, EXIT.blocked, 'nothing was installed');
    try {
      return { r, file: await downloadVerified(tarball, r.integrity, path.join(ctx.sys.home, 'versions', 'downloads')) };
    } catch (e) {
      throw new CliError((e as Error).message, EXIT.blocked, 'the installed copy was not touched');
    }
  }
  update
    .command('stage')
    .description('download the newest version of a channel and verify it against the published integrity, without installing it')
    .option('--channel <channel>', 'stable or beta', 'stable')
    .option('--accept-breaking', 'allow a major (or 0.x minor) version')
    .action(
      action(async (ctx, opts: { channel?: string; acceptBreaking?: boolean }) => {
        const { r, file } = await fetchVerified(ctx, opts.channel, !!opts.acceptBreaking);
        ctx.out({ ok: true, ...r, staged: file }, () => (file ? kv([['staged', file], ['version', r.available!], ['integrity', `${r.integrity} (verified)`], ['install', `${PRODUCT.bin} self-update apply${r.channel === 'beta' ? ' --channel beta' : ''}`]]) : `${PRODUCT.name} ${r.current} is up to date on the ${r.channel} channel`));
      }),
    );
  update
    .command('apply')
    .description('install the newest version of a channel through the transactional upgrade (previous version and database copy kept for rollback)')
    .option('--channel <channel>', 'stable or beta', 'stable')
    .option('--accept-breaking', 'allow a major (or 0.x minor) version')
    .action(
      action(async (ctx, opts: { channel?: string; acceptBreaking?: boolean }) => {
        const inst = locateInstallation();
        if (!inst) throw new CliError('This copy runs from a development checkout; self-update never targets a checkout', EXIT.blocked, 'update the checkout with git; self-update apply is for a copy installed with npm');
        const w = ctx.sys.db.get<{ owner: string | null; pid: number | null; heartbeat_at: string | null }>("SELECT owner, pid, heartbeat_at FROM watch_state WHERE id='discover'");
        if (w?.owner && w.heartbeat_at && Date.now() - Date.parse(w.heartbeat_at) < 120_000) throw new CliError(`The service is running for this home (process ${w.pid})`, EXIT.blocked, 'stop it (Ctrl+C in its terminal), apply, then start it again');
        const { r, file } = await fetchVerified(ctx, opts.channel, !!opts.acceptBreaking);
        if (!file) return ctx.out({ ok: true, changed: false, ...r }, () => `${PRODUCT.name} ${r.current} is up to date on the ${r.channel} channel`);
        await stopRanker(ctx.sys.home);
        await upgrade(ctx, inst, file, readRecords(ctx.sys.home), { expect: r.available! });
        fs.rmSync(file, { force: true });
      }),
    );
  update
    .command('rollback')
    .description('return to the version before the last upgrade; a database changed since is kept unless --discard-newer-data')
    .option('--discard-newer-data', 'allow replacing a database changed after a schema-changing upgrade (the current one is copied to backups first)')
    .action(
      action(async (ctx, opts: { discardNewerData?: boolean }) => {
        const inst = locateInstallation();
        if (!inst) throw new CliError('This copy runs from a development checkout; there is no installed version to roll back', EXIT.blocked);
        await stopRanker(ctx.sys.home);
        return rollbackUpgrade(ctx, inst, readRecords(ctx.sys.home), !!opts.discardNewerData);
      }),
    );
  update
    .command('history')
    .description('upgrades and rollbacks of this home')
    .action(
      action((ctx) => {
        const records = readRecords(ctx.sys.home);
        ctx.out(records, () => (records.length ? records.map((r) => `${when(r.at)}  ${r.from} -> ${r.to ?? r.spec}  ${r.status}  schema ${r.fromSchema} -> ${r.toSchema ?? '?'}${r.detail ? `  (${r.detail})` : ''}`).join('\n') : 'no upgrades recorded'));
      }),
    );
  update
    .command('launchers')
    .description('connected projects whose bridge starts an old or missing copy; --fix points them at this copy (parts you changed are kept)')
    .option('--fix', 'update each stale bridge in place')
    .action(
      action((ctx, opts: { fix?: boolean }) => {
        const rows = bridgedProjects(ctx.sys).map((p) => ({ dir: p.dir, present: p.present, launcher: p.launcher, stale: launcherStaleness(p) }));
        const stale = rows.filter((r) => r.stale);
        const fixed: { dir: string; updated: string[]; kept: string[] }[] = [];
        const failed: { dir: string; error: string }[] = [];
        if (opts.fix)
          for (const r of stale.filter((x) => x.present)) {
            try {
              fixed.push(bridgeUpdate(ctx.sys, r.dir));
            } catch (e) {
              failed.push({ dir: r.dir, error: (e as Error).message });
            }
          }
        ctx.out({ projects: rows, stale: stale.length, fixed, failed }, () =>
          [
            ...(rows.length ? rows.map((r) => `${r.stale ? '!' : ' '} ${r.dir}  ${r.stale ?? 'current'}`) : ['no connected projects']),
            ...(opts.fix ? ['', ...fixed.map((f) => `fixed ${f.dir}: updated ${f.updated.join(', ') || 'nothing'}${f.kept.length ? `; kept your changes in ${f.kept.join(', ')}` : ''}`), ...failed.map((f) => `could not fix ${f.dir}: ${f.error}`)] : stale.some((x) => x.present) ? ['', `fix: ${PRODUCT.bin} self-update launchers --fix`] : []),
            ...(stale.some((x) => !x.present) ? [`projects whose bridge record is gone need: ${PRODUCT.bin} bridge init <dir>`] : []),
          ].join('\n'),
        );
        if (failed.length) process.exitCode = EXIT.error;
      }),
    );
}
