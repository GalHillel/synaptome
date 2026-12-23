import { type Sys, emit, notify, nowIso, pj, processAlive, shortHash } from '@synaptome/core';
import { type Permission, type Scope, type StepDefinition, type StepKind, type WorkflowDefinition, ancestors, checkContract, evalWhen, resolveTemplates, validateInputs, validateWorkflow, whenPaths } from './definition';

export const RUN_STATUS = ['queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'] as const;
export type RunStatus = (typeof RUN_STATUS)[number];
export type StepStatus = 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';
export interface Approval {
  approved: boolean;
  by: string;
  note: string;
  at: string;
}
export interface StepContext {
  sys: Sys;
  runId: string;
  step: StepDefinition;
  attempt: number;
  input: Record<string, unknown>;
  signal: AbortSignal;
  approval: Approval | null;
  log(line: string): void;
  once<T>(effect: () => Promise<T> | T): Promise<T>;
}

export function stepOnce(sys: Sys, runId: string, stepId: string, attempt: number, log: (line: string) => void) {
  const key = `${runId}:${stepId}`;
  return async <T>(effect: () => Promise<T> | T): Promise<T> => {
    const prev = sys.db.get<{ state: string; result: string | null; attempt: number }>('SELECT state, result, attempt FROM step_effects WHERE key = ?', key);
    if (prev?.state === 'done') {
      log(`side effect already done in attempt ${prev.attempt}; its result is used, nothing is repeated`);
      return pj<T>(prev.result, null as T);
    }
    if (prev?.state === 'started') throw new StepError(`interrupted during its side effect (attempt ${prev.attempt}); it may or may not have happened, so it is not repeated automatically. Check, then run the step again with: synaptome workflow reset-effect ${runId} ${stepId}`, false);
    sys.db.run('INSERT INTO step_effects (key, run_id, step_id, state, attempt, started_at) VALUES (?,?,?,?,?,?)', key, runId, stepId, 'started', attempt, nowIso());
    let result: T;
    try {
      result = await effect();
    } catch (e) {
      sys.db.run("DELETE FROM step_effects WHERE key = ? AND state = 'started'", key);
      throw e;
    }
    sys.db.run("UPDATE step_effects SET state = 'done', result = ?, done_at = ? WHERE key = ?", JSON.stringify(result ?? null), nowIso(), key);
    return result;
  };
}

export function resetStepEffect(sys: Sys, runId: string, stepId: string): boolean {
  const run = runRow(sys, runId);
  if (run && (active.has(runId) || runsElsewhere(run))) throw new WorkflowError('busy', `Run ${runId} is working now; wait until it has stopped before step "${stepId}" is allowed to repeat its side effect`);
  const n = Number(sys.db.run("DELETE FROM step_effects WHERE key = ? AND state = 'started'", `${runId}:${stepId}`).changes);
  if (n) {
    const def: WorkflowDefinition = JSON.parse(run.definition);
    const readsOnly = (s: StepDefinition) => s.kind === 'noop' || (s.kind === 'api-call' && !s.permissions.length);
    sys.db.tx(() => {
      sys.db.run("UPDATE step_runs SET status = 'pending', error = NULL, finished_at = NULL WHERE run_id = ? AND step_id = ? AND status = 'failed'", runId, stepId);
      for (const s of def.steps.filter((x) => ancestors(def, x.id).has(stepId))) sys.db.run(`UPDATE step_runs SET status = 'pending', error = NULL, output = NULL, finished_at = NULL WHERE run_id = ? AND step_id = ? AND status IN ('skipped'${readsOnly(s) ? ", 'succeeded', 'failed'" : ''})`, runId, s.id);
      sys.db.run("UPDATE workflow_runs SET status = 'queued', error = NULL, finished_at = NULL WHERE id = ? AND status IN ('failed', 'succeeded')", runId);
    });
    emit(sys.db, 'workflow.effect-reset', runId, { step: stepId });
  }
  return n > 0;
}
export type StepOutcome = { output?: unknown } | { waiting: string };
export type StepRunner = (ctx: StepContext) => Promise<StepOutcome>;
export type Runners = Partial<Record<StepKind, StepRunner>>;

