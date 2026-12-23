import { type ModelProvider, type Sys, classifyProviderFailure, emit, estimateTokens, nowIso, pj, processAlive } from '@synaptome/core';
import { costOf } from '@synaptome/providers';
import { FRESH_MS, StepError, heartbeatAge } from './engine';

const AGENTIC = new Set(['claude-code-headless']);
const ESTIMATE_MARGIN = 4 / 3;
const HOLDER = `${process.pid}:${Math.round(Date.now() - process.uptime() * 1000)}`;

export interface Budget { tokens?: number; usd?: number; ms?: number }
export interface Estimate { tokens: number; usd: number | null }
export interface Reservation { id: number; estimate: Estimate }

export function budgetOf(sys: Sys, runId: string): Budget | null {
  return pj<any>(sys.db.get<any>('SELECT definition FROM workflow_runs WHERE id=?', runId)?.definition, {}).budget ?? null;
}

export function estimateCall(sys: Sys, providerId: string, prompt: string, maxTokens: number): Estimate {
  const input = Math.ceil(estimateTokens(prompt) * ESTIMATE_MARGIN);
  const tokens = AGENTIC.has(providerId) ? Math.max(input + maxTokens, (sys.settings() as any).workflow?.agenticCallTokens ?? 200_000) : input + maxTokens;
  const usd = AGENTIC.has(providerId) ? costOf(sys, providerId, { inputTokens: tokens - maxTokens, outputTokens: maxTokens }) : costOf(sys, providerId, { inputTokens: input, outputTokens: maxTokens });
  return { tokens, usd };
}

function holderAlive(holder: string): boolean {
  if (holder === HOLDER) return true;
  return processAlive(Number(holder.split(':')[0]));
}

export function committed(sys: Sys, runId: string): { tokens: number; usd: number | null; held: number; abandoned: number } {
  const calls = sys.db.get<any>('SELECT COUNT(COALESCE(input_tokens, output_tokens)) n, COALESCE(SUM(COALESCE(input_tokens,0) + COALESCE(output_tokens,0)),0) tokens, SUM(cost_usd) usd, COUNT(cost_usd) priced FROM agent_calls WHERE run_id=?', runId)!;
  const res = sys.db.get<any>("SELECT COALESCE(SUM(CASE WHEN status='held' THEN est_tokens END),0) heldTokens, COALESCE(SUM(CASE WHEN status='abandoned' THEN est_tokens END),0) abTokens, SUM(CASE WHEN status IN ('held','abandoned') THEN est_usd END) usd, COUNT(CASE WHEN status IN ('held','abandoned') THEN 1 END) n, COUNT(CASE WHEN status IN ('held','abandoned') AND est_usd IS NOT NULL THEN 1 END) priced FROM budget_reservations WHERE run_id=?", runId)!;
  const callsUsd = !calls.n ? 0 : calls.priced === calls.n ? calls.usd : null;
  const resUsd = !res.n ? 0 : res.priced === res.n ? res.usd : null;
  return { tokens: calls.tokens + res.heldTokens + res.abTokens, usd: callsUsd === null || resUsd === null ? null : callsUsd + resUsd, held: res.heldTokens, abandoned: res.abTokens };
}

function workedMs(sys: Sys, runId: string): number {
  const run = sys.db.get<any>('SELECT status, heartbeat_at, worked_ms FROM workflow_runs WHERE id=?', runId);
  if (!run) return 0;
  const age = heartbeatAge(run);
  return run.worked_ms + (run.status === 'running' && age < FRESH_MS ? age : 0);
}

export interface Spend {
  tokens: number;
  usd: number | null;
  ms: number;
  calls: number;
}
export function spent(sys: Sys, runId: string): Spend {
  const r = sys.db.get<any>('SELECT COUNT(*) n, COALESCE(SUM(COALESCE(input_tokens,0) + COALESCE(output_tokens,0)),0) tokens, SUM(cost_usd) usd, COUNT(cost_usd) priced FROM agent_calls WHERE run_id=?', runId);
  return { tokens: r.tokens, usd: !r.n ? 0 : r.priced === r.n ? r.usd : null, ms: workedMs(sys, runId), calls: r.n };
}

export class BudgetRefused extends Error {}

