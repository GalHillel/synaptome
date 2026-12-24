import type { Command } from 'commander';
import { localTime, type Sys, assertOwner, cliOrigin, eventsSince } from '@synaptome/core';
import { agentRunner } from '@synaptome/agents';
import { buildProviders, chooseProvider } from '@synaptome/providers';
import { createApi, decideWorkflowStep } from '@synaptome/service';
import { RUN_STATUS, type RunView, WorkflowError, cancelRun, resetStepEffect, defaultRunners, findWorkflow, getRun, listRuns, loadWorkflows, runHistory, runWorkflow, startRun, validateWorkflow } from '@synaptome/workflow';
import { CliError, EXIT, action, kv, oneOf, table, tell } from '../ctx';
import { readJsonFile } from '../json-file';
import { meaningFor } from '../meaning';

async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof WorkflowError) throw new CliError(e.message, e.code === 'not-found' ? EXIT.notFound : e.code === 'invalid' ? EXIT.usage : EXIT.blocked, e.hint);
    throw e;
  }
}

const runners = (sys: Sys) => {
  const api = createApi(sys, { origin: 'workflow', gateFor: (s, task) => meaningFor(s, task) });
  return defaultRunners({ api: { call: api.call, commands: api.commands }, model: () => chooseProvider(sys), agent: agentRunner({ providers: buildProviders(sys) }) });
};

const parseValue = (v: string) => {
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};
const collect = (v: string, prev: string[]) => [...prev, v];

export function renderRun(v: RunView): string {
  return [
    kv([['run', v.id], ['workflow', `${v.workflowId} v${v.version} — ${v.title}`], ['status', v.status + (v.error ? ` (${v.error})` : '')], ['inputs', JSON.stringify(v.inputs)], ['granted', v.granted.join(', ') || 'none'], ['started', `${localTime(v.createdAt)} by ${v.startedBy}`]]),
    '',
    table(v.steps.map((s) => ({ step: s.id, kind: s.kind, status: s.status, tries: s.attempts || '', detail: s.error ?? (s.output != null ? JSON.stringify(s.output) : '') })), [{ key: 'step', max: 22 }, { key: 'kind' }, { key: 'status' }, { key: 'tries' }, { key: 'detail', max: 90 }]),
    ...v.steps.filter((s) => s.status === 'waiting').map((s) => `\nwaiting: ${s.id} — ${s.error}\n${(s.asks ?? '').split('\n').map((l) => `  ${l}\n`).join('')}  approve: synaptome workflow approve ${v.id} ${s.id}\n  reject:  synaptome workflow approve ${v.id} ${s.id} --reject --note "<why>"`),
  ].join('\n');
}

export async function execute(ctx: { sys: Sys; json: boolean }, runId: string): Promise<RunView> {
  let after = ctx.sys.db.get<{ id: number }>('SELECT MAX(id) id FROM events')?.id ?? 0;
  const print = () => {
    for (const e of eventsSince(ctx.sys.db, after, 200)) {
      after = e.id;
      if (e.subject !== runId || ctx.json) continue;
      const p: any = e.payload ?? {};
      const label = e.type.replace('workflow.', '');
      if (p.step) tell(`  ${label.padEnd(18)} ${p.step}${p.attempt > 1 ? ` (attempt ${p.attempt})` : ''}${p.error ? ` — ${p.error}` : ''}${p.reason ? ` — ${p.reason}` : ''}`);
    }
  };
  const timer = setInterval(print, 300);
  let interrupted = false;
  const onSigint = () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    if (!ctx.json) process.stderr.write('\ncancelling (press Ctrl+C again to exit at once)...\n');
    try {
      cancelRun(ctx.sys, runId, 'cli');
    } catch {
    }
  };
  process.on('SIGINT', onSigint);
  try {
    await guard(() => runWorkflow(ctx.sys, runId, { runners: runners(ctx.sys) }));
  } finally {
    process.off('SIGINT', onSigint);
    clearInterval(timer);
    print();
  }
  const v = getRun(ctx.sys, runId)!;
  if (v.status === 'failed') process.exitCode = EXIT.error;
  return v;
}

