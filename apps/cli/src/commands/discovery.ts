import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { applySuspensions } from '@synaptome/acquisition';
import { localTime, assertOwner, cliOrigin, getCandidate, listCandidates } from '@synaptome/core';
import { buildConnectorRegistry, connectorDocsReport, knownSourceTargets, loopBTools, parseConnectorDoc } from '@synaptome/connectors';
import { ConnectorRegistry, type PeriodicJob, SOURCE_CANDIDATE_STATUS, WatchBusyError, getSourceCandidate, listSourceCandidates, promoteCandidate, rejectCandidate, retireSource, runLoopB, type WatchStatus, identityGroup, lifecycleLabels, runWatch, setWatchPaused, watchStatus, type ScanReport, type SchedulerRun, checkAllSources, loosensBudget, sourceBudget, listSources, runDueJobs, runScheduler, scan, scanHistory, scheduleStatus, setSourceBudget, setSourceEnabled, sourceChecks, sourceGate, syncSources } from '@synaptome/discovery';
import { CANDIDATE_STATES, KINDS, type Sys, listNotifications, markNotificationsRead } from '@synaptome/core';
import { registeredTasks, schedulePlan } from '@synaptome/service';
import { CliError, DAY_SECONDS, EXIT, action, kv, oneOf, print, table, whole } from '../ctx';
import { readJsonFile } from '../json-file';
import { windowsPowerShell } from '@synaptome/core/powershell';

export function watchPeriodicJobs(sys: Sys, reg: ConnectorRegistry): PeriodicJob[] {
  return [
    { id: 'loop-b', cadence: (sys.settings().discovery.schedule as any).sources ?? 'daily', run: async (signal) => {
      const r = await runLoopB(sys, loopBTools(sys, { github: reg.get('github') as any }), { budget: 20, known: knownSourceTargets(sys), signal });
      return `${r.classified} classified, ${r.promoted.length} admitted, ${r.awaiting.length} waiting for a decision, ${r.postponed} to try again later${r.stopped ? `; stopped: ${r.stopped}` : ''}`;
    } },
    { id: 'policy-suspensions', cadence: 'hourly', run: async () => {
      const s = applySuspensions(sys);
      return s.length ? `suspended ${s.map((x) => `${x.capabilityId} (${x.reason})`).join(', ')}` : 'nothing to suspend';
    } },
  ];
}

export function knownSource(sys: Sys, id: string, reg = buildConnectorRegistry(sys)) {
  syncSources(sys, reg);
  if (!sys.db.get('SELECT 1 FROM sources WHERE id=?', id)) throw new CliError(`Unknown source "${id}"`, EXIT.notFound, 'list them with: synaptome sources');
  return reg;
}

