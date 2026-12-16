import { spawn } from 'node:child_process';
import type { Command } from 'commander';
import { PRODUCT, openSystem, setOrigin } from '@synaptome/core';
import { freshnessReport, maintenanceJobs, serviceInstallPlan, startServer } from '@synaptome/service';
import { buildConnectorRegistry } from '@synaptome/connectors';
import { WatchBusyError, runWatch, setWatchPaused, watchStatus } from '@synaptome/discovery';
import { watchPeriodicJobs } from './discovery';
import { cachedVersionPanel, selfUpdateJob } from '../versions';
import { CliError, EXIT, action } from '../ctx';

export function registerUi(program: Command) {
  program
    .command('dashboard')
    .description('start the Web Command Center on this machine (loopback only)')
    .option('-p, --port <port>', 'port to listen on', '4319')
    .option('--no-open', 'do not open a browser window')
    .action(async (opts: { port: string; open: boolean }, cmd: Command) => {
      const g = cmd.optsWithGlobals();
      setOrigin('web');
      const sys = openSystem(g.home);
      const { buildWebAssets } = await import('@synaptome/command-center/build');
      let server;
      try {
        server = await startServer(sys, { port: Number(opts.port), assets: buildWebAssets, versions: cachedVersionPanel(sys) });
      } catch (e: any) {
        sys.close();
        const inUse = e?.code === 'EADDRINUSE';
        const msg = inUse ? `Port ${opts.port} is already in use` : e?.message ?? String(e);
        if (g.json) process.stdout.write(JSON.stringify({ ok: false, error: { message: msg } }) + '\n');
        else process.stderr.write(`error: ${msg}\n${inUse ? '  hint: another dashboard may be running; use --port <n> for a second one\n' : ''}`);
        process.exitCode = inUse ? EXIT.unavailable : EXIT.error;
        return;
      }
      if (g.json) process.stdout.write(JSON.stringify({ ok: true, url: server.url, port: server.port, home: sys.home }) + '\n');
      else process.stdout.write(`${PRODUCT.name} Command Center\n  ${server.url}\n  home ${sys.home}\n  loopback only; press Ctrl+C to stop\n`);
      if (opts.open && !g.json && process.stdout.isTTY) {
        const [bin, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', server.url]] : process.platform === 'darwin' ? ['open', [server.url]] : ['xdg-open', [server.url]];
        spawn(bin, args as string[], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
      }
      const stop = async () => {
        await server.close();
        sys.close();
        process.exit(0);
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    });

  const service = program.command('service').description('the operations service: continuous discovery, maintenance and the local API in one foreground process');
  service
    .command('run')
    .description("run in the foreground until stopped: discovery on each source's cadence, source discovery, policy re-checks, retention, daily backups, freshness, and the local API for the Web Command Center")
    .option('-p, --port <port>', 'local API and Web port (loopback only)', '4319')
    .option('--no-web', 'do not serve the API and Web Command Center')
    .option('--tick <seconds>', 'seconds between passes (default: setting discovery.watchTickSeconds)')
    .action(
      action(async (ctx, opts: { port: string; web: boolean; tick?: string }) => {
        const reg = buildConnectorRegistry(ctx.sys);
        let server: Awaited<ReturnType<typeof startServer>> | null = null;
        if (opts.web) {
          const { buildWebAssets } = await import('@synaptome/command-center/build');
          server = await startServer(ctx.sys, { port: Number(opts.port), assets: buildWebAssets, versions: cachedVersionPanel(ctx.sys) });
        }
        const stop = new AbortController();
        const onSignal = () => {
          if (stop.signal.aborted) process.exit(130);
          process.stderr.write('stopping after the current page (Ctrl+C again to force)…\n');
          stop.abort();
        };
        process.on('SIGINT', onSignal);
        process.on('SIGTERM', onSignal);
        const say = (line: string) => !ctx.json && process.stdout.write(`${new Date().toISOString().slice(11, 19)}  ${line}\n`);
        if (server) say(`local API and Web Command Center at ${server.url} (loopback only)`);
        try {
          await runWatch(ctx.sys, reg, {
            signal: stop.signal,
            tickMs: opts.tick ? Math.max(5, Number(opts.tick)) * 1000 : undefined,
            periodic: [...watchPeriodicJobs(ctx.sys, reg), ...maintenanceJobs(ctx.sys), selfUpdateJob(ctx.sys)],
            onEvent: (e) => {
              if (e.type === 'started') say(`service running (process ${process.pid}); Ctrl+C to stop`);
              if (e.type === 'job') say(`${e.sourceId} ${e.mode}: ${e.report.status}, ${e.report.added} new, ${e.report.updated} updated${e.report.error ? ` (${e.report.error})` : ''}`);
              if (e.type === 'periodic') say(`${e.id}: ${e.detail}`);
              if (e.type === 'paused') say('paused (synaptome service resume)');
              if (e.type === 'stopped') say(`stopped: ${e.reason}`);
            },
          });
        } catch (e) {
          if (e instanceof WatchBusyError) throw new CliError(e.message, EXIT.blocked, 'one service or watcher per home: synaptome service status');
          throw e;
        } finally {
          process.off('SIGINT', onSignal);
          process.off('SIGTERM', onSignal);
          await server?.close();
        }
      }),
    );
  service
    .command('status')
    .description('running or stopped since when, what each source has due, the latest maintenance results and how fresh discovery is')
    .action(
      action((ctx) => {
        const st = watchStatus(ctx.sys, buildConnectorRegistry(ctx.sys));
        const jobs = ctx.sys.db.all<any>("SELECT subject, MAX(ts) at FROM events WHERE type='scheduler.job' GROUP BY subject ORDER BY subject");
        const detail = (id: string) => {
          try {
            return JSON.parse(ctx.sys.db.get<any>("SELECT payload FROM events WHERE type='scheduler.job' AND subject=? ORDER BY id DESC LIMIT 1", id)?.payload ?? '{}').detail ?? '';
          } catch {
            return '';
          }
        };
        const fresh = freshnessReport(ctx.sys);
        const when = (s?: string | null) => (s ? s.slice(0, 16).replace('T', ' ') : '');
        ctx.out({ ...st, maintenance: jobs, freshness: fresh }, () =>
          [
            st.state === 'running' ? `service: RUNNING since ${when(st.since)} (process ${st.pid}, heartbeat ${st.heartbeatAgeSeconds} s ago)${st.paused ? ', PAUSED' : ''}` : st.state === 'never-run' ? 'service: never run in this home (synaptome service run)' : `service: ${st.state === 'stopped' ? 'STOPPED' : 'NOT RESPONDING'} since ${when(st.since)} (${st.stopReason ?? 'no reason recorded'})`,
            '',
            'jobs:',
            ...(jobs.length ? jobs.map((j) => `  ${String(j.subject).padEnd(20)} ${when(j.at)}  ${detail(j.subject)}`.slice(0, 160)) : ['  none run yet']),
            '',
            'freshness (last 7 days, time from publication to discovery):',
            ...(fresh.length ? fresh.slice(0, 8).map((f) => `  ${f.sourceId.padEnd(24)} ${f.entries} new; median ${f.medianHours} h, p90 ${f.p90Hours} h`) : ['  no new entries with a publication date']),
            '',
            'next scans:',
            ...st.jobs.slice(0, 12).map((j) => `  ${j.sourceId.padEnd(24)} ${j.mode.padEnd(11)} ${j.due ? 'now' : when(j.nextDue) || 'off'}  ${j.reason}`),
          ].join('\n'),
        );
      }),
    );
  service
    .command('logs')
    .description('what the service did: scans, jobs, starts and stops')
    .option('-n, --limit <n>', 'entries', '30')
    .action(
      action((ctx, opts: { limit: string }) => {
        const rows = ctx.sys.db.all<any>("SELECT ts, type, subject, payload FROM events WHERE type LIKE 'watch.%' OR type = 'scheduler.job' OR (type LIKE 'scan.%' AND origin = 'watch') OR type = 'service.freshness' ORDER BY id DESC LIMIT ?", Number(opts.limit));
        ctx.out(rows, () => (rows.length ? rows.map((r) => `${String(r.ts).slice(0, 19).replace('T', ' ')}  ${String(r.type).padEnd(16)} ${String(r.subject).padEnd(22)} ${String(r.payload ?? '').slice(0, 100)}`).join('\n') : 'nothing recorded yet'));
      }),
    );
  for (const [verb, paused] of [['pause', true], ['resume', false]] as const) {
    service
      .command(`${verb} [source]`)
      .description(`${verb} the running service, or one source (effective at its next pass)`)
      .action(
        action((ctx, sourceId?: string) => {
          setWatchPaused(ctx.sys, paused, sourceId);
          ctx.out({ ok: true, paused, source: sourceId ?? null }, () => `${sourceId ?? 'service'} ${paused ? 'paused' : 'resumed'}`);
        }),
      );
  }
  service
    .command('install')
    .description('show how to start the service at logon with Windows Task Scheduler (the command is printed, never run: registering an OS task is your decision)')
    .action(
      action((ctx) => {
        const p = serviceInstallPlan(ctx.sys.home);
        ctx.out(p, () => [p.note, '', 'to register (run it yourself):', `  ${p.create}`, '', 'to remove:', `  ${p.remove}`].join('\n'));
      }),
    );

  program
    .command('tui', { isDefault: true })
    .description('open the Terminal Workbench (also what plain `synaptome` does)')
    .option('--theme <theme>', 'dark | light | auto')
    .option('--mouse', 'click to select, wheel to scroll (Shift+drag still selects text in most terminals)')
    .option('--no-mouse', 'keyboard only, even if the ui.mouse setting is on')
    .action(async (opts: { theme?: string; mouse?: boolean }, cmd: Command) => {
      const g = cmd.optsWithGlobals();
      if (!process.stdout.isTTY || !process.stdin.isTTY) {
        const msg = 'The Terminal Workbench needs an interactive terminal';
        if (g.json) process.stdout.write(JSON.stringify({ ok: false, error: { code: EXIT.usage, message: msg, hint: 'use non-interactive commands, e.g. synaptome status --json' } }) + '\n');
        else process.stderr.write(`error: ${msg}\n  hint: for scripts use the non-interactive commands, e.g. synaptome status --json (see synaptome --help)\n`);
        process.exitCode = EXIT.usage;
        return;
      }
      if (opts.theme && !['dark', 'light', 'auto'].includes(opts.theme)) {
        process.stderr.write(`error: unknown theme "${opts.theme}"\n  hint: use dark, light or auto\n`);
        process.exitCode = EXIT.usage;
        return;
      }
      const { runWorkbench } = await import('@synaptome/terminal-workbench');
      await runWorkbench({ home: g.home, theme: opts.theme, mouse: opts.mouse, versions: (s) => cachedVersionPanel(s) });
      // The terminal is already restored; do not let a lingering stdin handle keep the shell waiting.
      process.exit(process.exitCode ?? 0);
    });
}
