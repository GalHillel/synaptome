import type { Sys } from './db';
import { sha256, slug } from './db';
import { observeOutcome } from './outcomes';

export type SignalKind = 'offered' | 'loaded' | 'load-failed' | 'good' | 'bad';
export type SignalEvidence = 'host-event' | 'user-verdict' | 'test-result';

const shortened = (name: string, tag: string) => `syn-${name.slice(0, 49)}-${sha256(tag).slice(0, 10)}`;

export function capabilitySkillName(capabilityName: string, sharedBy?: string): string {
  const name = slug(capabilityName);
  if (sharedBy) return shortened(name, sharedBy);
  return name.length <= 60 ? `syn-${name}` : shortened(name, capabilityName);
}

const LOAD_TOOL = /^(Skill|mcp__synaptome__get_capability)$/;

export function insertSignal(sys: Sys, s: { capabilityId: string; kind: SignalKind; evidence: SignalEvidence; sessionId?: string | null; decisionId?: number | null; ref: string; detail?: string | null; ts: string }): boolean {
  return Number(sys.db.run('INSERT OR IGNORE INTO signals (capability_id, kind, evidence, session_id, decision_id, ref, detail, ts) VALUES (?,?,?,?,?,?,?,?)', s.capabilityId, s.kind, s.evidence, s.sessionId ?? null, s.decisionId ?? null, s.ref, s.detail ?? null, s.ts).changes) > 0;
}

const BATCH = 5000;

export function deriveSignals(sys: Sys): { events: number; added: number } {
  const total = { events: 0, added: 0 };
  for (;;) {
    const batch = deriveBatch(sys);
    total.events += batch.events;
    total.added += batch.added;
    if (batch.events < BATCH) return total;
  }
}

function deriveBatch(sys: Sys): { events: number; added: number } {
  const last = sys.db.get<{ last_id: number }>("SELECT last_id FROM signal_cursor WHERE source='host_events'")?.last_id ?? 0;
  const rows = sys.db.all<{ id: number; session_id: string; ts: string; event: string; tool: string | null; subject: string | null; decision_id: number | null; detail: string | null }>(
    'SELECT id, session_id, ts, event, tool, subject, decision_id, detail FROM host_events WHERE id > ? ORDER BY id LIMIT ?',
    last, BATCH,
  );
  if (!rows.length) return { events: 0, added: 0 };
  let bySkill: Map<string, { id: string; status: string }[]> | null = null;
  const resolve = (session: string, tool: string, subject: string): string | null => {
    if (tool === 'mcp__synaptome__get_capability') return sys.db.get<{ id: string }>('SELECT id FROM capabilities WHERE id = ?', subject)?.id ?? null;
    if (!subject.startsWith('syn-')) return null;
    if (!bySkill) {
      bySkill = new Map();
      for (const c of sys.db.all<{ id: string; name: string; status: string }>('SELECT id, name, status FROM capabilities')) {
        for (const name of [capabilitySkillName(c.name), capabilitySkillName(c.name, c.id)]) bySkill.set(name, [...(bySkill.get(name) ?? []), c]);
      }
    }
    const named = bySkill.get(subject) ?? [];
    if (named.length < 2) return named[0]?.id ?? null;
    const offered = sys.db.get<{ id: string }>(`SELECT capability_id id FROM signals WHERE session_id = ? AND kind = 'offered' AND capability_id IN (${named.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`, session, ...named.map((c) => c.id));
    const approved = named.filter((c) => c.status === 'approved');
    return offered?.id ?? (approved.length === 1 ? approved[0].id : null);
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
        const id = resolve(r.session_id, r.tool!, r.subject);
        if (id && insertSignal(sys, { capabilityId: id, kind: r.event === 'tool' ? 'loaded' : 'load-failed', evidence: 'host-event', sessionId: r.session_id, ref: `host:${r.id}:${id}`, ts: r.ts })) added++;
      } else if (r.event === 'check' && r.subject) observeOutcome(sys, r.session_id, r.id);
    }
    sys.db.run("INSERT INTO signal_cursor (source, last_id) VALUES ('host_events', ?) ON CONFLICT(source) DO UPDATE SET last_id = excluded.last_id", rows[rows.length - 1].id);
  });
  return { events: rows.length, added };
}

export interface LearnedPrior {
  adjust: number;
  confidencePenalty: number;
  offered: number;
  loaded: number;
  good: number;
  bad: number;
  reason: string;
}

export function learnedPriors(sys: Sys): Map<string, LearnedPrior> {
  const out = new Map<string, LearnedPrior>();
  const rows = sys.db.all<{ capability_id: string; offered: number; loaded: number; good: number; bad: number }>(
    `SELECT v.capability_id, v.good, v.bad,
       (SELECT COUNT(*) FROM signals s WHERE s.capability_id = v.capability_id AND s.kind = 'offered') offered,
       (SELECT COUNT(*) FROM signals s WHERE s.capability_id = v.capability_id AND s.kind = 'loaded') loaded
     FROM (
       SELECT capability_id, SUM(kind = 'good') good, SUM(kind = 'bad') bad FROM signals
       WHERE kind IN ('good','bad') AND evidence IN ('user-verdict','test-result') GROUP BY capability_id
     ) v`,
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