export function registerDiscovery(program: Command) {
  const source = program.command('source').description('manage one discovery source: health history, budget, enable or disable');
  source
    .command('show <id>')
    .description('whether the source may be scanned now, its budget, and its recent checks')
    .action(
      action((ctx, id: string) => {
        const reg = knownSource(ctx.sys, id);
        const gate = sourceGate(ctx.sys, reg.get(id));
        const checks = sourceChecks(ctx.sys, id, 10);
        ctx.out({ id, gate, checks }, () =>
          [
            kv([
              ['source', id],
              ['may scan now', gate.ok ? 'yes' : `no: ${gate.reason}`],
              ['consecutive failures', gate.failures],
              ['backing off until', localTime(gate.backoffUntil) || '-'],
              ['terms', gate.terms ? `${gate.terms.allowed ? 'allowed' : 'disallowed'}: ${gate.terms.basis}` : 'not declared'],
              ['budget', Object.keys(gate.budget).length ? Object.entries(gate.budget).map(([k, v]) => `${k} ${v}`).join(', ') : 'none'],
              ['used today', `${gate.today.scans} scan(s), ${gate.today.requests} request(s)`],
            ]),
            '',
            'recent checks:',
            table(checks.map((c) => ({ ...c, at: localTime(c.at), ok: c.ok ? 'ok' : 'FAIL' })), [{ key: 'at', max: 24 }, { key: 'ok' }, { key: 'latencyMs', title: 'ms' }, { key: 'requests', title: 'req' }, { key: 'detail', max: 70 }]),
          ].join('\n'),
        );
      }),
    );
  for (const [verb, enabled] of [['enable', true], ['disable', false]] as const) {
    source
      .command(`${verb} <id>`)
      .description(`${verb} a source for every interface`)
      .action(
        action((ctx, id: string) => {
          knownSource(ctx.sys, id);
          if (enabled) assertOwner(cliOrigin(ctx.json), "Re-enabling a source");
          setSourceEnabled(ctx.sys, id, enabled);
          ctx.out({ ok: true, id, enabled }, () => `${id} ${enabled ? 'enabled' : 'disabled'}`);
        }),
      );
  }
  source
    .command('check-doc <file>')
    .description('validate a connector document (JSON) before placing it in <home>/connectors; makes no request')
    .action(
      action((ctx, file: string) => {
        const r = parseConnectorDoc(readJsonFile(file, 'object'));
        if (!r.ok) throw new CliError(`${file}: not a valid connector document`, EXIT.usage, r.errors.join('\n'), { errors: r.errors });
        const d = r.doc;
        const access = d.access.allowed && d.access.auth === 'none' ? 'open' : d.access.auth !== 'none' ? 'AUTH_REQUIRED' : 'BLOCKED';
        ctx.out({ ok: true, id: d.id, version: d.version, access, strategy: d.strategy?.type ?? null }, () =>
          kv([
            ['document', `${d.id}@${d.version} (valid)`],
            ['host', d.host],
            ['access', `${access}: ${d.access.basis}`],
            ['strategy', d.strategy?.type ?? '(none: makes no request)'],
            ['role', d.role],
            ['rate', `${d.rate.minIntervalMs} ms between requests, at most ${d.rate.maxRequests} per scan`],
            ['to use it', `copy it to ${path.join(ctx.sys.paths.home, 'connectors')}; robots.txt is checked live before every request`],
          ]),
        );
      }),
    );
  source
    .command('trail <id>')
    .description('how a source found by source discovery got here: who referenced it, what it was classified as, the dry run, the decision, what it found')
    .action(
      action((ctx, id: string) => {
        const c = getSourceCandidate(ctx.sys, id);
        if (!c) throw new CliError(`No source candidate or found source "${id}"`, EXIT.notFound, 'list them with: synaptome sources candidates');
        const found = c.sourceId ? ctx.sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM candidates WHERE source_id=?', c.sourceId)!.n : 0;
        ctx.out({ ...c, candidatesFound: found }, () =>
          [
            kv([['candidate', `${c.id}  ${c.target}`], ['status', c.status], ['shape', c.shape ?? 'not classified yet'], ['source', c.sourceId ? `${c.sourceId} (configuration v${c.configVersion})` : '-'], ['decided by', c.decidedBy ? `${c.decidedBy}: ${c.reason}` : c.reason ?? '-'], ['found so far', found]]),
            '', 'referenced by:', ...c.refs.map((r) => `  ${r.fromSource}  ${r.kind}  x${r.count}${r.example ? `  e.g. ${r.example}` : ''}`),
            '', 'classification:', ...c.evidence.map((e) => `  ${e}`),
            ...(c.dryRun ? ['', `dry run: ${c.dryRun.entries} entries, ${c.dryRun.novel} not known yet, ${c.dryRun.requests} request(s)`, ...c.dryRun.notes.map((n) => `  ${n}`)] : []),
          ].join('\n'),
        );
      }),
    );
  for (const [verb, fn] of [['promote', 'promote'], ['reject', 'reject'], ['retire', 'retire']] as const) {
    source
      .command(`${verb} <id>`)
      .description(verb === 'promote' ? 'admit a source found by source discovery (it is registered unofficial, at its current configuration)' : verb === 'reject' ? 'refuse a source found by source discovery' : 'stop using a source found by source discovery; its candidates stay')
      .option('--reason <text>', 'why (recorded)')
      .action(
        action((ctx, id: string, opts: { reason?: string }) => {
          const reason = opts.reason ?? (verb === 'promote' ? 'promoted by a person' : '');
          if (!reason) throw new CliError(`--reason is required to ${verb}`, EXIT.usage);
          if (fn === 'promote') promoteCandidate(ctx.sys, id, cliOrigin(ctx.json), reason);
          else if (fn === 'reject') rejectCandidate(ctx.sys, id, cliOrigin(ctx.json), reason);
          else retireSource(ctx.sys, id, cliOrigin(ctx.json), reason);
          ctx.out({ ok: true, id, action: verb }, () => `${id}: ${verb === 'promote' ? 'promoted' : verb === 'reject' ? 'rejected' : 'retired'}`);
        }),
      );
  }
  source
    .command('docs')
    .description('connector documents in <home>/connectors: which are loaded and which were rejected, with the reason')
    .action(
      action((ctx) => {
        const dir = path.join(ctx.sys.paths.home, 'connectors');
        const r = connectorDocsReport(ctx.sys);
        ctx.out({ dir, ...r }, () => [`folder: ${dir}`, `loaded: ${r.loaded.length ? r.loaded.join(', ') : 'none'}`, ...(r.problems.length ? ['rejected:', ...r.problems.map((p) => `  ${p}`)] : [])].join('\n'));
      }),
    );
  source
    .command('budget <id>')
    .description('limit how much a source is used; omit every option to remove the budget')
    .option('--scans-per-day <n>', 'scans per UTC day')
    .option('--requests-per-day <n>', 'HTTP requests per UTC day (as reported by the connector)')
    .option('--max-per-scan <n>', 'items requested per scan')
    .action(
      action((ctx, id: string, opts: { scansPerDay?: string; requestsPerDay?: string; maxPerScan?: string }) => {
        knownSource(ctx.sys, id);
        const next = { scansPerDay: whole(opts.scansPerDay, '--scans-per-day', { min: 0 }), requestsPerDay: whole(opts.requestsPerDay, '--requests-per-day', { min: 0 }), maxPerScan: whole(opts.maxPerScan, '--max-per-scan', { min: 0 }) };
        if (loosensBudget(sourceBudget(ctx.sys, id), next)) assertOwner(cliOrigin(ctx.json), 'Loosening the budget of a source');
        const b = setSourceBudget(ctx.sys, id, next);
        ctx.out({ ok: true, id, budget: b }, () => (Object.keys(b).length ? `${id} budget: ${Object.entries(b).map(([k, v]) => `${k} ${v}`).join(', ')}` : `${id}: budget removed`));
      }),
    );

  const scheduler = program.command('scheduler').description('scheduled discovery and update checks, run in the foreground where you can see and stop them');
  scheduler
    .command('status')
    .description('every job, when it last ran, when it is next due, and anything holding it back')
    .action(
      action((ctx) => {
        const jobs = scheduleStatus(ctx.sys, buildConnectorRegistry(ctx.sys));
        ctx.out(jobs, () =>
          table(
            jobs.map((j) => ({ ...j, last: localTime(j.lastRun).slice(0, 16) || 'never', next: localTime(j.nextDue).slice(0, 16) || 'off', due: j.due ? 'yes' : '', waiting: j.waiting ?? '' })),
            [{ key: 'id', max: 34 }, { key: 'cadence' }, { key: 'last' }, { key: 'next' }, { key: 'due' }, { key: 'waiting', max: 60 }],
          ),
        );
      }),
    );
  scheduler
    .command('run')
    .description('run due jobs now, then keep checking until stopped (Ctrl+C); --once runs a single pass')
    .option('--once', 'run one pass and exit')
    .option('--interval <minutes>', 'minutes between passes', '5')
    .option('-n, --limit <n>', 'items per scan and update checks per pass')
    .action(
      action(async (ctx, opts: { once?: boolean; interval: string; limit?: string }) => {
        const reg = buildConnectorRegistry(ctx.sys);
        const limit = whole(opts.limit, '--limit');
        const report = (r: SchedulerRun) => {
          if (ctx.json) return;
          print(r.ran.length ? r.ran.map((x) => `${localTime(r.at)}  ${x.job}: ${x.status}  ${x.detail}`).join('\n') : `${localTime(r.at)}  nothing due`);
        };
        if (opts.once) {
          const r = await runDueJobs(ctx.sys, reg, { limit });
          const ok = r.ran.every((x) => x.status !== 'failed');
          if (!ok) process.exitCode = EXIT.error;
          if (ctx.json) ctx.out({ ok, ...r }, () => '');
          else report(r);
          return;
        }
        const minutes = whole(opts.interval, '--interval', { max: DAY_SECONDS / 60 });
        const stop = new AbortController();
        process.once('SIGINT', () => stop.abort());
        process.stderr.write(`scheduler running in the foreground, checking every ${minutes} minute(s); press Ctrl+C to stop\n`);
        await runScheduler(ctx.sys, reg, { intervalMs: minutes * 60_000, signal: stop.signal, onRun: report, limit });
        process.stderr.write('scheduler stopped\n');
      }),
    );

  program
    .command('notifications')
    .description('things that need a look: failing sources, updates, licence or publisher changes')
    .option('--all', 'include read notifications')
    .option('--read <id>', 'mark one as read')
    .option('--read-all', 'mark all as read')
    .action(
      action((ctx, opts: { all?: boolean; read?: string; readAll?: boolean }) => {
        if (opts.read || opts.readAll) {
          const n = markNotificationsRead(ctx.sys, opts.readAll ? undefined : whole(opts.read, '--read'));
          return ctx.out({ ok: true, marked: n }, () => `${n} marked as read`);
        }
        const rows = listNotifications(ctx.sys, { unreadOnly: !opts.all });
        ctx.out(rows, () => (rows.length ? table(rows.map((r) => ({ ...r, when: localTime(r.ts).slice(0, 16), read: r.readAt ? 'yes' : '' })), [{ key: 'id' }, { key: 'when' }, { key: 'level' }, { key: 'subject', max: 24 }, { key: 'title', max: 60 }, { key: 'read' }]) : 'nothing needs a look'));
      }),
    );

  program
    .command('sources')
    .description('discovery sources: access, connectivity and what has actually been scanned (a passing probe is not a scan)')
    .option('--check', 'probe each source now')
    .action(
      action(async (ctx, opts: { check?: boolean }) => {
        const reg = buildConnectorRegistry(ctx.sys);
        syncSources(ctx.sys, reg);
        if (opts.check) await checkAllSources(ctx.sys, reg);
        const rows = listSources(ctx.sys, reg);
        const scanText = (r: (typeof rows)[number]) => (r.scanState === 'never-scanned' ? 'NEVER SCANNED' : r.scanState === 'failed-only' ? `failed (${r.scans} attempt${r.scans === 1 ? '' : 's'})` : r.scanState === 'partial-only' ? `partial only, ${localTime(r.lastPartialAt).slice(0, 16)}` : `complete, ${localTime(r.lastCompleteAt).slice(0, 16)}`) + (r.supportsFullSync ? (r.lastFullSyncAt ? `; full sync ${localTime(r.lastFullSyncAt).slice(0, 16)}` : '; never fully synced') : '');
        ctx.out(rows, () =>
          [
            table(rows.map((r) => ({ ...r, enabled: r.enabled ? 'yes' : 'no', probe: r.access === 'blocked' ? 'not contacted' : r.health, scanned: scanText(r), detail: r.access === 'blocked' ? (r.accessBasis ?? r.healthDetail ?? 'terms disallow automated access') : r.lastError ?? r.healthDetail ?? '' })), [{ key: 'id' }, { key: 'enabled' }, { key: 'access' }, { key: 'probe', title: 'connectivity' }, { key: 'scanned', title: 'scans', max: 56 }, { key: 'candidates', title: 'items' }, { key: 'detail', max: 60 }]),
            ...(reg.problems.length ? ['', 'not loaded:', ...reg.problems.map((p) => `  ${p}`)] : []),
            '',
            'connectivity is a probe of the source; "scans" is what was actually fetched. Scan every enabled source: synaptome scan',
          ].join('\n'),
        );
      }),
    );

  program
    .command('scan')
    .description('discover capabilities (broad, incremental, or need-driven)')
    .option('-s, --source <id...>', 'limit to these sources (default: every enabled source whose terms allow access, except the local inventory)')
    .option('-m, --mode <mode>', 'broad | incremental | need | full (full: walk a whole source start to end; sources that support it)', 'broad')
    .option('-q, --query <text>', 'search text (implies --mode need unless a mode is given)')
    .option('--repo <owner/name>', 'inspect one GitHub repository directly')
    .option('-n, --limit <n>', 'maximum candidates per source')
    .action(
      action(async (ctx, opts: { source?: string[]; mode: string; query?: string; repo?: string; limit?: string }, cmd: Command) => {
        const modeGiven = cmd.getOptionValueSource('mode') === 'cli';
        const mode = (!modeGiven && (opts.repo || opts.query) ? 'need' : opts.mode) as 'broad' | 'incremental' | 'need' | 'full';
        if (!['broad', 'incremental', 'need', 'full'].includes(mode)) throw new CliError(`Invalid --mode "${opts.mode}"`, EXIT.usage, 'use broad, incremental, need or full');
        if (mode === 'full' && (opts.query || opts.repo)) throw new CliError('--mode full walks whole sources; it takes no --query or --repo', EXIT.usage);
        if (opts.repo && mode !== 'need') throw new CliError(`--repo reads one repository; it takes no --mode ${mode}`, EXIT.usage);
        if (mode === 'need' && !opts.query && !opts.repo) throw new CliError('--mode need requires --query or --repo', EXIT.usage);
        if (opts.repo && !/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) throw new CliError(`Invalid --repo "${opts.repo}"`, EXIT.usage, 'expected owner/name');
        const reg = buildConnectorRegistry(ctx.sys);
        syncSources(ctx.sys, reg);
        const ids = opts.repo ? ['github'] : opts.source ?? listSources(ctx.sys, reg).filter((s) => s.enabled && s.access === 'allowed' && s.id !== 'local-claude' && (mode !== 'full' || s.supportsFullSync)).map((s) => s.id);
        const limit = whole(opts.limit, '--limit');
        const sources = ids.map((id) => {
          try {
            return { id, c: reg.get(id) };
          } catch (e: any) {
            throw new CliError(e.message, EXIT.notFound);
          }
        });
        const reports: ScanReport[] = [];
        for (const { id, c } of sources) {
          if (!ctx.json) process.stderr.write(`scanning ${id} (${mode})...\n`);
          reports.push(await scan(ctx.sys, c, { mode, query: opts.repo ? `repo:${opts.repo}` : opts.query, limit, origin: 'cli' }));
        }
        ctx.out({ ok: reports.every((r) => r.status !== 'failed'), reports }, () =>
          reports
            .map((r) => [`${r.sourceId}: ${r.status}  found=${r.found} new=${r.added} updated=${r.updated} unchanged=${r.unchanged} queued-for-evaluation=${r.queued}${r.error ? `\n  error: ${r.error}` : ''}`, ...r.notes.map((n) => `  - ${n}`)].join('\n'))
            .join('\n'),
        );
        if (reports.some((r) => r.status === 'failed')) process.exitCode = reports.every((r) => r.status === 'failed') ? EXIT.unavailable : EXIT.error;
      }),
    );

  program
    .command('candidates')
    .description('discovered candidates (ranked)')
    .option('--state <state>', 'discovered | queued | quarantined | audited | registered | rejected | blocked')
    .option('-s, --source <id>', 'filter by source')
    .option('-k, --kind <kind>', 'filter by kind')
    .option('-q, --query <text>', 'filter by text')
    .option('--queue', 'show the evaluation queue only')
    .option('--local', 'include the local host inventory (hidden by default)')
    .option('-n, --limit <n>', 'rows', '30')
    .action(
      action((ctx, opts: { state?: string; source?: string; kind?: string; query?: string; queue?: boolean; local?: boolean; limit: string }) => {
        oneOf(opts.state, '--state', CANDIDATE_STATES);
        oneOf(opts.kind, '--kind', KINDS);
        const { total, items } = listCandidates(ctx.sys, { state: opts.queue ? 'queued' : opts.state, source: opts.source, exceptSource: opts.local || opts.source ? undefined : 'local-claude', kind: opts.kind, q: opts.query, limit: whole(opts.limit, '--limit') });
        ctx.out({ total, items }, () => `${total} candidate(s)\n` + table(items.map((c) => ({ id: c.id, rank: c.rank.toFixed(0), kind: c.kind, name: c.name, source: c.sourceId, state: c.state, licence: c.licenseSpdx ?? '?', action: c.recommendedAction ?? '', upd: c.updateAvailable ? 'yes' : '' })), [{ key: 'id' }, { key: 'rank' }, { key: 'kind' }, { key: 'name', max: 34 }, { key: 'source' }, { key: 'state' }, { key: 'licence' }, { key: 'action' }, { key: 'upd' }]));
      }),
    );

  program
    .command('candidate <id>')
    .description('full normalized record of one candidate')
    .action(
      action((ctx, id: string) => {
        const c = getCandidate(ctx.sys, id);
        if (!c) throw new CliError(`No candidate "${id}"`, EXIT.notFound, 'list ids with: synaptome candidates');
        const audit = ctx.sys.db.get<any>('SELECT * FROM audits WHERE subject_id=? ORDER BY id DESC LIMIT 1', id);
        const group = identityGroup(ctx.sys, id);
        const labels = lifecycleLabels(c);
        ctx.out({ ...c, identityGroup: group, labels, audit: audit ? { ...audit, findings: JSON.parse(audit.findings), license: JSON.parse(audit.license ?? 'null') } : null }, () =>
          [
            kv([['id', c.id], ['name', c.name], ['kind', c.kind], ['state', c.state], ['source', `${c.sourceId}  (${c.externalId})`], ['url', c.url], ['pinned ref', c.ref], ['publisher', c.publisherKey ? `${c.publisherKey} (${c.publisherVerified ? 'verified' : 'not verified'}: ${c.publisherBasis})` : c.publisher], ['labels', labels.length ? labels.map((l) => `${l.label} (${l.basis})`).join('; ') : 'none'], ...(c.classification ? [['package', c.classification] as [string, string]] : []), ['licence', `${c.licenseSpdx ?? 'unknown'} — ${c.licenseEvidence ?? 'no evidence yet'}`], ['rank', `${c.rank} (triage order, not quality)`], ['next action', c.recommendedAction], ['duplicate of', c.duplicateOf ?? '-'], ['update', c.updateAvailable ? 'upstream changed since audit' : 'none detected'], ['description', c.description]]),
            '', 'rank reasons:', ...c.rankReasons.map((r) => `  ${r}`),
            ...(group && group.references.length + (group.canonical.id !== c.id ? 1 : 0) > 0 ? ['', 'same capability, also listed by:', ...[group.canonical, ...group.references].filter((g) => g.id !== c.id).map((g) => `  ${g.sourceId}  ${g.id}  first seen ${localTime(g.firstSeenAt).slice(0, 10)}${g.id === group.canonical.id ? '  (canonical: seen first)' : ''}`)] : []),
            ...(c.overlap.length ? ['', 'possible overlap:', ...c.overlap.map((o) => `  ${o.id}  ${o.name}  (${o.similarity}) ${o.basis}`)] : []),
            ...(c.files.length ? ['', `files (${c.files.length}):`, ...c.files.slice(0, 25).map((f) => `  ${f.path}  ${f.size}b`)] : []),
          ].join('\n'),
        );
      }),
    );

  const sourcesCmd = program.commands.find((x) => x.name() === 'sources')!;
  sourcesCmd
    .command('discover')
    .description('find new sources from the references recorded by scans (Loop B): classify, dry-run, then admit by the standing source policy or wait for a person')
    .option('--budget <n>', 'candidates to classify in this pass', '20')
    .action(
      action(async (ctx, opts: { budget: string }) => {
        const reg = buildConnectorRegistry(ctx.sys);
        const github = reg.get('github') as any;
        const r = await runLoopB(ctx.sys, loopBTools(ctx.sys, { github }), { budget: whole(opts.budget, '--budget'), known: knownSourceTargets(ctx.sys) });
        ctx.out(r, () =>
          [
            `${r.proposed} new candidate(s) from references; ${r.classified} classified (${r.unrelated} not a source), ${r.dryRuns} dry run(s)`,
            ...(r.postponed ? [`${r.postponed} could not be read now and will be tried again later`] : []),
            ...(r.stopped ? [`stopped early: ${r.stopped}`] : []),
            ...(r.promoted.length ? [`admitted by the standing source policy: ${r.promoted.join(', ')}`] : []),
            ...(r.awaiting.length ? [`waiting for a decision: ${r.awaiting.join(', ')}`, 'review: synaptome sources candidates --status awaiting-decision; then synaptome source promote|reject <id>'] : []),
          ].join('\n'),
        );
      }),
    );
  sourcesCmd
    .command('candidates')
    .description('sources found by source discovery and their state')
    .option('--status <s>', SOURCE_CANDIDATE_STATUS.join(', '))
    .option('-n, --limit <n>', 'rows', '30')
    .action(
      action((ctx, opts: { status?: string; limit: string }) => {
        oneOf(opts.status, '--status', SOURCE_CANDIDATE_STATUS);
        const rows = listSourceCandidates(ctx.sys, { status: opts.status, limit: whole(opts.limit, '--limit') });
        ctx.out(rows, () => (rows.length ? table(rows.map((c) => ({ id: c.id, target: c.target, status: c.status, shape: c.shape ?? '', refs: c.refs.map((r) => r.fromSource).join(','), dry: c.dryRun ? `${c.dryRun.entries}/${c.dryRun.novel} new` : '', why: c.reason ?? c.evidence[0] ?? '' })), [{ key: 'id' }, { key: 'target', max: 40 }, { key: 'status' }, { key: 'shape' }, { key: 'refs', title: 'referenced by', max: 30 }, { key: 'dry', title: 'dry run' }, { key: 'why', max: 60 }]) : 'no source candidates yet (scan, then: synaptome sources discover)'));
      }),
    );

  const discover = program.command('discover').description('continuous discovery in the foreground');
  const statusText = (st: WatchStatus) => {
    const head =
      st.state === 'running'
        ? `discover watch: RUNNING since ${localTime(st.since)} (process ${st.pid} on ${st.host}, heartbeat ${st.heartbeatAgeSeconds} s ago)${st.paused ? ', PAUSED' : ''}${st.currentJob ? `; now: ${st.currentJob}` : ''}`
        : st.state === 'not-responding'
          ? `discover watch: NOT RESPONDING since ${localTime(st.since)} (${st.stopReason ?? `process ${st.pid} stopped beating`}; starting a new watcher takes over and resumes)`
          : st.state === 'stopped'
            ? `discover watch: STOPPED since ${localTime(st.since)} (${st.stopReason ?? 'no reason recorded'})`
            : 'discover watch: never run in this home. Start it with: synaptome discover watch';
    const rows = st.jobs.map((j) => ({ source: j.sourceId, mode: j.mode, due: j.due ? 'now' : j.nextDue ? localTime(j.nextDue).slice(0, 16) : 'off', why: j.reason }));
    return [head, ...(st.pausedSources.length ? [`paused sources: ${st.pausedSources.join(', ')}`] : []), st.lastPassAt ? `last pass: ${localTime(st.lastPassAt)}` : '', '', table(rows, [{ key: 'source' }, { key: 'mode' }, { key: 'due', title: 'next' }, { key: 'why', max: 60 }])].filter((l, i) => l !== '' || i > 2).join('\n');
  };
  const watch = discover
    .command('watch')
    .description('keep every enabled source in sync while this terminal is open: incremental scans at each source\'s cadence, resumable full syncs, update checks; Ctrl+C stops after the current page. Nothing is registered with the operating system')
    .option('--once', 'run one pass and exit')
    .option('--tick <seconds>', 'seconds between passes (default: setting discovery.watchTickSeconds)')
    .option('-n, --limit <n>', 'items per incremental scan')
    .action(
      action(async (ctx, opts: { once?: boolean; tick?: string; limit?: string }) => {
        const reg = buildConnectorRegistry(ctx.sys);
        const stop = new AbortController();
        const onSignal = () => {
          if (!stop.signal.aborted) process.stderr.write('stopping after the current page (press Ctrl+C again to force)…\n');
          else process.exit(130);
          stop.abort();
        };
        process.on('SIGINT', onSignal);
        process.on('SIGTERM', onSignal);
        const tick = whole(opts.tick, '--tick', { min: 5, max: DAY_SECONDS });
        const limit = whole(opts.limit, '--limit');
        const say = (line: string) => !ctx.json && print(`${localTime(new Date().toISOString()).slice(11)}  ${line}`);
        try {
          await runWatch(ctx.sys, reg, {
            signal: stop.signal,
            once: opts.once,
            tickMs: tick ? tick * 1000 : undefined,
            limit,
            periodic: watchPeriodicJobs(ctx.sys, reg),
            onEvent: (e) => {
              if (opts.once && (e.type === 'problem' || (e.type === 'job' && e.report.status === 'failed') || (e.type === 'periodic' && !e.ok))) process.exitCode = EXIT.error;
              if (e.type === 'started') say(`watching ${reg.list().length} sources in the foreground (process ${process.pid}); Ctrl+C to stop`);
              if (e.type === 'paused') say('paused (synaptome discover watch resume)');
              if (e.type === 'job') say(`${e.sourceId} ${e.mode}: ${e.report.status}, ${e.report.added} new, ${e.report.updated} updated${e.report.error ? ` (${e.report.error})` : ''}`);
              if (e.type === 'pass' && !ctx.json) {
                if (!e.ran) say(`nothing due (${e.due} due but waiting on budgets or backoff)`.replace('(0 due but waiting on budgets or backoff)', ''));
                print(`${statusText(watchStatus(ctx.sys, reg))}\n`);
              }
              if (e.type === 'periodic') say(`${e.id}: ${e.detail}`);
              if (e.type === 'problem') say(`problem in ${e.what}: ${e.detail}`);
              if (e.type === 'stopped') say(`stopped: ${e.reason}`);
            },
          });
        } catch (e) {
          if (e instanceof WatchBusyError) throw new CliError(e.message, EXIT.blocked, 'see it with: synaptome discover watch status');
          throw e;
        } finally {
          process.off('SIGINT', onSignal);
          process.off('SIGTERM', onSignal);
        }
        if (ctx.json) ctx.out(watchStatus(ctx.sys, reg), () => '');
      }),
    );
  watch
    .command('status')
    .description('whether a watcher is running (or since when it is stopped, and why) and what each source has due')
    .action(
      action((ctx) => {
        const st = watchStatus(ctx.sys, buildConnectorRegistry(ctx.sys));
        ctx.out(st, () => statusText(st));
      }),
    );
  for (const [verb, paused] of [['pause', true], ['resume', false]] as const) {
    watch
      .command(`${verb} [source]`)
      .description(`${verb} the running watcher, or only one source (takes effect at its next pass)`)
      .action(
        action((ctx, sourceId?: string) => {
          if (sourceId) knownSource(ctx.sys, sourceId);
          setWatchPaused(ctx.sys, paused, sourceId);
          ctx.out({ ok: true, paused, source: sourceId ?? null }, () => `${sourceId ?? 'discover watch'} ${paused ? 'paused' : 'resumed'}`);
        }),
      );
  }

  program
    .command('publishers')
    .description('publishers behind discovered candidates: who, whether a source verified them, and how many candidates each has')
    .option('-n, --limit <n>', 'rows', '25')
    .option('--verified', 'only publishers a source verified')
    .action(
      action((ctx, opts: { limit: string; verified?: boolean }) => {
        const rows = ctx.sys.db.all<any>(`SELECT p.key, p.display, p.kind, p.verified, p.basis, p.first_seen_at, COUNT(c.id) AS candidates FROM publishers p LEFT JOIN candidates c ON c.publisher_key = p.key ${opts.verified ? 'WHERE p.verified = 1' : ''} GROUP BY p.key ORDER BY candidates DESC, p.key LIMIT ?`, whole(opts.limit, '--limit'));
        ctx.out(rows, () => (rows.length ? table(rows.map((r) => ({ ...r, verified: r.verified ? 'yes' : 'no', since: localTime(r.first_seen_at).slice(0, 10) })), [{ key: 'key', max: 40 }, { key: 'verified' }, { key: 'candidates' }, { key: 'since' }, { key: 'basis', max: 70 }]) : 'no publishers recorded yet (run a scan)'));
      }),
    );

  program
    .command('scans')
    .description('discovery history')
    .option('-n, --limit <n>', 'rows', '15')
    .action(
      action((ctx, opts: { limit: string }) => {
        const rows = scanHistory(ctx.sys, whole(opts.limit, '--limit'));
        ctx.out(rows, () => table(rows.map((r) => ({ ...r, started: localTime(r.started_at) })), [{ key: 'id' }, { key: 'started' }, { key: 'source_id', title: 'source' }, { key: 'mode' }, { key: 'query', max: 26 }, { key: 'status' }, { key: 'found' }, { key: 'added', title: 'new' }, { key: 'updated', title: 'upd' }, { key: 'error', max: 40 }]));
      }),
    );

  program
    .command('schedule')
    .description('show the scheduled-scan tasks Synaptome would register (nothing is created without --install --yes)')
    .option('--install', 'register the tasks with Windows Task Scheduler')
    .option('--remove', 'remove the tasks')
    .option('--yes', 'confirm --install / --remove')
    .action(
      action(async (ctx, opts: { install?: boolean; remove?: boolean; yes?: boolean }) => {
        if (opts.install && opts.remove) throw new CliError('Choose one of --install and --remove', EXIT.usage);
        const plan = schedulePlan(ctx.sys.home);
        if ((opts.install || opts.remove) && !opts.yes) throw new CliError('Changing scheduled tasks needs --yes', EXIT.blocked, 'review the plan with: synaptome schedule');
        if (opts.install || opts.remove) {
          if (process.platform !== 'win32') throw new CliError('Automatic registration is implemented for Windows Task Scheduler only', EXIT.unavailable, 'add the printed cron lines manually');
          const { spawnSync } = await import('node:child_process');
          const results = plan.map((t) => {
            const r = spawnSync(windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', opts.install ? t.windows.create : t.windows.remove], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
            return { task: t.name, ok: r.status === 0, output: (r.error?.message ?? (r.stderr || r.stdout)).trim() };
          });
          const ok = results.every((r) => r.ok);
          if (!ok) process.exitCode = EXIT.error;
          ctx.out({ ok, action: opts.install ? 'install' : 'remove', results }, () => results.map((r) => `${r.ok ? 'ok  ' : 'FAIL'} ${r.task}: ${r.output}`).join('\n'));
          return;
        }
        const registered = (await registeredTasks(ctx.sys.home)).includes(plan[0].name);
        ctx.out({ registered, plan }, () => [registered ? 'Registered. Remove it with `synaptome schedule --remove --yes`. This is what it was created from:' : 'Not registered. These visible tasks would be created by `synaptome schedule --install --yes`:', '', ...plan.flatMap((t) => [`${t.name}  (${t.schedule})`, `  ${process.platform === 'win32' ? t.windows.create : t.cron}`, ''])].join('\n'));
      }),
    );
}
