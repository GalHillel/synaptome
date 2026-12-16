import crypto from 'node:crypto';
import type { Sys } from './db';
import { emit } from './db';

/* =====================================================================
 * Learning signals (plan NG M10). Ranking may learn only from evidence that does not come from the model:
 *   host-event    what Claude Code reported (a capability offered, loaded, or a load that failed), OBSERVED;
 *   user-verdict  a person's judgement (`synaptome feedback`);
 *   test-result   a check's exit status reported by the caller that ran it.
 * A model's own report (record_outcome) stays in `activations` as a claim and is never read here.
 * ===================================================================== */

export type SignalKind = 'offered' | 'loaded' | 'load-failed' | 'good' | 'bad';
export type SignalEvidence = 'host-event' | 'user-verdict' | 'test-result';

/** The project skill name a capability is placed under (must match apps/cli/src/materialize.ts skillNameFor). */
export const capabilitySkillName = (capabilityName: string) =>
  `syn-${capabilityName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')}`.slice(0, 64);

const LOAD_TOOL = /^(Skill|mcp__synaptome__get_capability)$/;

function insertSignal(sys: Sys, s: { capabilityId: string; kind: SignalKind; evidence: SignalEvidence; sessionId?: string | null; decisionId?: number | null; ref: string; detail?: string | null; ts: string }): boolean {
  return Number(sys.db.run('INSERT OR IGNORE INTO signals (capability_id, kind, evidence, session_id, decision_id, ref, detail, ts) VALUES (?,?,?,?,?,?,?,?)', s.capabilityId, s.kind, s.evidence, s.sessionId ?? null, s.decisionId ?? null, s.ref, s.detail ?? null, s.ts).changes) > 0;
}

/**
 * Turns host events stored since the last call into signals: every capability id in a prompt's offer, every load of a
 * Synaptome capability (by `get_capability` id, or by its `syn-<name>` project skill), every failed load. Skills that
 * are not Synaptome capabilities are ignored. Idempotent (each signal carries its host event id).
 */
export function deriveSignals(sys: Sys): { events: number; added: number } {
  const last = sys.db.get<{ last_id: number }>("SELECT last_id FROM signal_cursor WHERE source='host_events'")?.last_id ?? 0;
  const rows = sys.db.all<{ id: number; session_id: string; ts: string; event: string; tool: string | null; subject: string | null; decision_id: number | null; detail: string | null }>(
    'SELECT id, session_id, ts, event, tool, subject, decision_id, detail FROM host_events WHERE id > ? ORDER BY id LIMIT 5000',
    last,
  );
  if (!rows.length) return { events: 0, added: 0 };
  let bySkill: Map<string, string> | null = null;
  const resolve = (tool: string, subject: string): string | null => {
    if (tool === 'mcp__synaptome__get_capability') return sys.db.get<{ id: string }>('SELECT id FROM capabilities WHERE id = ?', subject)?.id ?? null;
    if (!subject.startsWith('syn-')) return null;
    bySkill ??= new Map(sys.db.all<{ id: string; name: string }>('SELECT id, name FROM capabilities').map((c) => [capabilitySkillName(c.name), c.id]));
    return bySkill.get(subject) ?? null;
  };
  let added = 0;
  sys.db.tx(() => {
    for (const r of rows) {
      if (r.event === 'prompt' && r.detail) {
        let offered: unknown = [];
        try {
          offered = JSON.parse(r.detail).offered ?? [];
        } catch {
          offered = [];
        }
        if (Array.isArray(offered)) for (const id of offered) if (typeof id === 'string' && insertSignal(sys, { capabilityId: id, kind: 'offered', evidence: 'host-event', sessionId: r.session_id, decisionId: r.decision_id, ref: `host:${r.id}:${id}`, ts: r.ts })) added++;
      } else if ((r.event === 'tool' || r.event === 'tool-failed') && r.subject && LOAD_TOOL.test(r.tool ?? '')) {
        const id = resolve(r.tool!, r.subject);
        if (id && insertSignal(sys, { capabilityId: id, kind: r.event === 'tool' ? 'loaded' : 'load-failed', evidence: 'host-event', sessionId: r.session_id, ref: `host:${r.id}:${id}`, ts: r.ts })) added++;
      }
    }
    sys.db.run("INSERT INTO signal_cursor (source, last_id) VALUES ('host_events', ?) ON CONFLICT(source) DO UPDATE SET last_id = excluded.last_id", rows[rows.length - 1].id);
  });
  return { events: rows.length, added };
}

/**
 * The capabilities a routing decision's verdict applies to: those OBSERVED loaded in the decision's session after it
 * was offered and before the next prompt. Offered but not loaded capabilities had no part in the outcome.
 */