export class StepError extends Error {
  constructor(message: string, public retryable = true, public retryAfterMs?: number) {
    super(message);
  }
}
export class WorkflowError extends Error {
  constructor(public code: 'invalid' | 'not-found' | 'busy' | 'state', message: string, public hint?: string) {
    super(message);
  }
}

const TERMINAL_RUN: RunStatus[] = ['succeeded', 'failed', 'cancelled'];
const TERMINAL_STEP: StepStatus[] = ['succeeded', 'failed', 'skipped', 'cancelled'];
export const FRESH_MS = 30_000;
const STOP_MS = 2000;
export const heartbeatAge = (run: { heartbeat_at?: string | null }) => (run.heartbeat_at ? Date.now() - Date.parse(run.heartbeat_at) : Infinity);
const runsElsewhere = (r: any) => r.status === 'running' && r.owner_pid !== process.pid && processAlive(r.owner_pid) && heartbeatAge(r) < FRESH_MS;
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

export function startRun(sys: Sys, raw: unknown, inputs: Record<string, unknown> = {}, opts: { by?: string; grant?: Permission[] } = {}): string {
  const v = validateWorkflow(raw);
  if (!v.ok) throw new WorkflowError('invalid', `Workflow definition is invalid:\n  ${v.errors.join('\n  ')}`);
  const def = v.def;
  const iv = validateInputs(def, inputs);
  if (iv.errors.length) throw new WorkflowError('invalid', `Inputs are invalid:\n  ${iv.errors.join('\n  ')}`);
  const grant = opts.grant ?? def.permissions;
  const beyond = grant.filter((p) => !def.permissions.includes(p));
  if (beyond.length) throw new WorkflowError('invalid', `Cannot grant ${beyond.join(', ')}: the workflow does not declare ${beyond.length > 1 ? 'them' : 'it'}`);
  const id = `wr-${shortHash(`${def.id}|${Date.now()}|${process.pid}|${Math.random()}`, 10)}`;
  const now = nowIso();
  sys.db.tx(() => {
    sys.db.run('INSERT INTO workflow_runs (id, workflow_id, workflow_version, definition, inputs, granted, status, started_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', id, def.id, def.version, JSON.stringify(def), JSON.stringify(iv.values), JSON.stringify(grant), 'queued', opts.by ?? 'user', now, now);
    for (const s of def.steps) sys.db.run("INSERT INTO step_runs (run_id, step_id, status) VALUES (?,?,'pending')", id, s.id);
  });
  emit(sys.db, 'workflow.run-started', id, { workflowId: def.id, version: def.version, inputs: iv.values, granted: grant, by: opts.by ?? 'user' });
  return id;
}

export interface StepView {
  id: string;
  title: string;
  kind: StepKind;
  needs: string[];
  permissions: Permission[];
  status: StepStatus;
  attempts: number;
  input: unknown;
  asks: string | null;
  output: unknown;
  error: string | null;
  log: string[];
  approval: Approval | null;
  startedAt: string | null;
  finishedAt: string | null;
}
export interface RunView {
  id: string;
  workflowId: string;
  version: string | null;
  title: string;
  status: RunStatus;
  error: string | null;
  inputs: Record<string, unknown>;
  granted: Permission[];
  startedBy: string | null;
  owner: number | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  steps: StepView[];
}

const runRow = (sys: Sys, runId: string) => sys.db.get<any>('SELECT * FROM workflow_runs WHERE id=?', runId);
const HIDDEN = /[\u007f-\u009f\p{Default_Ignorable_Code_Point}]/gu;
function describeInput(kind: StepKind, input: unknown): string {
  return Object.entries(input ?? {})
    .filter(([k, v]) => v !== undefined && !(kind === 'approval' && k === 'question'))
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`.replace(HIDDEN, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`))
    .join('\n');
}

const scopeOf = (inputs: Record<string, unknown>, rows: Map<string, any>): Scope => ({ inputs, steps: Object.fromEntries([...rows].map(([id, r]) => [id, { status: r.status, output: pj(r.output, null), error: r.error ?? null }])) });
const stepRows = (sys: Sys, runId: string) => new Map(sys.db.all<any>('SELECT * FROM step_runs WHERE run_id=?', runId).map((r) => [r.step_id as string, r]));

