import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { type CaseKind, EvalSetError, type Split, addEvalCases, bindTranscripts, evalSetSummary, importedRunner, listEvalCases, listEvals, modelRunner, removeEvalCase } from '@synaptome/evaluation';
import { ForgeError, type ForgeCandidate, forgeAuthor, forgeAuthorHeldout, forgeCases, forgeDeprecate, forgeRollback, forgeCheck, forgeDecide, forgeEvalInput, forgeEvaluate, forgeNew, forgeRevise, forgeVariants, getForge, listForge } from '@synaptome/forge';
import { type Sys, localTime, PRODUCT, cliOrigin, getCapability } from '@synaptome/core';
import { chooseProvider } from '@synaptome/providers';
import { CliError, EXIT, action, kv, oneOf, table, whole } from '../ctx';
import { readJsonFile } from '../json-file';
import { depsFor } from './acquisition';
import { runHook } from '../hook';

async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ForgeError) throw new CliError(e.message, e.code === 'not-found' ? EXIT.notFound : e.code === 'state' ? EXIT.blocked : EXIT.usage, e.hint);
    if (e instanceof EvalSetError) throw new CliError(e.message, EXIT.blocked);
    throw e;
  }
}

const PROVIDER = 'model provider to use instead of the first allowed one in your settings';
const MODEL = 'model of that provider';
const pct = (n: number) => `${(n * 100).toFixed(0)}%`;
function show(c: ForgeCandidate): string {
  const r = c.record;
  return [
    kv([['id', c.id], ['name', c.name], ['state', c.state], ['gap', c.gap], ['capability', c.capabilityId], ['author', r.author], ['workspace', c.path]]),
    '', `alternatives considered (${r.alternatives.length}):`, ...r.alternatives.map((a) => `  ${a.where}: ${a.name} [${a.id}] ${a.note}`),
    '', r.lint ? `structure: ${r.lint.ok ? 'pass' : 'FAIL'}${r.lint.problems.length ? '\n' + r.lint.problems.map((p) => `  - ${p}`).join('\n') : ''}` : 'structure: not checked',
    r.audit ? `security: ${r.audit.summary}` : 'security: not screened',
    r.activation ? [`activation: positives ${pct(r.activation.positiveRate)}, negatives ${pct(r.activation.negativeRate)}`, ...r.activation.positives.map((p) => `  ${p.passed ? '[pass]' : '[FAIL]'} should route:     ${p.prompt}`), ...r.activation.negatives.map((p) => `  ${p.passed ? '[pass]' : '[FAIL]'} should NOT route: ${p.prompt}`)].join('\n') : 'activation: not tested',
    r.baseline ? (r.baseline.status === 'blocked' ? `baseline: BLOCKED (${r.baseline.runner}) — ${r.baseline.blocker}` : [`baseline (${r.baseline.runner}, eval #${r.baseline.evalId}): ${r.baseline.summary!.variants.map((v) => `${v.variant} ${v.passed}/${v.total}`).join(', ')}; lift ${r.baseline.summary!.lift}`, ...(['train', 'heldout'] as const).filter((k) => r.baseline!.splits?.[k]).map((k) => `  ${k === 'heldout' ? 'held-out' : 'training'}: ${r.baseline!.splits![k]!.variants.map((v) => `${v.variant} ${v.passed}/${v.total}`).join(', ')}; lift ${r.baseline!.splits![k]!.lift}`), `  ${r.baseline.summary!.note}`].join('\n')) : 'baseline: not run',
    r.versions?.length ? `promoted versions: ${r.versions.map((v) => `${v.contentHash.slice(0, 12)} (held-out ${pct(v.heldout.withSkill)} vs ${pct(v.heldout.baseline)}, n=${v.heldout.n})`).join(' -> ')}` : '',
    r.gate ? `gate: ${r.gate.decision}${r.gate.failed.length ? ` (${r.gate.failed.join(', ')})` : ''}` : '',
    c.decision ? ['', `DECISION: ${c.decision.verdict.toUpperCase()} at ${localTime(c.decision.at)}`, ...c.decision.reasons.map((x) => `  - ${x}`)].join('\n') : '',
  ].filter((l) => l !== '').join('\n');
}

