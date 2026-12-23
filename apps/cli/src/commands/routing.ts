import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { localTime, LEGACY, PRODUCT, type Sys, assertMayChangeSetting, cliOrigin, collectHostEvents, deriveSignals, emit, env, getCapability, getHostSession, matchHostSessions, learnedPriors, listHostSessions, openSystem, recordVerdict, resolveHome, setSetting, tempSystem } from '@synaptome/core';
import { scan } from '@synaptome/discovery';
import { serveStdio } from '@synaptome/mcp-server';
import { ActivationError, BENCH_TASKS, activate, compareCapabilities, evidenceStrategy, overlappingPairs, supersede, explain, formatBenchmark, getDecision, nearMatches, listActivations, listDecisions, listGaps, planOnlyExecutor, recordOutcome, renderHostContext, routeTask, runBenchmark, seedBenchmark } from '@synaptome/router';
import { CliError, EXIT, action, kv, print, printJson, table, tell, whole } from '../ctx';
import { depsFor } from './acquisition';
import { skillsForProject } from '../materialize';

import { OBSERVED_EVENTS, bridgeAdopt, bridgeInit, bridgeRefresh, bridgeRemove, bridgeStatus, bridgeUpdate } from './bridge';
export { bridgeAdopt, bridgeInit, bridgeRemove, bridgeStatus, bridgeUpdate, bridgedProjects, launcherPath } from './bridge';

export const loadedInRun = <A extends { capability_id: string; decision_id: number | null }>(decisions: { id: number; offered: string[] }[], activations: A[]): A[] =>
  activations.filter((a) => decisions.some((d) => d.id === a.decision_id && d.offered.includes(a.capability_id)));

