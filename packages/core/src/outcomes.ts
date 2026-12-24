import { type Sys, emit, j, nowIso, pj } from './db';

export function observeOutcome(sys: Sys, sessionId: string, eventId: number): void {
  const prompt = "SELECT id, decision_id decision FROM host_events WHERE session_id = ? AND event = 'prompt' AND decision_id IS NOT NULL";
  const asked = sys.db.get<{ id: number; decision: number }>(`${prompt} AND id < ? ORDER BY id DESC LIMIT 1`, sessionId, eventId);
  const row = asked && sys.db.get<{ analysis: string }>('SELECT analysis FROM route_decisions WHERE id = ?', asked.decision);
  if (!row) return;
  const analysis = pj<any>(row.analysis, {});
  if (analysis.outcome && analysis.outcome.evidence !== 'observed') return;
  const next = sys.db.get<{ id: number }>(`${prompt} AND id > ? ORDER BY id LIMIT 1`, sessionId, asked.id)?.id ?? Number.MAX_SAFE_INTEGER;
  const last = new Map<string, boolean>();
  let passed = true;
  for (const check of sys.db.all<{ subject: string; detail: string }>("SELECT subject, detail FROM host_events WHERE session_id = ? AND event = 'check' AND id > ? AND id < ? ORDER BY id", sessionId, asked.id, next)) {
    passed = pj<any>(check.detail, {}).reason === 'passed';
    for (const kind of check.subject.split('+')) last.set(kind, passed);
  }
  if (!last.size) return;
  const value = !passed ? 'failed' : [...last.values()].every(Boolean) ? 'success' : 'partial';
  const detail = [...last].map(([kind, ok]) => `${kind} ${ok ? 'passed' : 'failed'}`).join(', ');
  if (analysis.outcome?.value === value && analysis.outcome.detail === detail) return;
  const at = nowIso();
  const activations = Number(sys.db.run('UPDATE activations SET outcome = ?, outcome_detail = ?, outcome_at = ? WHERE decision_id = ?', value, detail, at, asked.decision).changes);
  sys.db.run('UPDATE route_decisions SET analysis = ? WHERE id = ?', j({ ...analysis, outcome: { value, detail, at, activations, evidence: 'observed' } }), asked.decision);
  emit(sys.db, 'route.outcome', String(asked.decision), { outcome: value, activations, provenance: 'OBSERVED' });
}