export function getRun(sys: Sys, runId: string): RunView | null {
  const r = runRow(sys, runId);
  if (!r) return null;
  const def: WorkflowDefinition = JSON.parse(r.definition);
  const rows = stepRows(sys, runId);
  return {
    id: r.id, workflowId: r.workflow_id, version: r.workflow_version, title: def.title, status: r.status, error: r.error,
    inputs: pj(r.inputs, {}), granted: pj(r.granted, []), startedBy: r.started_by, owner: r.owner_pid, createdAt: r.created_at, updatedAt: r.updated_at, finishedAt: r.finished_at,
    steps: def.steps.map((s) => {
      const x = rows.get(s.id) ?? {};
      const input = x.input == null && x.status === 'waiting' ? resolveTemplates(s.with, scopeOf(pj(r.inputs, {}), rows)) : pj(x.input, null);
      return { id: s.id, title: s.title ?? s.id, kind: s.kind, needs: s.needs, permissions: s.permissions, status: x.status, attempts: x.attempts ?? 0, input, asks: x.status === 'waiting' ? describeInput(s.kind, input) : null, output: pj(x.output, null), error: x.error ?? null, log: pj(x.log, []), approval: pj(x.approval, null), startedAt: x.started_at ?? null, finishedAt: x.finished_at ?? null };
    }),
  };
}

export function listRuns(sys: Sys, f: { status?: string; workflowId?: string; limit?: number } = {}) {
  const where = [f.status ? 'status = ?' : '1', f.workflowId ? 'workflow_id = ?' : '1'].join(' AND ');
  return sys.db.all<any>(`SELECT id, workflow_id, workflow_version, status, error, started_by, created_at, updated_at, finished_at FROM workflow_runs WHERE ${where} ORDER BY created_at DESC LIMIT ?`, ...[f.status, f.workflowId].filter(Boolean), f.limit ?? 50).map((r) => ({ id: r.id, workflowId: r.workflow_id, version: r.workflow_version, status: r.status as RunStatus, error: r.error, startedBy: r.started_by, createdAt: r.created_at, updatedAt: r.updated_at, finishedAt: r.finished_at }));
}

export function runHistory(sys: Sys, runId: string) {
  return sys.db.all<any>("SELECT id, ts, type, payload FROM events WHERE subject=? AND type LIKE 'workflow.%' ORDER BY id", runId).map((e) => ({ id: e.id, ts: e.ts, type: e.type, ...pj<any>(e.payload, {}) }));
}

export function approveStep(sys: Sys, runId: string, stepId: string, opts: { by: string; approve: boolean; note?: string }) {
  sys.db.tx(() => {
    const run = runRow(sys, runId);
    if (!run) throw new WorkflowError('not-found', `No workflow run "${runId}"`);
    const row = stepRows(sys, runId).get(stepId);
    if (!row) throw new WorkflowError('not-found', `Run ${runId} has no step "${stepId}"`);
    if (row.status !== 'waiting') throw new WorkflowError('state', `Step "${stepId}" is ${row.status}, not waiting for approval`);
    const input = getRun(sys, runId)!.steps.find((s) => s.id === stepId)!.input;
    const approval: Approval = { approved: opts.approve, by: opts.by, note: opts.note ?? '', at: nowIso() };
    if (opts.approve) sys.db.run("UPDATE step_runs SET status='pending', error=NULL, approval=?, input=? WHERE run_id=? AND step_id=?", JSON.stringify(approval), JSON.stringify(input), runId, stepId);
    else sys.db.run("UPDATE step_runs SET status='failed', error=?, approval=?, finished_at=? WHERE run_id=? AND step_id=?", `rejected by ${opts.by}${opts.note ? `: ${opts.note}` : ''}`, JSON.stringify(approval), nowIso(), runId, stepId);
    if (run.status === 'waiting') sys.db.run("UPDATE workflow_runs SET status='queued', updated_at=? WHERE id=?", nowIso(), runId);
    sys.db.run('UPDATE notifications SET read_at=? WHERE dedupe_key=? AND read_at IS NULL', nowIso(), `workflow-approval:${runId}:${stepId}`);
  });
  emit(sys.db, opts.approve ? 'workflow.step-approved' : 'workflow.step-rejected', runId, { step: stepId, by: opts.by, note: opts.note ?? '' });
  return getRun(sys, runId)!;
}