export function loadedForDecision(sys: Sys, decisionId: number): { sessionId: string | null; capabilityIds: string[] } {
  deriveSignals(sys);
  const offer = sys.db.get<{ session_id: string; ts: string }>("SELECT session_id, ts FROM signals WHERE decision_id = ? AND kind = 'offered' ORDER BY id LIMIT 1", decisionId)
    ?? sys.db.get<{ session_id: string; ts: string }>("SELECT session_id, ts FROM host_events WHERE decision_id = ? AND event = 'prompt' ORDER BY id LIMIT 1", decisionId);
  if (!offer) return { sessionId: null, capabilityIds: [] };
  const next = sys.db.get<{ ts: string }>("SELECT ts FROM host_events WHERE session_id = ? AND event = 'prompt' AND ts > ? ORDER BY ts LIMIT 1", offer.session_id, offer.ts)?.ts ?? '9999';
  const ids = sys.db.all<{ capability_id: string }>("SELECT DISTINCT capability_id FROM signals WHERE session_id = ? AND kind = 'loaded' AND ts >= ? AND ts < ?", offer.session_id, offer.ts, next).map((r) => r.capability_id);
  return { sessionId: offer.session_id, capabilityIds: ids };
}

/**
 * A person's verdict, or a check's result, on a capability or on what a routing decision loaded. Never called by the
 * MCP server: the model cannot produce these.
 */
export function recordVerdict(
  sys: Sys,
  v: { capabilityId?: string; decisionId?: number; verdict: 'good' | 'bad'; evidence: 'user-verdict' | 'test-result'; detail?: string },
): { capabilityIds: string[]; note: string } {
  let ids: string[] = [];
  let sessionId: string | null = null;
  if (v.capabilityId) {
    if (!sys.db.get('SELECT 1 FROM capabilities WHERE id = ?', v.capabilityId)) throw new Error(`unknown capability ${v.capabilityId}`);
    ids = [v.capabilityId];
  } else if (v.decisionId != null) {
    ({ sessionId, capabilityIds: ids } = loadedForDecision(sys, v.decisionId));
  } else throw new Error('a verdict needs a capability or a decision');
  const ts = new Date().toISOString();
  const ref = `${v.evidence}:${crypto.randomUUID()}`;
  for (const id of ids) insertSignal(sys, { capabilityId: id, kind: v.verdict, evidence: v.evidence, sessionId, decisionId: v.decisionId ?? null, ref: `${ref}:${id}`, detail: v.detail ?? null, ts });
  emit(sys.db, 'signal.verdict', v.capabilityId ?? `decision:${v.decisionId}`, { verdict: v.verdict, evidence: v.evidence, capabilities: ids });
  return { capabilityIds: ids, note: ids.length ? `recorded for ${ids.join(', ')}` : 'nothing was loaded for this decision; the verdict credits no capability' };
}

export interface LearnedPrior {
  /** Added to the routing score; bounded to ±0.04. */
  adjust: number;
  /** Subtracted from confidence after repeated bad evidence (0 or 0.05). */
  confidencePenalty: number;
  offered: number;
  loaded: number;
  good: number;
  bad: number;
  reason: string;
}

/**
 * What ranking learns per capability: only from good/bad evidence (user verdicts, test results), smoothed toward
 * neutral, damped while evidence is thin (fewer than three verdicts move a score by half), and bounded so it can reorder
 * close candidates but never outweigh the match itself. A capability with no verdicts has no entry: never offered, or
 * offered and unused, is not a penalty. Eligibility (policy, security) is decided before this and is not touched.
 */
export function learnedPriors(sys: Sys): Map<string, LearnedPrior> {
  const out = new Map<string, LearnedPrior>();
  const rows = sys.db.all<{ capability_id: string; offered: number; loaded: number; good: number; bad: number }>(
    `SELECT capability_id,
       SUM(kind='offered') offered, SUM(kind='loaded') loaded,
       SUM(kind='good' AND evidence IN ('user-verdict','test-result')) good,
       SUM(kind='bad' AND evidence IN ('user-verdict','test-result')) bad
     FROM signals GROUP BY capability_id`,
  );
  for (const r of rows) {
    const n = r.good + r.bad;
    if (!n) continue;
    const rate = (r.good + 1) / (n + 2);
    let adjust = (rate - 0.5) * 0.08 * (n < 3 ? 0.5 : 1);
    adjust = Math.max(-0.04, Math.min(0.04, adjust));
    const confidencePenalty = r.bad >= 3 && rate < 0.34 ? 0.05 : 0;
    out.set(r.capability_id, {
      adjust: Number(adjust.toFixed(4)),
      confidencePenalty,
      offered: r.offered,
      loaded: r.loaded,
      good: r.good,
      bad: r.bad,
      reason: `learned ${adjust >= 0 ? '+' : ''}${adjust.toFixed(3)} from ${r.good} good and ${r.bad} bad (user verdicts and test results; offered ${r.offered}, loaded ${r.loaded})${confidencePenalty ? ', confidence lowered after repeated bad results' : ''}`,
    });
  }
  return out;
}