export function registerForge(program: Command) {
  const forge = program.command('forge').description('Skill Forge: turn a capability gap into a tested, evaluated skill');
  forge.command('list', { isDefault: true }).description('forge candidates and their state').action(
    action((ctx) => {
      const rows = listForge(ctx.sys);
      ctx.out(rows, () => (rows.length ? table(rows.map((c) => ({ id: c.id, state: c.state, gap: c.gap, verdict: c.decision?.verdict ?? '', author: c.record.author })), [{ key: 'id', max: 40 }, { key: 'state' }, { key: 'gap', max: 34 }, { key: 'verdict' }, { key: 'author' }]) : 'no forge candidates yet. See open gaps with: synaptome gaps'));
    }),
  );
  forge
    .command('new <gap>')
    .description('create a draft workspace for a gap (term or gap id); searches existing alternatives first')
    .option('--name <name>', 'skill name')
    .option('--author <who>', 'who will write it', 'host-agent')
    .action(action(async (ctx, gap: string, opts: { name?: string; author: string }) => { const c = await guard(() => forgeNew(ctx.sys, { gap, name: opts.name, author: opts.author })); ctx.out(c, () => `${show(c)}\n\nnext: write SKILL.md and the evals in the workspace, then: synaptome forge check ${c.id}`); }));
  forge.command('show <id>').description('everything recorded about one candidate').action(action(async (ctx, id: string) => { const c = await guard(() => getForge(ctx.sys, id)); ctx.out(c, () => show(c)); }));
  forge.command('author <id>').description('ask the model provider to write SKILL.md from the brief').option('--provider <id>', PROVIDER).option('--model <model>', MODEL).action(
    action(async (ctx, id: string, opts: { provider?: string; model?: string }) => {
      const provider = await chooseProvider(ctx.sys, { id: opts.provider, model: opts.model });
      const r = await guard(() => forgeAuthor(ctx.sys, id, provider));
      ctx.out(r, () => `${r.status}: ${r.detail}`);
      if (r.status === 'blocked') process.exitCode = EXIT.unavailable;
    }),
  );
  forge.command('check <id>').description('structural lint, security screening, positive and negative activation tests').action(action(async (ctx, id: string) => { const c = await guard(() => forgeCheck(ctx.sys, depsFor(ctx.sys), id)); ctx.out(c, () => show(c)); if (c.state !== 'checked') process.exitCode = EXIT.error; }));
  forge
    .command('export-evals <id> <dir>')
    .description('write each evaluation prompt (per variant) to files so an external agent can answer them')
    .action(
      action(async (ctx, id: string, dir: string) => {
        const c = await guard(() => getForge(ctx.sys, id));
        const out = path.resolve(dir);
        const cases = forgeCases(c, ctx.sys);
        if (!bindTranscripts(out, forgeEvalInput(c, ctx.sys))) throw new CliError(`${out} holds answers for another version of ${c.id}`, EXIT.blocked, 'choose an empty folder');
        for (const v of forgeVariants(c)) {
          fs.mkdirSync(path.join(out, 'prompts', v.id), { recursive: true });
          fs.mkdirSync(path.join(out, v.id), { recursive: true });
          for (const k of cases) fs.writeFileSync(path.join(out, 'prompts', v.id, `${k.id}.md`), `${v.system ? `<system>\n${v.system}\n</system>\n\n` : ''}${k.prompt}\n`);
        }
        ctx.out({ dir: out, cases: cases.length, variants: ['baseline', 'with-skill'] }, () => `wrote ${cases.length * 2} prompt file(s) under ${path.join(out, 'prompts')}\nsave each answer as ${out}${path.sep}<variant>${path.sep}<caseId>.md, then:\n  synaptome forge eval ${c.id} --from "${out}" --produced-by <label>`);
      }),
    );
  forge
    .command('eval <id>')
    .description('baseline comparison: same cases with and without the skill, graded deterministically')
    .option('--from <dir>', 'grade transcripts produced by an external agent (see export-evals)')
    .option('--produced-by <label>', 'who produced the transcripts', 'external-agent')
    .option('--provider <id>', PROVIDER)
    .option('--model <model>', MODEL)
    .action(
      action(async (ctx, id: string, opts: { from?: string; producedBy: string; provider?: string; model?: string }) => {
        const runner = opts.from ? importedRunner(path.resolve(opts.from), opts.producedBy, forgeEvalInput(await guard(() => getForge(ctx.sys, id)), ctx.sys)) : modelRunner(await chooseProvider(ctx.sys, { id: opts.provider, model: opts.model }));
        if (!ctx.json) process.stderr.write(`running baseline evaluation with ${runner.id}...\n`);
        const c = await guard(() => forgeEvaluate(ctx.sys, id, runner));
        ctx.out(c, () => show(c));
        if (c.state === 'eval-blocked') process.exitCode = EXIT.unavailable;
      }),
    );
  forge
    .command('revise <id>')
    .description('reopen a decided candidate; a promoted skill leaves routing until it passes again')
    .requiredOption('-r, --reason <text>', 'why it is being revised')
    .action(action(async (ctx, id: string, opts: { reason: string }) => { const c = await guard(() => forgeRevise(ctx.sys, id, opts.reason, { origin: cliOrigin(ctx.json) })); ctx.out(c, () => `${c.id} reopened as draft. Its capability is out of routing until it passes again.\nworkspace: ${c.path}`); }));
  forge
    .command('heldout <id>')
    .description('ask a separate model run, which never sees the skill, to write held-out cases (recorded as a different author)')
    .option('-n, --cases <n>', 'behaviour cases to request', '12')
    .option('--provider <id>', PROVIDER)
    .option('--model <model>', MODEL)
    .action(
      action(async (ctx, id: string, opts: { cases: string; provider?: string; model?: string }) => {
        const provider = await chooseProvider(ctx.sys, { id: opts.provider, model: opts.model });
        const r = await guard(() => forgeAuthorHeldout(ctx.sys, id, provider, { behaviour: whole(opts.cases, '--cases') }));
        ctx.out(r, () => `${r.status}: ${r.detail}`);
        if (r.status === 'blocked') process.exitCode = EXIT.unavailable;
      }),
    );
  forge
    .command('deprecate <id>')
    .description('take a promoted skill out of routing for good (its versions and evidence stay on record)')
    .requiredOption('-r, --reason <text>', 'why')
    .action(action(async (ctx, id: string, opts: { reason: string }) => { const c = await guard(() => forgeDeprecate(ctx.sys, id, opts.reason)); ctx.out(c, () => show(c)); }));
  forge
    .command('rollback <id>')
    .description('return to the previously promoted version, or after an unfinished or rejected revision to the last one (files, registry and sandbox install)')
    .action(action(async (ctx, id: string) => { const c = await guard(() => forgeRollback(ctx.sys, depsFor(ctx.sys), id, { origin: cliOrigin(ctx.json) })); ctx.out(c, () => show(c)); }));
  forge
    .command('decide <id>')
    .description('promote, reject or hold according to the recorded evidence')
    .option('--reject <reason>', 'reject regardless of results')
    .action(action(async (ctx, id: string, opts: { reject?: string }) => { const c = await guard(() => forgeDecide(ctx.sys, depsFor(ctx.sys), id, { ...opts, origin: cliOrigin(ctx.json) })); ctx.out(c, () => show(c)); }));

  const es = program.command('evalset').description('evaluation cases: train/held-out split and who wrote each case');
  const forgeOf = (sys: Sys, id: string) => (id.includes('.') ? listForge(sys).find((c) => c.capabilityId === id) ?? null : getForge(sys, id));
  const writtenFor = async (sys: Sys, id: string) => {
    const c = await guard(() => forgeOf(sys, id));
    if (!c && !getCapability(sys, id)) throw new CliError(`No capability or forge candidate "${id}"`, EXIT.notFound);
    return c;
  };
  es.command('show <id>').description('counts by split and kind, authors, and every case (id: forge candidate or capability id)').option('--split <split>', 'train or heldout').action(
    action(async (ctx, id: string, opts: { split?: Split }) => {
      oneOf(opts.split, '--split', ['train', 'heldout']);
      const sid = (await guard(() => forgeOf(ctx.sys, id)))?.capabilityId ?? id;
      const sum = evalSetSummary(ctx.sys, sid);
      if (!sum.total && !getCapability(ctx.sys, sid)) throw new CliError(`No capability or forge candidate "${id}"`, EXIT.notFound);
      const rows = listEvalCases(ctx.sys, sid, { split: opts.split });
      ctx.out({ summary: sum, cases: rows }, () => [kv([['subject', sid], ['training', `${sum.train.positive} positive, ${sum.train.negative} negative, ${sum.train.behaviour} behaviour`], ['held-out', `${sum.heldout.positive} positive, ${sum.heldout.negative} negative, ${sum.heldout.behaviour} behaviour`]]), '', 'authors:', ...sum.authors.map((a) => `  ${a.author}: ${a.cases} case(s) in ${a.splits.join(', ')}`), '', table(rows.map((r) => ({ id: r.id, split: r.split, kind: r.kind, prompt: r.prompt, must: r.must.join(' | ') })), [{ key: 'id' }, { key: 'split' }, { key: 'kind' }, { key: 'prompt', max: 60 }, { key: 'must', max: 30 }])].join('\n'));
    }),
  );
  const collectAll = (v: string, prev: string[]) => [...prev, v];
  es.command('add <id>')
    .description('add one case (held-out cases must not come from the run that wrote the skill)')
    .requiredOption('--prompt <text>', 'the request')
    .option('--kind <kind>', 'positive, negative or behaviour', 'behaviour')
    .option('--split <split>', 'train or heldout', 'heldout')
    .option('--must <regex>', 'a pattern a correct answer must contain (repeatable)', collectAll, [])
    .option('--must-not <regex>', 'a pattern a correct answer must not contain (repeatable)', collectAll, [])
    .option('--author <who>', 'who wrote it', 'person')
    .action(
      action(async (ctx, id: string, o: { prompt: string; kind: CaseKind; split: Split; must: string[]; mustNot: string[]; author: string }) => {
        const c = await writtenFor(ctx.sys, id);
        const r = await guard(() => addEvalCases(ctx.sys, c?.capabilityId ?? id, [{ kind: o.kind, prompt: o.prompt, must: o.must, mustNot: o.mustNot }], { split: o.split, author: o.author, generatedBy: c?.record.generatedBy ?? null }));
        if (!r.added) throw new CliError(`not added: ${r.rejected[0]?.why}`, EXIT.usage);
        ctx.out(r, () => `added 1 ${o.split} ${o.kind} case by ${o.author}`);
      }),
    );
  es.command('import <id> <file>')
    .description('add cases from a JSON array of {kind?, prompt, must?, mustNot?}')
    .option('--split <split>', 'train or heldout', 'heldout')
    .option('--author <who>', 'who wrote them', 'person')
    .action(
      action(async (ctx, id: string, file: string, o: { split: Split; author: string }) => {
        const c = await writtenFor(ctx.sys, id);
        const arr: any[] = readJsonFile(file, 'list');
        if (!arr.every((x) => x && typeof x === 'object')) throw new CliError(`${file} must hold a list of {kind?, prompt, must?, mustNot?}`, EXIT.usage);
        const r = await guard(() => addEvalCases(ctx.sys, c?.capabilityId ?? id, arr.map((x) => ({ kind: x.kind ?? 'behaviour', prompt: x.prompt, must: x.must, mustNot: x.mustNot, id: x.id })), { split: o.split, author: o.author, generatedBy: c?.record.generatedBy ?? null }));
        if (r.rejected.length) process.exitCode = EXIT.error;
        ctx.out({ ok: !r.rejected.length, ...r }, () => [`added ${r.added} ${o.split} case(s) by ${o.author}`, ...r.rejected.map((x) => `  rejected: ${x.prompt} - ${x.why}`)].join('\n'));
      }),
    );
  es.command('remove <id> <caseId>').description('remove one case').action(
    action(async (ctx, id: string, caseId: string) => {
      const sid = (await guard(() => forgeOf(ctx.sys, id)))?.capabilityId ?? id;
      if (!removeEvalCase(ctx.sys, sid, caseId)) throw new CliError(`No case "${caseId}" in ${sid}`, EXIT.notFound);
      ctx.out({ removed: caseId }, () => `removed ${caseId}`);
    }),
  );

  program
    .command('eval [subjectId]')
    .description('recorded evaluation runs (functional, activation, baseline)')
    .option('-n, --limit <n>', 'rows', '25')
    .action(
      action((ctx, subjectId: string | undefined, opts: { limit: string }) => {
        const rows = listEvals(ctx.sys, subjectId, whole(opts.limit, '--limit'));
        ctx.out(rows, () => table(rows.map((e) => ({ id: e.id, when: localTime(e.createdAt), subject: e.subjectId, suite: e.suite, runner: e.runner, status: e.status, summary: e.suite === 'baseline' && e.summary.variants ? e.summary.variants.map((v: any) => `${v.variant} ${v.passed}/${v.total}`).join(', ') : e.suite === 'activation' ? `pos ${pct(e.summary.positiveRate)} neg ${pct(e.summary.negativeRate)}` : e.summary.detail ?? e.summary.blocker ?? '' })), [{ key: 'id' }, { key: 'when' }, { key: 'subject', max: 36 }, { key: 'suite' }, { key: 'runner', max: 26 }, { key: 'status' }, { key: 'summary', max: 60 }]));
      }),
    );

  program
    .command('hook <event>')
    .description('entry point for host hooks: user-prompt, skill-list, after-tool, observe or status-line. Reads the hook JSON payload on stdin; always exits 0')
    .option('--host <id>', 'the host that calls')
    .option('--plain', 'answer in plain text instead of JSON')
    .option('--wrap <command>', 'with status-line: the status line to show first, encoded')
    .action(async (event: string, opts: { host?: string; plain?: boolean; wrap?: string }, cmd: Command) => {
      await runHook(event, cmd.optsWithGlobals().home, { launcher: process.argv[1], ...opts });
    });
}