export function cancelRun(sys: Sys, runId: string, by = 'user') {
  sys.db.tx(() => {
    const run = runRow(sys, runId);
    if (!run) throw new WorkflowError('not-found', `No workflow run "${runId}"`);
    if (TERMINAL_RUN.includes(run.status)) throw new WorkflowError('state', `Run ${runId} already ${run.status}`);
    sys.db.run('UPDATE workflow_runs SET cancel_requested=1, updated_at=? WHERE id=?', nowIso(), runId);
    emit(sys.db, 'workflow.cancel-requested', runId, { by });
    if (!runsElsewhere(run) && !active.has(runId)) finishCancelled(sys, runId);
  });
  return getRun(sys, runId)!;
}

function finishCancelled(sys: Sys, runId: string) {
  const now = nowIso();
  sys.db.tx(() => {
    sys.db.run("UPDATE step_runs SET status='cancelled', finished_at=? WHERE run_id=? AND status IN ('pending','running','waiting')", now, runId);
    sys.db.run("UPDATE workflow_runs SET status='cancelled', owner_pid=NULL, finished_at=?, updated_at=? WHERE id=?", now, now, runId);
    sys.db.run('UPDATE notifications SET read_at=? WHERE dedupe_key LIKE ? AND read_at IS NULL', now, `workflow-approval:${runId}:%`);
  });
  emit(sys.db, 'workflow.run-finished', runId, { status: 'cancelled' });
}

const active = new Set<string>();
export const INTERRUPTED = 'interrupted';
const leftForLater = (signal: AbortSignal) => signal.reason === 'lost' || signal.reason === INTERRUPTED;

function claim(sys: Sys, runId: string): 'go' | 'done' {
  return sys.db.tx(() => {
    const r = runRow(sys, runId);
    if (!r) throw new WorkflowError('not-found', `No workflow run "${runId}"`);
    if (TERMINAL_RUN.includes(r.status)) return 'done';
    if (runsElsewhere(r)) throw new WorkflowError('busy', `Run ${runId} is being executed by process ${r.owner_pid}`);
    sys.db.run("UPDATE workflow_runs SET status='running', owner_pid=?, heartbeat_at=?, updated_at=? WHERE id=?", process.pid, nowIso(), nowIso(), runId);
    return 'go';
  });
}

function recoverInterrupted(sys: Sys, runId: string, def: WorkflowDefinition) {
  for (const [id, row] of stepRows(sys, runId)) {
    if (row.status !== 'running') continue;
    const s = def.steps.find((x) => x.id === id)!;
    const log = [...pj<string[]>(row.log, []), `${nowIso()} interrupted during attempt ${row.attempts}; ${s.onInterrupt === 'retry' ? 'will run again' : 'not repeated automatically'}`];
    if (s.onInterrupt === 'retry') sys.db.run("UPDATE step_runs SET status='pending', log=? WHERE run_id=? AND step_id=?", JSON.stringify(log), runId, id);
    else sys.db.run("UPDATE step_runs SET status='failed', error=?, log=?, finished_at=? WHERE run_id=? AND step_id=?", 'interrupted while running; repeating it automatically is not safe (onInterrupt: fail)', JSON.stringify(log), nowIso(), runId, id);
    emit(sys.db, 'workflow.step-interrupted', runId, { step: id, attempt: row.attempts, action: s.onInterrupt });
  }
}

function setStep(sys: Sys, runId: string, stepId: string, fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  sys.db.run(`UPDATE step_runs SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE run_id=? AND step_id=?`, ...keys.map((k) => fields[k]), runId, stepId);
}

export interface RunSummary {
  runId: string;
  status: RunStatus;
  steps: { id: string; status: StepStatus }[];
}