export function registerRouting(program: Command) {
  program
    .command('sessions [sessionId]')
    .description('Agent sessions Synaptome observed through its hooks: prompts routed, capabilities offered and actually loaded')
    .action(
      action((ctx, sessionId?: string) => {
        const c = collectHostEvents(ctx.sys);
        if (sessionId) {
          const ids = matchHostSessions(ctx.sys, sessionId);
          if (ids.length > 1) throw new CliError(`More than one session starts with "${sessionId}"`, EXIT.usage, ids.join('\n'));
          const s = ids.length ? getHostSession(ctx.sys, ids[0]) : null;
          if (!s) throw new CliError(`No observed session "${sessionId}"`, EXIT.notFound, 'list them with: synaptome sessions');
          ctx.out(s, () =>
            [
              kv([['session', s.id], ['project', s.project ?? 'unknown'], ['state', `${s.state}${s.endReason ? ` (${s.endReason})` : ''}`], ['started', localTime(s.startedAt) || 'not observed'], ['last seen', localTime(s.lastSeenAt)], ['prompts', `${s.prompts} (${s.routed} routed)`], ['offered', `${s.offered} capabilities, ${s.tokensOffered} tokens`], ['loaded', String(s.loaded)]]),
              '',
              'events (newest first; all OBSERVED: reported by the host through a hook):',
              ...s.events.slice(0, 40).map((e) => `  ${localTime(e.ts).slice(11)}  ${e.event.padEnd(14)} ${e.tool ?? ''}${e.subject ? `  ${e.subject}` : ''}${e.decisionId ? `  decision #${e.decisionId}` : ''}`),
            ].join('\n'),
          );
          return;
        }
        const rows = listHostSessions(ctx.sys);
        ctx.out({ collected: c, sessions: rows }, () =>
          rows.length
            ? table(rows.map((s) => ({ session: s.id.slice(0, 8), state: s.state, project: s.project ? path.basename(s.project) : '', seen: localTime(s.lastSeenAt).slice(0, 16), prompts: s.prompts, offered: s.offered, loaded: s.loaded, tokens: s.tokensOffered })), [{ key: 'session' }, { key: 'state' }, { key: 'project', max: 24 }, { key: 'seen' }, { key: 'prompts' }, { key: 'offered' }, { key: 'loaded' }, { key: 'tokens' }])
            : 'no sessions observed yet (connect a project: synaptome bridge init <dir>, then use Claude Code there)',
        );
      }),
    );

  program
    .command('route <task>')
    .description('classify a task and select capabilities for it')
    .option('--explain', 'show reasons, exclusions and plan')
    .option('--discover', 'run need-driven discovery for any capability gaps found')
    .action(
      action(async (ctx, task: string, opts: { explain?: boolean; discover?: boolean }) => {
        const { gateFor } = await import('../semantic');
        let gate: Awaited<ReturnType<typeof gateFor>> = null;
        try {
          gate = await gateFor(ctx.sys, task);
        } catch (e) {
          if (!ctx.json) tell(`meaning check skipped: ${(e as Error).message}`);
        }
        const d = routeTask(ctx.sys, task, { origin: 'cli', filter: gate?.filter });
        const trace = await planOnlyExecutor.execute(d);
        let discovery: unknown[] = [];
        if (opts.discover && d.gaps.length) {
          const deps = depsFor(ctx.sys);
          for (const g of d.gaps.slice(0, 2)) for (const id of ['github', 'mcp-registry']) discovery.push(await scan(ctx.sys, deps.connectors.get(id), { mode: 'need', query: g.term, limit: 8, origin: 'router' }));
        }
        const near = d.selected.length ? [] : nearMatches(ctx.sys, task);
        ctx.out({ ...d, nearMatches: near, execution: trace, discovery }, () =>
          [
            opts.explain ? explain(d) : [`decision #${d.id}  ${d.analysis.complexity}  domains: ${d.analysis.domains.map((x) => x.id).join(', ') || 'none'}`, d.selected.length ? table(d.selected.map((s) => ({ role: s.role, capability: s.capabilityId, score: s.score, installed: s.installed ? 'yes' : '' })), [{ key: 'role' }, { key: 'capability', max: 50 }, { key: 'score' }, { key: 'installed' }]) : 'nothing selected', d.gaps.length ? `gaps: ${d.gaps.map((g) => `${g.domain}(${g.term})`).join(', ')}` : ''].filter(Boolean).join('\n'),
            ...(near.length ? ['', 'nothing qualified; closest approved capabilities:', ...near.map((n) => `  ${n.capabilityId}: shares ${n.covers.join(', ')}`)] : []),
            ...(discovery.length ? ['', 'need-driven discovery:', ...(discovery as any[]).map((r) => `  ${r.sourceId} "${r.query}": ${r.status}, ${r.added} new candidate(s)`)] : []),
          ].join('\n'),
        );
      }),
    );

  program
    .command('activate <capabilityId>')
    .description('serve one capability for the current task and record the activation')
    .option('--decision <id>', 'routing decision this activation belongs to')
    .option('--host <host>', 'host consuming it', 'claude-code')
    .action(
      action((ctx, id: string, opts: { decision?: string; host: string }) => {
        try {
          const a = activate(ctx.sys, { capabilityId: id, decisionId: whole(opts.decision, '--decision') ?? null, host: opts.host, reason: 'requested via CLI' });
          ctx.out(a, () => `[${a.notice}]\nactivation ${a.activationId}\n\n${a.content}`);
        } catch (e) {
          if (e instanceof ActivationError) throw new CliError(e.message, e.code === 'not-found' ? EXIT.notFound : EXIT.blocked);
          throw e;
        }
      }),
    );

  program
    .command('outcome <decisionId> <outcome>')
    .description('record how a routed task went: success | partial | failed')
    .option('-d, --detail <text>')
    .action(
      action((ctx, decisionId: string, outcome: string, opts: { detail?: string }) => {
        if (!['success', 'partial', 'failed'].includes(outcome)) throw new CliError('outcome must be success, partial or failed', EXIT.usage);
        const id = whole(decisionId, 'the decision id');
        if (!getDecision(ctx.sys, id)) throw new CliError(`No decision ${id}`, EXIT.notFound, 'list them with: synaptome decisions');
        const n = recordOutcome(ctx.sys, { decisionId: id, outcome: outcome as any, detail: opts.detail });
        ctx.out({ ok: true, activationsUpdated: n }, () => `recorded ${outcome} on ${n} activation(s)`);
      }),
    );

  program
    .command('decisions [id]')
    .description('routing history, or one decision with its activations and outcome')
    .action(
      action((ctx, id?: string) => {
        if (id) {
          const d = getDecision(ctx.sys, whole(id, 'the decision id'));
          if (!d) throw new CliError(`No decision ${id}`, EXIT.notFound);
          ctx.out(d, () => [`#${d.id} via ${d.origin} at ${localTime(d.createdAt)}`, `task: ${d.task}`, '', explain(d as any), '', 'activations:', table(d.activations.map((a: any) => ({ ...a, served_at: localTime(a.served_at) })), [{ key: 'id' }, { key: 'capability_id', title: 'capability', max: 44 }, { key: 'host' }, { key: 'served_at', title: 'served', max: 20 }, { key: 'outcome' }, { key: 'outcome_detail', title: 'detail', max: 50 }])].join('\n'));
          return;
        }
        const rows = listDecisions(ctx.sys);
        ctx.out(rows, () => table(rows.map((d) => ({ id: d.id, when: localTime(d.createdAt), origin: d.origin, size: d.analysis.complexity, selected: d.selected.length, gaps: d.gaps.length, task: d.task })), [{ key: 'id' }, { key: 'when' }, { key: 'origin' }, { key: 'size' }, { key: 'selected', title: 'sel' }, { key: 'gaps' }, { key: 'task', max: 70 }]));
      }),
    );

  program
    .command('bench <suite>')
    .description('measure routing on the labelled benchmark (suite: routing). Runs in a throw-away home; your data is not touched')
    .option('--failures', 'list every task the strategy got wrong')
    .option('--registry', 'also run the prompts that must select nothing against your own registry (read-only)')
    .action((suite: string, opts: { failures?: boolean; registry?: boolean }, cmd: Command) => {
      const g = cmd.optsWithGlobals();
      const json = !!g.json;
      let real: { prompts: number; capabilities: number; home: string; fired: { category: string; task: string; selected: string[] }[] } | null = null;
      if (opts.registry && suite === 'routing') {
        const ownHome = resolveHome(g.home);
        if (!fs.existsSync(path.join(ownHome, PRODUCT.dbFile))) throw new CliError(`no ${PRODUCT.name} registry at ${ownHome}`, EXIT.notFound, 'pass --home <dir> to measure an existing registry');
        const own = openSystem(ownHome);
        try {
          const strategy = evidenceStrategy(own);
          const prompts = BENCH_TASKS.filter((t) => !t.expect.length);
          const fired = prompts.map((t) => ({ t, d: strategy.route(t.task) })).filter((x) => x.d.selected.length).map((x) => ({ category: x.t.category, task: x.t.task, selected: x.d.selected.map((s) => s.capabilityId) }));
          real = { prompts: prompts.length, capabilities: own.db.get<{ n: number }>('SELECT COUNT(*) n FROM capabilities')!.n, home: own.home, fired };
        } finally {
          own.close();
        }
      }
      if (suite !== 'routing') throw new CliError(`unknown benchmark "${suite}"`, EXIT.usage, 'available: routing');
      const sys = tempSystem();
      try {
        seedBenchmark(sys);
        const strategy = evidenceStrategy(sys);
        const r = runBenchmark(sys, strategy, { render: (d) => renderHostContext(sys, d).text, perCapability: (d) => renderHostContext(sys, d).perCapability });
        if (json) return void printJson({ ...r, registry: real });
        const lines = [formatBenchmark(r)];
        if (real) {
          lines.push('', `your registry (${real.capabilities} capabilities at ${real.home}): ${real.fired.length}/${real.prompts} prompts that must select nothing selected something (${((real.fired.length / real.prompts) * 100).toFixed(1)}%)`, ...real.fired.map((f) => `  [${f.category}] ${f.task.slice(0, 64)} -> ${f.selected.join(', ')}`));
          if (real.capabilities < 50) lines.push(`  warning: only ${real.capabilities} capabilities; this number says little. Pass --home to measure a populated registry.`);
        }
        if (opts.failures) lines.push('', 'failures (* = held-out task):', ...r.failures.map((f) => `  ${f.id}${f.heldOut ? '*' : ' '} [${f.category}] ${f.task.slice(0, 70)}\n      wrong: ${f.wrong.join(', ') || '-'}   missing: ${f.missing.map((m) => m.join(' or ')).join('; ') || '-'}`));
        print(lines.join('\n'));
      } finally {
        sys.dispose();
      }
    });

  program
    .command('feedback <target> <verdict>')
    .description('your verdict on a capability (its id) or on what a routing decision loaded (decision:<id>): good | bad. Routing learns only from these, from check results and from what Claude Code was observed doing; never from a model\'s own report')
    .option('--from-test', 'the verdict is a check\'s result (exit status 0 = good), reported by the script that ran it')
    .option('-n, --note <text>', 'why')
    .action(
      action((ctx, target: string, verdict: string, opts: { fromTest?: boolean; note?: string }) => {
        if (verdict !== 'good' && verdict !== 'bad') throw new CliError('verdict must be good or bad', EXIT.usage);
        const m = /^(?:decision:|#)(\d+)$/.exec(target);
        let r: { capabilityIds: string[]; note: string };
        try {
          r = recordVerdict(ctx.sys, { ...(m ? { decisionId: Number(m[1]) } : { capabilityId: target }), verdict, evidence: opts.fromTest ? 'test-result' : 'user-verdict', detail: opts.note });
        } catch (e) {
          throw new CliError((e as Error).message, EXIT.notFound, 'a capability id (synaptome skills list) or decision:<id> (synaptome decisions)');
        }
        ctx.out({ ok: true, ...r }, () => `${verdict} (${opts.fromTest ? 'test result' : 'your verdict'}): ${r.note}`);
      }),
    );
  program
    .command('signals [capabilityId]')
    .description('what routing has learned and from what: offers and loads observed in Claude Code, your verdicts, check results')
    .action(
      action((ctx, capabilityId?: string) => {
        deriveSignals(ctx.sys);
        const priors = learnedPriors(ctx.sys);
        if (capabilityId) {
          const rows = ctx.sys.db.all<any>('SELECT ts, kind, evidence, session_id, decision_id, detail FROM signals WHERE capability_id = ? ORDER BY id DESC LIMIT 50', capabilityId);
          const p = priors.get(capabilityId);
          ctx.out({ capabilityId, learned: p ?? null, signals: rows }, () => [p ? p.reason : 'no verdicts or check results: ranking is not adjusted', '', rows.length ? table(rows.map((r) => ({ ...r, ts: localTime(r.ts).slice(0, 16) })), [{ key: 'ts' }, { key: 'kind' }, { key: 'evidence' }, { key: 'decision_id', title: 'decision' }, { key: 'detail', max: 50 }]) : 'no signals recorded'].join('\n'));
          return;
        }
        const counts = ctx.sys.db.all<any>('SELECT kind, evidence, COUNT(*) n FROM signals GROUP BY kind, evidence ORDER BY n DESC');
        const learned = [...priors].map(([id, p]) => ({ capability: id, adjust: p.adjust, good: p.good, bad: p.bad, offered: p.offered, loaded: p.loaded })).sort((a, b) => Math.abs(b.adjust) - Math.abs(a.adjust));
        const claims = ctx.sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM activations WHERE outcome IS NOT NULL')!.n;
        ctx.out({ counts, learned, modelReportedOutcomesIgnored: claims }, () =>
          [
            'signals:',
            counts.length ? table(counts, [{ key: 'kind' }, { key: 'evidence' }, { key: 'n' }]) : '  none yet',
            '',
            `ranking adjusted for ${learned.length} capabilit${learned.length === 1 ? 'y' : 'ies'}:`,
            learned.length ? table(learned.slice(0, 20), [{ key: 'capability', max: 44 }, { key: 'adjust' }, { key: 'good' }, { key: 'bad' }, { key: 'offered' }, { key: 'loaded' }]) : '  none (no verdicts or check results yet)',
            '',
            `${claims} outcome(s) reported by a model (record_outcome) are kept as claims and not learned from.`,
          ].join('\n'),
        );
      }),
    );

  program
    .command('compare [a] [b]')
    .description('capabilities that serve the same purpose, side by side (trust, security, upstream status, evaluations, observed loads, your verdicts, context size), and whether one should replace the other; with no arguments, the overlapping pairs and their suggestions')
    .option('-n, --limit <n>', 'pairs to list', '20')
    .action(
      action((ctx, a: string | undefined, b: string | undefined, opts: { limit: string }) => {
        deriveSignals(ctx.sys);
        if (a && b) {
          let c: ReturnType<typeof compareCapabilities>;
          try {
            c = compareCapabilities(ctx.sys, a, b);
          } catch (e) {
            throw new CliError((e as Error).message, EXIT.notFound, 'capability ids: synaptome skills list');
          }
          const col = (s: typeof c.a) => [s.id, `${s.publisher || '—'}`, s.status, `${s.trust} / tier ${s.tier}`, `quality ${s.quality ?? '—'}`, `${s.contextTokens ?? '—'} context tokens`, `upstream ${s.upstream?.status ?? 'not tracked'}`, `evaluations ${s.evaluations.passed}/${s.evaluations.runs} passed`, `offered ${s.signals.offered}, loaded ${s.signals.loaded}, verdicts ${s.signals.good} good / ${s.signals.bad} bad`];
          const ca = col(c.a);
          const cb = col(c.b);
          ctx.out(c, () => [`similarity ${c.similarity}${c.sameName ? ', same name' : ''}; selected together in ${c.coSelected} routing decision(s)`, '', ...ca.map((x, i) => `  ${x.padEnd(48)} ${cb[i]}`), '', c.note, ...(c.suggestion ? [`suggestion (not applied): ${c.suggestion.command}`] : [])].join('\n'));
          return;
        }
        if (a) throw new CliError('compare needs two capability ids, or none to list overlapping pairs', EXIT.usage);
        const pairs = overlappingPairs(ctx.sys, { limit: whole(opts.limit, '--limit') });
        const rows = pairs.map((p) => {
          const c = compareCapabilities(ctx.sys, p.a, p.b);
          return { a: p.a, b: p.b, similarity: p.similarity, sameName: p.sameName, suggestion: c.suggestion?.command ?? '', why: c.suggestion ? `${c.suggestion.by} could replace ${c.suggestion.supersede}: ${c.suggestion.reasons.join('; ')}` : c.note.split(':')[0] };
        });
        ctx.out(rows, () => (rows.length ? table(rows.map((r) => ({ ...r, sameName: r.sameName ? 'yes' : '' })), [{ key: 'a', max: 36 }, { key: 'b', max: 36 }, { key: 'similarity', title: 'sim' }, { key: 'sameName', title: 'same name' }, { key: 'why', max: 60 }]) + `\n\nsuggestions are never applied automatically; to apply one: synaptome supersede <old> --by <new>` : 'no overlapping capabilities found'));
      }),
    );
  program
    .command('supersede <oldId>')
    .description('take a capability out of routing because another one replaces it (deprecated, kept on record; reinstate with the lifecycle commands)')
    .requiredOption('--by <newId>', 'the capability that replaces it')
    .option('-r, --reason <text>', 'why (default: superseded by <newId>)')
    .action(
      action((ctx, oldId: string, opts: { by: string; reason?: string }) => {
        for (const id of [oldId, opts.by]) if (!getCapability(ctx.sys, id)) throw new CliError(`No capability "${id}"`, EXIT.notFound, 'find ids with: synaptome skills search <text>');
        let t: ReturnType<typeof supersede>;
        try {
          t = supersede(ctx.sys, oldId, opts.by, { reason: opts.reason });
        } catch (e) {
          throw new CliError((e as Error).message, EXIT.blocked);
        }
        ctx.out({ ok: true, transition: t }, () => (t ? `${oldId}: ${t.from} -> deprecated (${t.reason})` : `${oldId} is already deprecated`));
      }),
    );

  program.command('activations').description('which capability was served to which host for which decision').action(
    action((ctx) => {
      const rows = listActivations(ctx.sys);
      ctx.out(rows, () => table(rows.map((r) => ({ ...r, served_at: localTime(r.served_at) })), [{ key: 'id' }, { key: 'decision_id', title: 'decision' }, { key: 'capability_id', title: 'capability', max: 44 }, { key: 'host' }, { key: 'served_at', title: 'served', max: 20 }, { key: 'outcome' }]));
    }),
  );

  program.command('gaps').description('capability gaps detected by routing (input to discovery and the Skill Forge)').action(
    action((ctx) => {
      const rows = listGaps(ctx.sys);
      ctx.out(rows, () => table(rows, [{ key: 'id' }, { key: 'term', max: 30 }, { key: 'domain' }, { key: 'hits' }, { key: 'status' }, { key: 'sample_task', title: 'sample task', max: 60 }]));
    }),
  );

  program
    .command('mcp')
    .description('run the Synaptome MCP server on stdio (for AI hosts)')
    .option('--host <host>', 'host label recorded on activations (default: recognised from the connecting client)')
    .option('--no-skills', 'do not offer approved skills through the MCP skills extension')
    .option('--max-skills <n>', 'how many approved skills to offer a host', '20')
    .action(
      action(async (ctx, opts: { host?: string; skills: boolean; maxSkills: string }) =>
        serveStdio(ctx.sys, opts.host, {
          skills: opts.skills,
          maxSkills: whole(opts.maxSkills, '--max-skills'),
          preferSkills: () => skillsForProject(ctx.sys, process.cwd()),
          prepareGate: async (task) => (await (await import('../semantic')).gateFor(ctx.sys, task))?.filter ?? null,
        }),
      ),
    );

  const semantic = program.command('semantic').description('optional meaning check for routing: a small local model drops selections that match words but not the task');
  semantic
    .command('status')
    .description('show whether the add-on is installed, the model is intact and capabilities are indexed')
    .action(
      action(async (ctx) => {
        const { semanticStatus, enablePlan } = await import('../semantic-setup');
        const s = semanticStatus(ctx.sys);
        ctx.out({ ...s, toInstall: enablePlan(ctx.sys) }, () => kv([['meaning check', s.enabled ? `on (similarity >= ${s.minSimilarity})` : 'off'], ['runtime', s.runtime], ['model', `${s.model}: ${s.modelOk ? 'present, checksums match' : s.modelProblems.join('; ')}`], ['indexed', `${s.indexed} of ${s.routable} capabilities`]]));
      }),
    );
  semantic
    .command('enable')
    .description('install the model runtime and the model into the data folder (asks first), index capabilities, turn the check on')
    .option('--yes', 'confirm the downloads listed')
    .action(
      action(async (ctx, opts: { yes?: boolean }) => {
        const { enablePlan, enableSemantic } = await import('../semantic-setup');
        const { npmCliScript } = await import('./upgrade');
        const plan = enablePlan(ctx.sys);
        const downloads = [plan.runtime, plan.model].filter(Boolean) as string[];
        if (downloads.length && !opts.yes) {
          throw new CliError(`This downloads:\n${downloads.map((d) => `  - ${d}`).join('\n')}\nNothing is installed outside ${ctx.sys.home}; your Claude Code settings are not touched.`, EXIT.blocked, 'run again with --yes to confirm');
        }
        const r = await enableSemantic(ctx.sys, npmCliScript(), (line) => !ctx.json && tell(line));
        ctx.out(r, () => `meaning check on: ${r.indexed} of ${r.routable} capabilities indexed (${r.embedded} new); selections below similarity ${r.minSimilarity} are dropped`);
      }),
    );
  semantic
    .command('reindex')
    .description('compute vectors for capabilities added or changed since the last index')
    .action(
      action(async (ctx) => {
        const { loadEmbedder } = await import('../semantic');
        const { indexEmbeddings } = await import('../semantic-setup');
        const r = await indexEmbeddings(ctx.sys, await loadEmbedder(ctx.sys.home));
        ctx.out(r, () => `${r.embedded} capability vector(s) computed, ${r.unchanged} unchanged, ${r.total} routable`);
      }),
    );
  semantic
    .command('disable')
    .description('turn the meaning check off (the add-on files stay; remove them from the data folder to reclaim space)')
    .action(
      action((ctx) => {
        assertMayChangeSetting('routing.semanticGate.enabled', false, true, cliOrigin(ctx.json));
        setSetting(ctx.sys.db, 'routing.semanticGate.enabled', false);
        ctx.out({ ok: true, enabled: false }, () => 'meaning check off: routing uses word matching only');
      }),
    );

  const bridge = program.command('bridge').description('project-scoped Claude Code integration (never touches global configuration)');
  bridge
    .command('init <projectDir>')
    .description('write .mcp.json, a bridge skill and a prompt hook into one project directory')
    .option('--no-hook', 'do not install the UserPromptSubmit hook (routing then depends on the model calling the MCP tools)')
    .option('--no-observe', 'do not install the observer hooks (session start and end, skill and Synaptome tool loads, permission requests)')
    .option('--status-line', "show Synaptome's segment in Claude Code's status line (an existing status line keeps running; restored on remove)")
    .option('--materialize', "(beta) place capabilities as project skills (.claude/skills/syn-*): now, the project's likely ones from its files, and later those routed for a prompt (usable from the next session); only ones you approved or already installed, at most 12, removed on disconnect")
    .option('--inline', "(beta) include the core of the top capability in the prompt context when routing confidence is very high (0.85+, at most 1,500 tokens); only capabilities you approved or already installed")
    .action(
      action((ctx, projectDir: string, opts: { hook: boolean; observe: boolean; statusLine?: boolean; materialize?: boolean; inline?: boolean }) => {
        const { dir, mcpPath, skillPath, createdMcp, hook, preplaced } = bridgeInit(ctx.sys, projectDir, { hook: opts.hook, observe: opts.observe, statusLine: !!opts.statusLine, materialize: !!opts.materialize, inline: !!opts.inline });
        const settingsPath = hook?.path;
        const createdSettings = hook?.created;
        ctx.out({ ok: true, dir, mcpPath, skillPath, createdMcp, hook: opts.hook ? { settingsPath, createdSettings } : null, preplaced }, () => `bridge initialised in ${dir}\n${kv([['mcp config', `${mcpPath} (${createdMcp ? 'created' : 'added "synaptome" server'})`], ['bridge skill', skillPath], ['prompt hook', opts.hook ? `${settingsPath} (${createdSettings ? 'created' : 'added one UserPromptSubmit entry'})` : 'not installed (--no-hook)'], ...(preplaced ? [['task skills', preplaced.error ? `not placed: ${preplaced.error}` : preplaced.placed.length ? preplaced.placed.map((p) => p.skill).join(', ') : 'none yet (nothing in the project points to a capability you accepted)'] as [string, string]] : []), ['observer hooks', opts.observe ? `${path.join(dir, '.claude', 'settings.local.json')} (${OBSERVED_EVENTS.length} events: session, skill use, permissions, subagents; leave out with --no-observe)` : 'not installed (--no-observe)'], ['takes effect', 'in Claude Code sessions started in this folder after now'], ['undo', `synaptome bridge remove "${dir}"`]])}`);
      }),
    );
  bridge
    .command('verify <projectDir>')
    .description('prove unprompted routing: run one headless Claude Code prompt in the project and check that the hook served a capability')
    .option('-t, --task <text>', 'prompt to send (names no skill)', 'Write a 3P status update for the leadership team about the billing migration. Reply with the update only.')
    .action(
      action(async (ctx, projectDir: string, opts: { task: string }) => {
        const dir = path.resolve(projectDir);
        const state = bridgeStatus(dir, ctx.sys.home);
        if (!state.connected) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound, `run: synaptome bridge init "${dir}"`);
        if (!state.parts.some((p) => p.name === 'prompt hook')) throw new CliError('This bridge was initialised with --no-hook', EXIT.blocked, 'remove it and run bridge init again without --no-hook');
        const before = ctx.sys.db.get<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM activations')!.m;
        const beforeDecision = ctx.sys.db.get<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM route_decisions')!.m;
        const { spawnSync } = await import('node:child_process');
        if (!ctx.json) process.stderr.write('running one headless Claude Code prompt (this uses your Claude Code login)...\n');
        const r = spawnSync(`claude -p --output-format json --no-session-persistence --mcp-config .mcp.json --allowedTools mcp__${PRODUCT.mcpName}__get_capability mcp__${PRODUCT.mcpName}__record_outcome`, { cwd: dir, input: opts.task, encoding: 'utf8', shell: true, timeout: 240000 });
        let reply: any = null;
        try {
          reply = JSON.parse((r.stdout ?? '').trim().split(/\r?\n/).pop() ?? '');
        } catch {
        }
        const decisions = ctx.sys.db.all<any>("SELECT id, analysis FROM route_decisions WHERE id > ? AND origin = 'hook' ORDER BY id", beforeDecision).map((d) => ({ id: d.id as number, offered: (JSON.parse(d.analysis ?? '{}').metrics?.offered ?? []) as string[] }));
        const offered = decisions.flatMap((d) => d.offered);
        const served = loadedInRun(decisions, ctx.sys.db.all<any>('SELECT a.id, a.capability_id, a.decision_id FROM activations a WHERE a.id > ? ORDER BY a.id', before));
        const status = !reply || reply.is_error ? 'blocked' : offered.length && served.length ? 'verified' : offered.length ? 'routed-not-loaded' : decisions.length ? 'routed-nothing-offered' : 'not-triggered';
        const detail = !reply
          ? (r.error?.message ?? (r.stderr || 'claude produced no JSON result').slice(0, 300))
          : reply.is_error
            ? String(reply.result).slice(0, 300)
            : status === 'verified'
              ? `the hook offered ${offered.join(', ')} (decision #${decisions.map((d) => d.id).join(', #')}) and the model loaded ${served.map((s) => s.capability_id).join(', ')}`
              : status === 'routed-not-loaded'
                ? `the hook ran unprompted and offered ${offered.join(', ')} (decision #${decisions.map((d) => d.id).join(', #')}), but no load of it was recorded for this decision`
                : status === 'routed-nothing-offered'
                  ? 'the hook ran unprompted, but no capability qualified for the prompt'
                  : 'the session answered, but the hook did not run';
        ctx.out({ status, detail, decisions, offered, served, replyPreview: reply && !reply.is_error ? String(reply.result).slice(0, 400) : null }, () => `${status.toUpperCase()}: ${detail}${reply && !reply.is_error ? `\n\nreply preview:\n${String(reply.result).slice(0, 400)}` : ''}`);
        if (status === 'blocked') process.exitCode = EXIT.unavailable;
        else if (status !== 'verified') process.exitCode = EXIT.error;
      }),
    );
  bridge
    .command('remove <projectDir>')
    .description('remove what `bridge init` added and is still unchanged; anything you edited or added is kept')
    .action(
      action((ctx, projectDir: string) => {
        const r = bridgeRemove(ctx.sys, projectDir);
        ctx.out({ ok: true, ...r }, () => [`bridge removed from ${r.dir}`, ...r.removed.map((x) => `  removed  ${x}`), ...r.kept.map((x) => `  kept     ${x}`)].join('\n'));
      }),
    );
  bridge
    .command('status <projectDir>')
    .description('read-only: is this project connected, to which installation and home, and is every part unchanged')
    .action(
      action((ctx, projectDir: string) => {
        const s = bridgeStatus(projectDir, ctx.sys.home);
        ctx.out(s, () =>
          !s.connected
            ? `not connected: ${s.dir}`
            : [kv([['project', s.dir], ['record', `format ${s.format}, ${s.status}`], ...(s.movedFrom ? [['moved', `from ${s.movedFrom}; run: ${PRODUCT.bin} bridge update "${s.dir}"`] as [string, string]] : []), ['home', s.home ?? 'unknown'], ['launcher', `${s.launcher ?? 'unknown'}${s.launcher && !s.launcherExists ? '  (missing)' : ''}`]]), ...s.parts.map((p) => `  ${p.state.padEnd(8)} ${p.name}`)].join('\n'),
        );
      }),
    );
  bridge
    .command('refresh <projectDir>')
    .description("read the project again and place its likely capabilities as project skills (projects with task skills on)")
    .action(
      action((ctx, projectDir: string) => {
        const r = bridgeRefresh(ctx.sys, projectDir);
        ctx.out({ ok: !r.error, ...r }, () => [`task skills in ${r.dir}`, ...(r.error ? [`  not placed: ${r.error}`] : r.placed.length ? r.placed.map((p) => `  placed   ${p.skill}  (${p.capabilityId})`) : ['  none (nothing in the project points to a capability you accepted)']), ...r.evidence.map((e) => `  seen     ${e}`)].join('\n'));
        if (r.error) process.exitCode = EXIT.error;
      }),
    );
  bridge
    .command('update <projectDir>')
    .description('point the bridge at this installation and home in place; parts you changed are kept')
    .option('--observe', 'add the observer hooks to a bridge that does not have them')
    .option('--materialize', '(beta) turn task-scoped project skills on')
    .option('--no-materialize', 'turn task-scoped project skills off and remove the placed ones that are unchanged')
    .option('--inline', '(beta) turn inline core guidance on')
    .option('--no-inline', 'turn inline core guidance off')
    .action(
      action((ctx, projectDir: string, opts: { observe?: boolean; materialize?: boolean; inline?: boolean }) => {
        const r = bridgeUpdate(ctx.sys, projectDir, { observe: opts.observe, materialize: opts.materialize, inline: opts.inline });
        ctx.out({ ok: true, ...r }, () => [`bridge updated in ${r.dir}`, ...r.updated.map((x) => `  updated  ${x}`), ...r.kept.map((x) => `  kept     ${x}`), ...(r.updated.length || r.kept.length ? [] : ['  nothing to change'])].join('\n'));
      }),
    );
  bridge
    .command('adopt <projectDir>')
    .description('make a bridge made by an earlier version known to repair and uninstall (writes nothing in the project)')
    .action(
      action((ctx, projectDir: string) => {
        const dir = bridgeAdopt(ctx.sys, projectDir);
        ctx.out({ ok: true, dir }, () => `adopted ${dir}`);
      }),
    );
}
