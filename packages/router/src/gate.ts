import type { RouteDecision, Sys } from '@synaptome/core';

/**
 * Similarity gate (plan NG, M2, D-039). The lexical router finds candidates by words; this drops a selection whose
 * meaning is not close to the task's. Measured on 36 development tasks with all-MiniLM-L6-v2 at 0.35: tasks with any
 * wrong selection 9 → 2, tasks needing nothing that still got a selection 3/4 → 1/4, right selections 11 → 8.
 * Pure: the caller supplies the task's vector; capability vectors come from `capability_embeddings`. A selection with
 * no stored vector is kept (the gate fails open, and says so), so a partly indexed registry never loses selections.
 */

/** Packs a float vector for storage. */
export const packVector = (v: ArrayLike<number>) => Buffer.from(new Float32Array(Array.from(v)).buffer);
/** Unpacks a stored vector. */
export const unpackVector = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/** Cosine similarity of two vectors (normalised or not). */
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
  /** Per selected capability: its similarity, or null when it had no stored vector. */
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
      excluded.unshift({ capabilityId: s.capabilityId, name: s.name, reason: `meaning check: similarity ${sim} is below ${opts.minSimilarity} (matched on words, not on what the task is about)` });
      continue;
    }
    kept.push({ ...s, reasons: [...(s.reasons ?? []), `meaning check: similarity ${sim}`] });
  }
  const planIds = new Set(kept.map((s) => s.capabilityId));
  const plan = d.plan.map((p) => ({ ...p, capabilityIds: p.capabilityIds.filter((id) => planIds.has(id)) })).filter((p) => p.capabilityIds.length).map((p, i) => ({ ...p, step: i + 1 }));
  return { decision: { ...d, selected: kept, excluded, plan, metrics: { ...d.metrics, gate: { model: opts.model, minSimilarity: opts.minSimilarity, similarities, dropped } } as RouteDecision['metrics'] }, similarities, dropped };
}