export async function runWorkflow(sys: Sys, runId: string, opts: { runners: Runners; maxParallel?: number; signal?: AbortSignal }): Promise<RunSummary> {
  if (active.has(runId)) throw new WorkflowError('busy', `Run ${runId} is already executing in this process`);
  if (claim(sys, runId) === 'done') return summary(sys, runId);
  active.add(runId);
  const run = runRow(sys, runId);
  const def: WorkflowDefinition = JSON.parse(run.definition);
  const granted: Permission[] = pj(run.granted, []);
  const inputs = pj<Record<string, unknown>>(run.inputs, {});
  const settings = sys.settings().workflow;
  const maxParallel = Math.max(1, opts.maxParallel ?? settings.maxParallel);
  const running = new Map<string, { promise: Promise<void>; controller: AbortController }>();
  const stopAll = (reason: string) => running.forEach((r) => r.controller.abort(reason));
  let ticks = 0;
  let lastBeat = Date.now();
  let lost = false;
  const beat = () => {
    const now = Date.now();
    sys.db.run('UPDATE workflow_runs SET heartbeat_at=?, worked_ms=worked_ms+? WHERE id=?', nowIso(), Math.min(now - lastBeat, FRESH_MS), runId);
    lastBeat = now;
  };
  const watcher = setInterval(() => {
    try {
      if (opts.signal?.reason === INTERRUPTED) stopAll(INTERRUPTED);
      else if (runRow(sys, runId)?.cancel_requested || opts.signal?.aborted) stopAll('cancelled');
      if (++ticks % 10 === 0) beat();
    } catch {
      lost = Date.now() - lastBeat > FRESH_MS;
      if (lost) stopAll('lost');
    }
  }, 250);
  watcher.unref?.();
  try {
    recoverInterrupted(sys, runId, def);
    for (;;) {
      if (lost) throw new WorkflowError('busy', `The database could not be written for ${FRESH_MS / 1000} seconds, so another process may continue run ${runId}; this one stopped`, `synaptome workflow resume ${runId}`);
      if (opts.signal?.reason === INTERRUPTED) {
        stopAll(INTERRUPTED);
        await Promise.allSettled([...running.values()].map((r) => r.promise));
        sys.db.run("UPDATE workflow_runs SET status='queued', owner_pid=NULL, updated_at=? WHERE id=?", nowIso(), runId);
        emit(sys.db, 'workflow.run-interrupted', runId, {});
        break;
      }
      const cancel = !!runRow(sys, runId).cancel_requested || !!opts.signal?.aborted;
      if (cancel) {
        stopAll('cancelled');
        await Promise.allSettled([...running.values()].map((r) => r.promise));
        finishCancelled(sys, runId);
        break;
      }
      const rows = stepRows(sys, runId);
      const scope = scopeOf(inputs, rows);
      let progressed = false;
      for (const s of def.steps) {
        const row = rows.get(s.id);
        if (row.status !== 'pending' || running.has(s.id)) continue;
        const needs = s.needs.map((n) => ({ def: def.steps.find((x) => x.id === n)!, row: rows.get(n) }));
        const satisfied = (n: (typeof needs)[number]) => n.row.status === 'succeeded' || (n.row.status === 'failed' && n.def.continueOnError) || (n.row.status === 'skipped' && s.ifNeedsSkipped === 'run');
        const broken = needs.find((n) => TERMINAL_STEP.includes(n.row.status) && !satisfied(n));
        if (broken) {
          setStep(sys, runId, s.id, { status: 'skipped', error: `needs "${broken.def.id}", which ${broken.row.status === 'skipped' ? 'was skipped' : broken.row.status}`, finished_at: nowIso() });
          emit(sys.db, 'workflow.step-skipped', runId, { step: s.id, reason: 'dependency' });
          progressed = true;
          continue;
        }
        if (!needs.every(satisfied)) continue;
        if (s.when && !evalWhen(s.when, scope)) {
          setStep(sys, runId, s.id, { status: 'skipped', error: `condition not met (${whenPaths(s.when).join(', ')})`, finished_at: nowIso() });
          emit(sys.db, 'workflow.step-skipped', runId, { step: s.id, reason: 'condition' });
          progressed = true;
          continue;
        }
        const missing = s.permissions.filter((p) => !granted.includes(p));
        if (missing.length) {
          setStep(sys, runId, s.id, { status: 'failed', error: `permission not granted to this run: ${missing.join(', ')}`, finished_at: nowIso() });
          emit(sys.db, 'workflow.step-failed', runId, { step: s.id, error: 'permission not granted', missing });
          progressed = true;
          continue;
        }
        const approval = pj<Approval | null>(row.approval, null);
        const sensitive = s.permissions.filter((p) => settings.approvalRequiredFor.includes(p));
        if (sensitive.length && !approval?.approved) {
          const reason = `needs a person's approval before it runs (permissions: ${sensitive.join(', ')})`;
          const input = resolveTemplates(s.with, scope);
          setStep(sys, runId, s.id, { status: 'waiting', error: reason, input: JSON.stringify(input) });
          emit(sys.db, 'workflow.approval-requested', runId, { step: s.id, permissions: sensitive });
          askForApproval(sys, runId, def, s, `${reason}.`, input);
          progressed = true;
          continue;
        }
        if (running.size >= maxParallel) continue;
        const controller = new AbortController();
        const promise = executeStep(sys, runId, def, s, scope, opts.runners, controller, approval).finally(() => running.delete(s.id));
        running.set(s.id, { promise, controller });
        progressed = true;
      }
      if (running.size) {
        await Promise.race([...running.values()].map((r) => r.promise));
        continue;
      }
      if (progressed) continue;
      if (concludeRun(sys, runId, def, rows)) break;
    }
  } finally {
    stopAll(INTERRUPTED);
    await Promise.allSettled([...running.values()].map((r) => r.promise));
    clearInterval(watcher);
    active.delete(runId);
    if (!lost) beat();
  }
  return summary(sys, runId);
}

