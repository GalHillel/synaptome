import path from 'node:path';
import type { Command } from 'commander';
import { AuthorityError, PRODUCT, assertMayChangeSetting, cliOrigin, collectHostEvents, env, getPath, getSettings, overview, recentEvents, setSetting } from '@synaptome/core';
import { inspectHost } from '@synaptome/host-doctor';
import { runDiagnostics } from '@synaptome/service';
import { CliError, EXIT, action, kv, table } from '../ctx';

export function registerSystem(program: Command) {
  program
    .command('status')
    .description('real system state: registry, discovery, installs, routing')
    .action(
      action((ctx) => {
        collectHostEvents(ctx.sys); // what connected sessions reported since the last look
        const o = overview(ctx.sys);
        // Which copy is running: the development checkout and an installed package keep separate homes.
        const installation = (globalThis as any).__SYNAPTOME_INSTALL__ ?? { kind: 'unknown', root: null };
        const copy = installation.kind === 'development' ? `development checkout (${installation.root})` : installation.kind === 'package' ? `installed package (${installation.root})` : 'unknown';
        ctx.out({ product: PRODUCT.name, version: PRODUCT.version, home: ctx.sys.home, installation, ...o }, () =>
          [
            `${PRODUCT.name} ${PRODUCT.version}   home: ${ctx.sys.home}`,
            `running from: ${copy}`,
            '',
            kv([
              ['capabilities', `${o.capabilities.total}  ${fmt(o.capabilities.byStatus)}`],
              ['candidates', `${o.candidates.total}  ${fmt(o.candidates.byState)}`],
              ['pending approval', o.pendingApproval],
              ['installed', `${o.installations.active} managed (${o.installations.real} in real host dirs), ${o.installations.external} pre-existing on host, ${o.installations.rolledBack} rolled back, ${o.installations.failed} failed`],
              ['security', `${o.security.blocked} blocked, ${o.security.criticalAudits} audits with critical findings`],
              ['routing', `${o.routing.decisions} decisions, ${o.routing.activations} activations, ${o.routing.openGaps} open gaps`],
              ['forge', `${o.forge.candidates} candidates, ${o.forge.evalRuns} eval runs`],
              ['last scan', o.lastScan ? `#${o.lastScan.id} ${o.lastScan.source_id} ${o.lastScan.mode} ${o.lastScan.status} found=${o.lastScan.found} new=${o.lastScan.added} (${o.lastScan.started_at})` : 'never'],
            ]),
            '',
            o.sources.length ? table(o.sources, [{ key: 'id' }, { key: 'kind' }, { key: 'health' }, { key: 'last_scan_at', title: 'last scan' }]) : 'no sources registered yet (run: synaptome sources)',
          ].join('\n'),
        );
      }),
    );

  const homeDoctor = action((ctx) => {
    const checks = runDiagnostics(ctx.sys);
    const failed = checks.filter((c) => c.status === 'fail').length;
    ctx.out({ ok: failed === 0, failed, warnings: checks.filter((c) => c.status === 'warn').length, checks }, () =>
      checks.map((c) => `${{ ok: '[ ok ]', warn: '[warn]', fail: '[FAIL]' }[c.status]} ${c.label.padEnd(28)} ${c.detail}`).join('\n'),
    );
    if (failed) process.exitCode = EXIT.error;
  });
  program
    .command('doctor [what] [projectDir]')
    .description('run diagnostics (exit 1 when a check fails). "doctor host [project]": read-only map of the Claude Code hooks, MCP servers, plugins, skills and status line that shape sessions in a project, with findings')
    .action(async (what: string | undefined, projectDir: string | undefined, _opts: unknown, cmd: Command) => {
      if (what !== 'host') {
        if (what) {
          process.stderr.write(`error: unknown doctor target "${what}" (use: doctor, or doctor host [project])\n`);
          process.exitCode = EXIT.usage;
          return;
        }
        return homeDoctor(_opts, cmd);
      }
      // Reads configuration files only; does not open or create a Synaptome home.
      const json = !!cmd.optsWithGlobals().json;
      const r = inspectHost({ claudeHome: env('CLAUDE_ROOT'), project: path.resolve(projectDir ?? process.cwd()), claudeJson: env('CLAUDE_JSON') });
      const sev = { error: 'ERROR', warning: 'warn ', info: 'info ' } as const;
      process.stdout.write(
        json
          ? JSON.stringify(r, null, 2) + '\n'
          : [
              `project: ${r.project}`,
              `hooks: ${r.hooks.filter((h) => h.enabled).length} active (${r.hooks.length} defined)   MCP servers: ${r.mcp.filter((m) => m.enabled).length}   plugins: ${r.plugins.filter((p) => p.enabled).length} enabled of ${r.plugins.length}   skills: ${r.skills.map((s) => `${s.scope} ${s.count}`).join(', ')}`,
              `status line: ${r.statusLine.find((s) => s.effective) ? `${r.statusLine.find((s) => s.effective)!.scope} (${r.statusLine.find((s) => s.effective)!.origin})` : 'none'}`,
              ...(r.orchestrators.length ? ['', ...r.orchestrators.map((o) => `other orchestrator: ${o.name}\n  ${o.evidence.join('\n  ')}`)] : []),
              '',
              'hooks by event:',
              ...[...new Set(r.hooks.filter((h) => h.enabled).map((h) => h.event))].map((ev) => `  ${ev}: ${r.hooks.filter((h) => h.enabled && h.event === ev).map((h) => (h.scope === 'plugin' ? `plugin ${h.origin}` : h.scope)).join(', ')}`),
              '',
              r.findings.length ? 'findings (nothing was changed):' : 'findings: none',
              ...r.findings.map((f) => `  ${sev[f.severity]} ${f.message}\n         where: ${f.where}${f.fix ? `\n         fix: ${f.fix}` : ''}`),
            ].join('\n') + '\n',
      );
      if (r.findings.some((f) => f.severity === 'error')) process.exitCode = EXIT.error;
    });

  program
    .command('events')
    .description('recent system events (append-only log)')
    .option('-n, --limit <n>', 'number of events', '30')
    .option('--type <prefix>', 'filter by event type prefix, e.g. scan. or install.')
    .action(
      action((ctx, opts: { limit: string; type?: string }) => {
        const ev = recentEvents(ctx.sys.db, Number(opts.limit) || 30, opts.type).reverse();
        ctx.out(ev, () => table(ev.map((e) => ({ id: e.id, ts: e.ts.slice(0, 19).replace('T', ' '), type: e.type, subject: e.subject ?? '', origin: e.origin ?? '' })), [{ key: 'id' }, { key: 'ts' }, { key: 'type', max: 34 }, { key: 'subject', max: 50 }, { key: 'origin' }]));
      }),
    );

  const config = program.command('config').description('read or change settings');
  config
    .command('get [key]')
    .description('show all settings or one dotted key')
    .action(
      action((ctx, key?: string) => {
        const s = getSettings(ctx.sys.db);
        const v = key ? getPath(s, key) : s;
        if (v === undefined) throw new CliError(`Unknown setting "${key}"`, EXIT.notFound);
        ctx.out(v, () => (typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v)));
      }),
    );
  config
    .command('set <key> <value>')
    .description('set a dotted key (value parsed as JSON when possible)')
    .action(
      action((ctx, key: string, value: string) => {
        let parsed: unknown = value;
        try {
          parsed = JSON.parse(value);
        } catch {
          /* keep as string */
        }
        try {
          // D-075: a limit on what Synaptome may do by itself is loosened only by a person at a terminal (S17).
          assertMayChangeSetting(key, parsed, key.split('.').reduce((o: any, k) => o?.[k], ctx.sys.settings()), cliOrigin(ctx.json));
          setSetting(ctx.sys.db, key, parsed);
        } catch (e: any) {
          if (e instanceof AuthorityError) throw new CliError(e.message, EXIT.blocked, e.hint);
          throw new CliError(e.message, EXIT.usage);
        }
        ctx.out({ ok: true, key, value: parsed }, () => `${key} = ${JSON.stringify(parsed)}`);
      }),
    );
}

const fmt = (o: Record<string, number>) => {
  const s = Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' ');
  return s ? `(${s})` : '';
};
