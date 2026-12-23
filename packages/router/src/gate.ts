import type { RouteDecision, Sys } from '@synaptome/core';

const FAILED_MEANING = 'meaning check:';
export const droppedByMeaning = (d: { excluded: { capabilityId: string; reason: string }[] }): string[] => d.excluded.filter((x) => x.reason.startsWith(FAILED_MEANING)).map((x) => x.capabilityId);

export const packVector = (v: ArrayLike<number>) => Buffer.from(new Float32Array(Array.from(v)).buffer);
export const unpackVector = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export function similarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface GateResult {
  decision: RouteDecision;
  similarities: Record<string, number | null>;
  dropped: string[];
}

export function similarityGate(sys: Sys, d: RouteDecision, taskVector: ArrayLike<number>, opts: { model: string; minSimilarity: number }): GateResult {
  const similarities: Record<string, number | null> = {};
  const kept: RouteDecision['selected'] = [];
  const excluded = [...d.excluded];
  const dropped: string[] = [];
  for (const s of d.selected) {
    const row = sys.db.get<{ vector: Uint8Array }>('SELECT vector FROM capability_embeddings WHERE capability_id = ? AND model = ?', s.capabilityId, opts.model);
    if (!row) {
      similarities[s.capabilityId] = null;
      kept.push({ ...s, reasons: [...(s.reasons ?? []), 'meaning check skipped: not indexed yet'] });
      continue;
    }
    const sim = Number(similarity(taskVector, unpackVector(row.vector)).toFixed(3));
    similarities[s.capabilityId] = sim;
    if (sim < opts.minSimilarity) {
      dropped.push(s.capabilityId);
      excluded.unshift({ capabilityId: s.capabilityId, name: s.name, reason: `${FAILED_MEANING} similarity ${sim} is below ${opts.minSimilarity} (matched on words, not on what the task is about)` });
      continue;
    }
    kept.push({ ...s, reasons: [...(s.reasons ?? []), `meaning check: similarity ${sim}`] });
  }
  const planIds = new Set(kept.map((s) => s.capabilityId));
  const plan = d.plan.map((p) => ({ ...p, capabilityIds: p.capabilityIds.filter((id) => planIds.has(id)) })).filter((p) => p.capabilityIds.length).map((p, i) => ({ ...p, step: i + 1 }));
  return { decision: { ...d, selected: kept, excluded, plan, metrics: { ...d.metrics, gate: { model: opts.model, minSimilarity: opts.minSimilarity, similarities, dropped } } as RouteDecision['metrics'] }, similarities, dropped };
}