function concludeRun(sys: Sys, runId: string, def: WorkflowDefinition, seen: Map<string, any>): boolean {
  return sys.db.tx(() => {
    const after = [...stepRows(sys, runId).values()];
    if (runRow(sys, runId).cancel_requested || after.some((r) => r.status !== seen.get(r.step_id).status)) return false;
    const now = nowIso();
    const waiting = after.filter((r) => r.status === 'waiting');
    if (waiting.length) {
      sys.db.run("UPDATE workflow_runs SET status='waiting', owner_pid=NULL, updated_at=? WHERE id=?", now, runId);
      emit(sys.db, 'workflow.run-waiting', runId, { steps: waiting.map((r) => r.step_id) });
      return true;
    }
    const failed = after.filter((r) => r.status === 'failed' && !def.steps.find((s) => s.id === r.step_id)!.continueOnError);
    const stuck = after.filter((r) => !TERMINAL_STEP.includes(r.status));
    const status: RunStatus = failed.length || stuck.length ? 'failed' : 'succeeded';
    const error = failed.length ? `step${failed.length > 1 ? 's' : ''} failed: ${failed.map((r) => r.step_id).join(', ')}` : stuck.length ? `no step could run: ${stuck.map((r) => r.step_id).join(', ')}` : null;
    sys.db.run('UPDATE workflow_runs SET status=?, error=?, owner_pid=NULL, finished_at=?, updated_at=? WHERE id=?', status, error, now, now, runId);
    emit(sys.db, 'workflow.run-finished', runId, { status, error });
    return true;
  });
}

function summary(sys: Sys, runId: string): RunSummary {
  const v = getRun(sys, runId)!;
  return { runId, status: v.status, steps: v.steps.map((s) => ({ id: s.id, status: s.status })) };
}

function askForApproval(sys: Sys, runId: string, def: WorkflowDefinition, s: StepDefinition, reason: string, input: unknown) {
  const asks = describeInput(s.kind, input);
  const shown = asks.length > 1000 ? `${asks.slice(0, 1000)}... (all of it: synaptome workflow status ${runId})` : asks;
  notify(sys, { level: 'action', kind: 'workflow.approval', subject: runId, title: `Approve step "${s.title ?? s.id}" of ${def.title}?`, body: [reason, shown, `Approve with: synaptome workflow approve ${runId} ${s.id}`].filter(Boolean).join('\n'), dedupeKey: `workflow-approval:${runId}:${s.id}` });
}

