import crypto from 'node:crypto';
import type { Sys } from './db';
import { emit } from './db';
import { collectHostEvents } from './host-events';
import { deriveSignals, insertSignal } from './signals';

export function loadedForDecision(sys: Sys, decisionId: number): { sessionId: string | null; capabilityIds: string[] } {
  collectHostEvents(sys);
  deriveSignals(sys);
  const served = sys.db.all<{ capability_id: string }>('SELECT DISTINCT capability_id FROM activations WHERE decision_id = ?', decisionId).map((r) => r.capability_id);
  const offer = sys.db.get<{ session_id: string; ts: string }>("SELECT session_id, ts FROM signals WHERE decision_id = ? AND kind = 'offered' ORDER BY id LIMIT 1", decisionId)
    ?? sys.db.get<{ session_id: string; ts: string }>("SELECT session_id, ts FROM host_events WHERE decision_id = ? AND event = 'prompt' ORDER BY id LIMIT 1", decisionId);
  if (!offer) return { sessionId: null, capabilityIds: served };
  const next = sys.db.get<{ ts: string }>("SELECT ts FROM host_events WHERE session_id = ? AND event = 'prompt' AND ts > ? ORDER BY ts LIMIT 1", offer.session_id, offer.ts)?.ts ?? '9999';
  const ids = sys.db.all<{ capability_id: string }>("SELECT capability_id FROM signals WHERE session_id = ? AND kind IN ('loaded', 'load-failed') AND ts >= ? AND ts < ? GROUP BY capability_id HAVING SUM(kind = 'loaded') > SUM(kind = 'load-failed') ORDER BY MIN(id)", offer.session_id, offer.ts, next).map((r) => r.capability_id);
  return { sessionId: offer.session_id, capabilityIds: [...new Set([...ids, ...served])] };
}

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
    if (!ids.length && !sessionId && !sys.db.get('SELECT 1 FROM route_decisions WHERE id = ?', v.decisionId)) throw new Error(`unknown decision ${v.decisionId}`);
  } else throw new Error('a verdict needs a capability or a decision');
  const ts = new Date().toISOString();
  const ref = `${v.evidence}:${crypto.randomUUID()}`;
  for (const id of ids) insertSignal(sys, { capabilityId: id, kind: v.verdict, evidence: v.evidence, sessionId, decisionId: v.decisionId ?? null, ref: `${ref}:${id}`, detail: v.detail ?? null, ts });
  emit(sys.db, 'signal.verdict', v.capabilityId ?? `decision:${v.decisionId}`, { verdict: v.verdict, evidence: v.evidence, capabilities: ids });
  return { capabilityIds: ids, note: ids.length ? `recorded for ${ids.join(', ')}` : 'nothing was loaded for this decision; the verdict credits no capability' };
}