export function registerWorkflow(program: Command) {
  const wf = program.command('workflow').description('define, run, approve, cancel and resume workflows');

  wf.command('list', { isDefault: true }).description('workflows that can be run').action(
    action((ctx) => {
      const l = loadWorkflows(ctx.sys);
      ctx.out(l, () => [table(l.workflows.map((w) => ({ id: w.def.id, v: w.def.version, from: w.origin, steps: w.def.steps.length, permissions: w.def.permissions.join(','), title: w.def.title })), [{ key: 'id', max: 30 }, { key: 'v' }, { key: 'from' }, { key: 'steps' }, { key: 'permissions', max: 30 }, { key: 'title', max: 50 }]), ...l.problems.map((p) => `\ninvalid, not loaded: ${p.file}\n  ${p.errors.join('\n  ')}`)].join('\n'));
    }),
  );

  wf.command('show <workflowId>').description('steps, inputs and permissions of a workflow').action(
    action((ctx, id: string) => {
      const w = findWorkflow(ctx.sys, id);
      if (!w) throw new CliError(`No workflow "${id}"`, EXIT.notFound, 'list them with: synaptome workflow list');
      const d = w.def;
      ctx.out(d, () => [kv([['workflow', `${d.id} v${d.version}`], ['title', d.title], ['about', d.description], ['permissions', d.permissions.join(', ') || 'none'], ['inputs', Object.entries(d.inputs).map(([k, v]) => `${k} (${v.type}${v.required ? '' : ', optional'})`).join(', ') || 'none']]), '', table(d.steps.map((s) => ({ step: s.id, kind: s.kind, needs: s.needs.join(','), permissions: s.permissions.join(','), title: s.title ?? '' })), [{ key: 'step' }, { key: 'kind' }, { key: 'needs', max: 30 }, { key: 'permissions' }, { key: 'title', max: 50 }])].join('\n'));
    }),
  );

  wf.command('validate <file>').description('check a workflow definition file without running it').action(
    action((ctx, file: string) => {
      const v = validateWorkflow(readJsonFile(file, 'object'));
      if (!v.ok) throw new CliError(`${file} is not a valid workflow:\n  ${v.errors.join('\n  ')}`, EXIT.usage);
      ctx.out({ ok: true, id: v.def.id, steps: v.def.steps.length }, () => `valid: ${v.def.id} (${v.def.steps.length} steps)`);
    }),
  );

  wf.command('run <workflowId>')
    .description('start a workflow and run it in the foreground (steps needing approval pause the run)')
    .option('-i, --input <key=value>', 'an input value (repeatable; JSON values allowed)', collect, [])
    .option('--grant <permissions>', 'grant fewer permissions than the workflow declares (comma-separated)')
    .option('--detach', 'only create the run; execute it later with: synaptome workflow resume <run>')
    .action(
      action(async (ctx, id: string, opts: { input: string[]; grant?: string; detach?: boolean }) => {
        const w = findWorkflow(ctx.sys, id);
        if (!w) throw new CliError(`No workflow "${id}"`, EXIT.notFound, 'list them with: synaptome workflow list');
        const inputs = Object.fromEntries(opts.input.map((kvp) => {
          const i = kvp.indexOf('=');
          if (i < 1) throw new CliError(`--input needs key=value, got "${kvp}"`, EXIT.usage);
          return [kvp.slice(0, i), parseValue(kvp.slice(i + 1))];
        }));
        const grant = opts.grant != null ? opts.grant.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
        const runId = await guard(() => startRun(ctx.sys, w.def, inputs, { by: 'cli', grant: grant as any }));
        if (!ctx.json) tell(`run ${runId} started (${w.def.title})`);
        const v = opts.detach ? getRun(ctx.sys, runId)! : await execute(ctx, runId);
        ctx.out(v, () => renderRun(v));
      }),
    );

  wf.command('runs').description('recent workflow runs').option('--status <status>', RUN_STATUS.join(' | ')).option('--workflow <id>').action(
    action((ctx, opts: { status?: string; workflow?: string }) => {
      oneOf(opts.status, '--status', RUN_STATUS);
      const rows = listRuns(ctx.sys, { status: opts.status, workflowId: opts.workflow });
      ctx.out(rows, () => table(rows.map((r) => ({ ...r, when: localTime(r.createdAt) })), [{ key: 'id' }, { key: 'workflowId', title: 'workflow', max: 30 }, { key: 'status' }, { key: 'when' }, { key: 'error', max: 60 }]));
    }),
  );

  wf.command('status <runId>').description('one run with every step').action(
    action((ctx, id: string) => {
      const v = getRun(ctx.sys, id);
      if (!v) throw new CliError(`No workflow run "${id}"`, EXIT.notFound, 'list them with: synaptome workflow runs');
      ctx.out(v, () => renderRun(v));
    }),
  );

  wf.command('reset-effect <runId> <stepId>')
    .description('after you checked a side effect that was interrupted (and may or may not have happened): let the step run it again')
    .action(
      action(async (ctx, runId: string, stepId: string) => {
        const s = getRun(ctx.sys, runId)?.steps.find((x) => x.id === stepId);
        if (s?.permissions.some((p) => ctx.sys.settings().workflow.approvalRequiredFor.includes(p))) assertOwner(cliOrigin(ctx.json), 'Repeating the side effect of a sensitive step');
        const ok = await guard(() => resetStepEffect(ctx.sys, runId, stepId));
        if (!ok) throw new CliError(`No interrupted side effect for step "${stepId}" of run ${runId}`, EXIT.notFound, `synaptome workflow status ${runId}`);
        ctx.out({ ok: true, runId, stepId }, () => `step ${stepId} may run its side effect again; continue with: synaptome workflow resume ${runId}`);
      }),
    );
  wf.command('approve <runId> <stepId>')
    .description('approve (or --reject) a step that is waiting for a person, then continue the run')
    .option('--reject', 'reject instead of approving')
    .option('--note <text>', 'why')
    .option('--no-resume', 'record the decision without continuing the run')
    .action(
      action(async (ctx, id: string, stepId: string, opts: { reject?: boolean; note?: string; resume: boolean }) => {
        await guard(() => decideWorkflowStep(ctx.sys, id, stepId, { origin: cliOrigin(ctx.json), approve: !opts.reject, note: opts.note }));
        if (!ctx.json) tell(`${opts.reject ? 'rejected' : 'approved'} ${stepId}`);
        const v = opts.resume ? await execute(ctx, id) : getRun(ctx.sys, id)!;
        ctx.out(v, () => renderRun(v));
      }),
    );

  wf.command('cancel <runId>').description('cancel a run (a running step is stopped)').action(
    action(async (ctx, id: string) => {
      const v = await guard(() => cancelRun(ctx.sys, id, 'cli'));
      ctx.out(v, () => renderRun(v));
    }),
  );

  wf.command('resume <runId>').description('continue a run: after a crash, a restart or an approval (completed steps are not repeated)').action(
    action(async (ctx, id: string) => {
      if (!getRun(ctx.sys, id)) throw new CliError(`No workflow run "${id}"`, EXIT.notFound);
      const v = await execute(ctx, id);
      ctx.out(v, () => renderRun(v));
    }),
  );

  wf.command('history <runId>').description('everything that happened in a run, in order').action(
    action((ctx, id: string) => {
      const h = runHistory(ctx.sys, id);
      if (!h.length && !getRun(ctx.sys, id)) throw new CliError(`No workflow run "${id}"`, EXIT.notFound, 'list them with: synaptome workflow runs');
      ctx.out(h, () => table(h.map((e) => ({ at: localTime(e.ts), event: e.type.replace('workflow.', ''), step: e.step ?? '', detail: e.error ?? e.reason ?? e.status ?? (e.by ? `by ${e.by}` : '') })), [{ key: 'at' }, { key: 'event' }, { key: 'step' }, { key: 'detail', max: 80 }]));
    }),
  );
}