export function reserve(sys: Sys, runId: string, stepId: string, est: Estimate): Reservation {
  const b = budgetOf(sys, runId);
  sys.db.tx(() => {
    for (const r of sys.db.all<{ id: number; holder: string }>("SELECT id, holder FROM budget_reservations WHERE run_id=? AND status='held'", runId)) {
      if (!holderAlive(r.holder)) sys.db.run("UPDATE budget_reservations SET status='abandoned', reason='its process ended before the call was settled', updated_at=? WHERE id=? AND status='held'", nowIso(), r.id);
    }
  });
  let id = 0;
  sys.db.tx(() => {
    if (b) {
      if (b.ms) {
        const ms = workedMs(sys, runId);
        if (ms >= b.ms) throw new BudgetRefused(`time budget used: ${Math.round(ms / 1000)} s of ${Math.round(b.ms / 1000)} s`);
      }
      const c = committed(sys, runId);
      if (b.tokens && c.tokens + est.tokens > b.tokens) throw new BudgetRefused(`token budget: ${c.tokens} committed (including ${c.held} reserved by running calls and ${c.abandoned} counted for calls of unknown cost) + ${est.tokens} for this call > ${b.tokens}`);
      if (b.usd) {
        if (est.usd === null || c.usd === null) throw new BudgetRefused('a USD budget is set but the cost is unknown (no price configured for the provider)');
        if (c.usd + est.usd > b.usd + 1e-12) throw new BudgetRefused(`USD budget: ${c.usd.toFixed(4)} committed + ${est.usd.toFixed(4)} for this call > ${b.usd}`);
      }
    }
    id = Number(sys.db.run("INSERT INTO budget_reservations (run_id, step_id, holder, est_tokens, est_usd, status, created_at, updated_at) VALUES (?,?,?,?,?,'held',?,?)", runId, stepId, HOLDER, est.tokens, est.usd, nowIso(), nowIso()).lastInsertRowid);
  });
  return { id, estimate: est };
}

export function settle(sys: Sys, r: Reservation, actual: { tokens: number; usd: number | null }) {
  sys.db.run("UPDATE budget_reservations SET status='settled', actual_tokens=?, actual_usd=?, updated_at=? WHERE id=? AND status='held'", actual.tokens, actual.usd, nowIso(), r.id);
}
export function release(sys: Sys, r: Reservation, reason: string) {
  sys.db.run("UPDATE budget_reservations SET status='released', reason=?, updated_at=? WHERE id=? AND status='held'", reason, nowIso(), r.id);
}
export function abandon(sys: Sys, r: Reservation, reason: string) {
  sys.db.run("UPDATE budget_reservations SET status='abandoned', reason=?, updated_at=? WHERE id=? AND status='held'", reason, nowIso(), r.id);
}

export function reservations(sys: Sys, runId: string) {
  return sys.db.all<any>('SELECT id, step_id stepId, status, est_tokens estTokens, est_usd estUsd, actual_tokens actualTokens, actual_usd actualUsd, reason FROM budget_reservations WHERE run_id=? ORDER BY id', runId);
}

export type ModelRequest = Parameters<ModelProvider['complete']>[0] & { maxTokens: number };
export interface CallSubject { runId: string; stepId: string; agent: string; providerId: string; model: string | null }

export async function meteredCall(sys: Sys, c: CallSubject, provider: ModelProvider, req: ModelRequest) {
  if (req.signal?.aborted) throw new StepError('cancelled', false);
  const text = `${req.system ?? ''}${req.prompt}`;
  let reservation: Reservation;
  try {
    reservation = reserve(sys, c.runId, c.stepId, estimateCall(sys, c.providerId, text, req.maxTokens));
  } catch (e) {
    if (e instanceof BudgetRefused) throw new StepError(`budget: ${e.message}`, false);
    throw e;
  }
  let r: Awaited<ReturnType<ModelProvider['complete']>>;
  try {
    r = await provider.complete(req);
  } catch (e) {
    abandon(sys, reservation, `the call threw (${(e as Error).message?.slice(0, 120)}); its cost is unknown`);
    throw e;
  }
  const costUsd = costOf(sys, c.providerId, r.usage);
  const cancelled = !!req.signal?.aborted;
  if (r.usage) settle(sys, reservation, { tokens: r.usage.inputTokens + r.usage.outputTokens, usd: costUsd });
  else if (!r.ok && !cancelled && /not available|not authenticated|HTTP 4\d\d|ENOTFOUND|ECONNREFUSED/i.test(r.error ?? '')) release(sys, reservation, `rejected before processing: ${r.error?.slice(0, 120)}`);
  else abandon(sys, reservation, cancelled ? 'cancelled while the call ran; its cost is unknown' : `no usage reported (${r.ok ? 'completed' : r.error?.slice(0, 120)}); its cost is unknown`);
  sys.db.run('INSERT INTO agent_calls (run_id, step_id, agent_id, provider_id, model, ok, error, input_tokens, output_tokens, cost_usd, ms, prompt_chars, output_chars, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', c.runId, c.stepId, c.agent, c.providerId, c.model, r.ok ? 1 : 0, r.error ?? null, r.usage?.inputTokens ?? null, r.usage?.outputTokens ?? null, costUsd, r.ms, text.length, r.text.length, nowIso());
  emit(sys.db, 'agent.called', c.runId, { step: c.stepId, agent: c.agent, provider: c.providerId, ok: r.ok, tokens: (r.usage?.inputTokens ?? 0) + (r.usage?.outputTokens ?? 0), ms: r.ms });
  if (cancelled) throw new StepError('cancelled', false);
  if (!r.ok) {
    const f = r.failure ?? classifyProviderFailure({ text: r.error });
    throw new StepError(`${c.providerId}: ${r.error ?? 'call failed'} [${f.class}]`, f.retryable, f.retryAfterMs);
  }
  return { ...r, costUsd };
}