async function executeStep(sys: Sys, runId: string, def: WorkflowDefinition, s: StepDefinition, scope: Scope, runners: Runners, controller: AbortController, approval: Approval | null): Promise<void> {
  const row = stepRows(sys, runId).get(s.id);
  const input = (approval?.approved && row.input != null ? pj(row.input, {}) : resolveTemplates(s.with, scope)) as Record<string, unknown>;
  const firstAttempt = (row.attempts ?? 0) + 1;
  setStep(sys, runId, s.id, { status: 'running', input: JSON.stringify(input), error: null, started_at: row.started_at ?? nowIso() });
  const log = (line: string) => {
    const cur = pj<string[]>(stepRows(sys, runId).get(s.id)?.log, []);
    setStep(sys, runId, s.id, { log: JSON.stringify([...cur, `${nowIso()} ${line}`].slice(-200)) });
  };
  const runner = runners[s.kind];
  const fail = (message: string, attempt: number) => {
    setStep(sys, runId, s.id, { status: 'failed', error: message, finished_at: nowIso() });
    emit(sys.db, 'workflow.step-failed', runId, { step: s.id, attempt, error: message });
  };
  if (!runner) return fail(`no runner is available for steps of kind "${s.kind}"`, firstAttempt);
  const timeoutMs = Math.min(s.timeoutMs ?? sys.settings().workflow.defaultTimeoutMs, 86_400_000);
  const tries = (s.retry?.max ?? 0) + 1;
  for (let n = 1; n <= tries; n++) {
    const attempt = firstAttempt + n - 1;
    setStep(sys, runId, s.id, { attempts: attempt });
    emit(sys.db, 'workflow.step-started', runId, { step: s.id, kind: s.kind, attempt });
    const ac = new AbortController();
    const relay = () => ac.abort(controller.signal.reason);
    controller.signal.addEventListener('abort', relay, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort('timeout');
        reject(new StepError(`timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      ac.signal.addEventListener('abort', () => reject(ac.signal.reason === 'timeout' ? new StepError(`timed out after ${timeoutMs} ms`, true) : new StepError('cancelled', false)), { once: true });
    });
    const attemptRun = Promise.resolve().then(() => runner({ sys, runId, step: s, attempt, input, signal: ac.signal, approval, log, once: stepOnce(sys, runId, s.id, attempt, log) }));
    const ended = attemptRun.then(() => '', () => '');
    const stillRunning = () => Promise.race([ended, new Promise<string>((r) => setTimeout(() => r('; what it started is still running'), STOP_MS).unref())]);
    try {
      const out = await Promise.race([attemptRun, stop]);
      if ('waiting' in out) {
        setStep(sys, runId, s.id, { status: 'waiting', error: out.waiting });
        emit(sys.db, 'workflow.step-waiting', runId, { step: s.id, reason: out.waiting });
        askForApproval(sys, runId, def, s, out.waiting, input);
        return;
      }
      const broken = checkContract(out.output, s.output);
      if (broken.length) throw new StepError(`output contract violated: ${broken.join('; ')}`, false);
      setStep(sys, runId, s.id, { status: 'succeeded', output: JSON.stringify(out.output ?? null), error: null, finished_at: nowIso() });
      emit(sys.db, 'workflow.step-succeeded', runId, { step: s.id, attempt });
      return;
    } catch (e: any) {
      if (leftForLater(controller.signal)) return;
      if (controller.signal.aborted) {
        setStep(sys, runId, s.id, { status: 'cancelled', error: `cancelled${await stillRunning()}`, finished_at: nowIso() });
        emit(sys.db, 'workflow.step-cancelled', runId, { step: s.id, attempt });
        return;
      }
      const message = e?.message ?? String(e);
      const retryable = !(e instanceof StepError) || e.retryable;
      if (!retryable || n === tries) return fail(ac.signal.aborted ? `${message}${await stillRunning()}` : message, attempt);
      if (ac.signal.aborted) await Promise.race([ended, sleep(30_000, controller.signal).catch(() => undefined)]);
      const asked = e instanceof StepError && e.retryAfterMs != null ? Math.min(e.retryAfterMs, 900_000) : 0;
      const wait = Math.max((s.retry?.backoffMs ?? 1000) * 2 ** (n - 1), asked);
      log(`attempt ${attempt} failed (${message}); retrying in ${wait} ms`);
      emit(sys.db, 'workflow.step-retrying', runId, { step: s.id, attempt, error: message, waitMs: wait });
      try {
        await sleep(wait, controller.signal);
      } catch {
        if (leftForLater(controller.signal)) return;
        setStep(sys, runId, s.id, { status: 'cancelled', error: 'cancelled', finished_at: nowIso() });
        return;
      }
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', relay);
    }
  }
}
