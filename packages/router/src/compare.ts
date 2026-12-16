import { type Sys, TRUST, emit, tokenize, transitionCapability } from '@synaptome/core';

/* =====================================================================
 * Comparison of overlapping capabilities and supersede suggestions (plan NG M10). Overlap is found from the
 * capabilities themselves (same domain and similar purpose, or the same name from different publishers); a
 * comparison puts side by side what is known about each; a suggestion is made only when one side is clearly better
 * and worse on nothing, and only a person applies it (`supersede`).
 * ===================================================================== */

const OUT = new Set(['blocked', 'rejected', 'deprecated']);
const normName = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '');
// Variants of one skill for different languages or runtimes complement each other (azure-cosmos-py, azure-cosmos-rust).
const LANG: Record<string, string> = { py: 'python', python: 'python', ts: 'typescript', typescript: 'typescript', js: 'javascript', javascript: 'javascript', node: 'javascript', nodejs: 'javascript', java: 'java', dotnet: 'dotnet', net: 'dotnet', csharp: 'dotnet', cs: 'dotnet', rust: 'rust', rs: 'rust', go: 'go', golang: 'go', ruby: 'ruby', rb: 'ruby', php: 'php', kotlin: 'kotlin', kt: 'kotlin', swift: 'swift', cpp: 'cpp', scala: 'scala', elixir: 'elixir', dart: 'dart' };
const languages = (name: string) => [...new Set(name.toLowerCase().split(/[^a-z0-9#+]+/).map((t) => LANG[t]).filter(Boolean))].sort().join(',');
/** Different target languages named: these are variants, not substitutes. */
const languageVariants = (x: string, y: string) => {
  const lx = languages(x);
  const ly = languages(y);
  return lx !== ly && (lx !== '' || ly !== '') ? `${lx || 'unspecified'} / ${ly || 'unspecified'}` : null;
};
const trustRank = (t: string) => {
  const i = (TRUST as readonly string[]).indexOf(t);
  return i < 0 ? TRUST.length : i;
};
const tierRank = (t: string) => ({ A: 0, B: 1, C: 2 })[t as 'A' | 'B' | 'C'] ?? 3;

export interface OverlapPair {
  a: string;
  b: string;
  similarity: number;
  sameName: boolean;
}

/** Pairs of live capabilities that serve the same purpose: same domain and similar name and description, or the same name. */
export function overlappingPairs(sys: Sys, opts: { minSimilarity?: number; limit?: number } = {}): OverlapPair[] {
  const min = opts.minSimilarity ?? 0.5;
  const caps = sys.db
    .all<{ id: string; name: string; description: string; domain: string | null; status: string }>('SELECT id, name, description, domain, status FROM capabilities')
    .filter((c) => !OUT.has(c.status))
    .map((c) => ({ ...c, n: normName(c.name), toks: new Set(tokenize(`${c.name} ${c.description}`)) }));
  const byDomain = new Map<string, typeof caps>();
  for (const c of caps) byDomain.set(c.domain ?? 'general', [...(byDomain.get(c.domain ?? 'general') ?? []), c]);
  const pairs = new Map<string, OverlapPair>();
  const add = (x: (typeof caps)[number], y: (typeof caps)[number], similarity: number, sameName: boolean) => {
    const [a, b] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
    const prev = pairs.get(`${a}\n${b}`);
    if (!prev || prev.similarity < similarity) pairs.set(`${a}\n${b}`, { a, b, similarity: Number(similarity.toFixed(3)), sameName: sameName || !!prev?.sameName });
  };
  // The same name from different publishers, whatever the domain.
  const byName = new Map<string, typeof caps>();
  for (const c of caps) if (c.n) byName.set(c.n, [...(byName.get(c.n) ?? []), c]);
  for (const group of byName.values()) for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) add(group[i], group[j], jaccard(group[i].toks, group[j].toks), true);
  // Similar purpose within a domain.
  for (const group of byDomain.values())
    for (let i = 0; i < group.length; i++)
      for (let j = i + 1; j < group.length; j++) {
        const s = jaccard(group[i].toks, group[j].toks);
        if (s >= min && !languageVariants(group[i].name, group[j].name)) add(group[i], group[j], s, group[i].n === group[j].n);
      }
  return [...pairs.values()].sort((x, y) => Number(y.sameName) - Number(x.sameName) || y.similarity - x.similarity).slice(0, opts.limit ?? 100);
}

function jaccard(x: Set<string>, y: Set<string>): number {
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter++;
  return inter / (x.size + y.size - inter);
}

export interface ComparisonSide {
  id: string;
  name: string;
  publisher: string;
  status: string;
  trust: string;
  tier: string;
  quality: number | null;
  contextTokens: number | null;
  upstream: { status: string; publishedAt: string | null } | null;
  evaluations: { runs: number; passed: number; last: string | null };
  signals: { offered: number; loaded: number; good: number; bad: number };
}

export interface Comparison {
  a: ComparisonSide;
  b: ComparisonSide;
  similarity: number;
  sameName: boolean;
  /** Routing decisions that selected both. */
  coSelected: number;
  differences: string[];
  suggestion: { supersede: string; by: string; reasons: string[]; command: string } | null;
  note: string;
}

function side(sys: Sys, id: string): ComparisonSide {
  const c = sys.db.get<any>('SELECT id, name, publisher, status, trust, tier, quality, context_cost, candidate_id FROM capabilities WHERE id = ?', id);
  if (!c) throw new Error(`unknown capability ${id}`);
  const cand = c.candidate_id ? sys.db.get<{ upstream_status: string; published_at: string | null }>('SELECT upstream_status, published_at FROM candidates WHERE id = ?', c.candidate_id) : null;
  const ev = sys.db.get<{ runs: number; passed: number; last: string | null }>("SELECT COUNT(*) runs, SUM(status = 'passed') passed, MAX(created_at) last FROM eval_runs WHERE subject_id = ?", id)!;
  const sg = sys.db.get<{ offered: number; loaded: number; good: number; bad: number }>(
    "SELECT SUM(kind='offered') offered, SUM(kind='loaded') loaded, SUM(kind='good' AND evidence IN ('user-verdict','test-result')) good, SUM(kind='bad' AND evidence IN ('user-verdict','test-result')) bad FROM signals WHERE capability_id = ?",
    id,
  )!;
  return {
    id,
    name: c.name,
    publisher: c.publisher ?? '',
    status: c.status,
    trust: c.trust,
    tier: c.tier,
    quality: c.quality,
    contextTokens: c.context_cost,
    upstream: cand ? { status: cand.upstream_status, publishedAt: cand.published_at } : null,
    evaluations: { runs: ev.runs, passed: ev.passed ?? 0, last: ev.last },
    signals: { offered: sg.offered ?? 0, loaded: sg.loaded ?? 0, good: sg.good ?? 0, bad: sg.bad ?? 0 },
  };
}

const rate = (s: ComparisonSide['signals']) => (s.good + 1) / (s.good + s.bad + 2);
const enoughVerdicts = (s: ComparisonSide['signals']) => s.good + s.bad >= 3;

/** Why `w` should replace `l`, or null when `w` is not clearly better or is worse on something. */
function dominance(w: ComparisonSide, l: ComparisonSide): string[] | null {
  if (OUT.has(l.status) || OUT.has(w.status)) return null;
  const worse = trustRank(w.trust) > trustRank(l.trust) || tierRank(w.tier) > tierRank(l.tier) || (enoughVerdicts(w.signals) && enoughVerdicts(l.signals) && rate(w.signals) < rate(l.signals)) || (w.upstream && w.upstream.status !== 'active');
  if (worse) return null;
  const reasons: string[] = [];
  if (l.upstream && l.upstream.status !== 'active' && (!w.upstream || w.upstream.status === 'active')) reasons.push(`${l.id} is ${l.upstream.status} upstream`);
  if (trustRank(w.trust) < trustRank(l.trust)) reasons.push(`trust ${w.trust} over ${l.trust}`);
  if (tierRank(w.tier) < tierRank(l.tier)) reasons.push(`security tier ${w.tier} over ${l.tier}`);
  if (enoughVerdicts(w.signals) && enoughVerdicts(l.signals) && rate(w.signals) - rate(l.signals) >= 0.3) reasons.push(`verdicts ${w.signals.good}/${w.signals.good + w.signals.bad} good against ${l.signals.good}/${l.signals.good + l.signals.bad}`);
  return reasons.length ? reasons : null;
}

/** Puts two capabilities side by side and says whether one should replace the other. Recorded in `comparisons`. */
export function compareCapabilities(sys: Sys, x: string, y: string): Comparison {
  const [ida, idb] = x < y ? [x, y] : [y, x];
  const a = side(sys, ida);
  const b = side(sys, idb);
  const ca = sys.db.get<{ name: string; description: string }>('SELECT name, description FROM capabilities WHERE id = ?', ida)!;
  const cb = sys.db.get<{ name: string; description: string }>('SELECT name, description FROM capabilities WHERE id = ?', idb)!;
  const similarity = Number(jaccard(new Set(tokenize(`${ca.name} ${ca.description}`)), new Set(tokenize(`${cb.name} ${cb.description}`))).toFixed(3));
  const sameName = normName(ca.name) === normName(cb.name);
  const coSelected = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM route_decisions WHERE selected LIKE ? AND selected LIKE ?', `%"${ida}"%`, `%"${idb}"%`)!.n;
  const differences: string[] = [];
  const diff = (label: string, va: unknown, vb: unknown) => va !== vb && differences.push(`${label}: ${va ?? '—'} / ${vb ?? '—'}`);
  diff('publisher', a.publisher, b.publisher);
  diff('status', a.status, b.status);
  diff('trust', a.trust, b.trust);
  diff('tier', a.tier, b.tier);
  diff('quality', a.quality, b.quality);
  diff('context tokens', a.contextTokens, b.contextTokens);
  diff('upstream', a.upstream?.status, b.upstream?.status);
  diff('evaluations passed', `${a.evaluations.passed}/${a.evaluations.runs}`, `${b.evaluations.passed}/${b.evaluations.runs}`);
  diff('verdicts good/bad', `${a.signals.good}/${a.signals.bad}`, `${b.signals.good}/${b.signals.bad}`);
  diff('loaded', a.signals.loaded, b.signals.loaded);
  // A shared name with little shared description is often a different skill under a common name: compared, never suggested.
  const variants = languageVariants(ca.name, cb.name);
  const overlap = !variants && ((sameName && similarity >= 0.25) || similarity >= 0.5);
  const aWins = overlap ? dominance(a, b) : null;
  const bWins = overlap ? dominance(b, a) : null;
  const suggestion = aWins && !bWins ? { supersede: idb, by: ida, reasons: aWins, command: `synaptome supersede ${idb} --by ${ida}` } : bWins && !aWins ? { supersede: ida, by: idb, reasons: bWins, command: `synaptome supersede ${ida} --by ${idb}` } : null;
  const note = variants
    ? `variants for different languages (${variants}): they complement each other; both stay`
    : !overlap
    ? sameName
      ? `same name but little shared description (similarity ${similarity}): possibly different skills; compare them by hand`
      : 'these do not overlap (different purpose): both stay'
    : suggestion
      ? `${suggestion.by} is better on ${suggestion.reasons.join('; ')} and worse on nothing recorded`
      : 'no clear winner on trust, security, upstream status or verdicts: both stay (quality scores and context size alone do not decide)';
  const record: Comparison = { a, b, similarity, sameName, coSelected, differences, suggestion, note };
  sys.db.run('INSERT INTO comparisons (a, b, computed_at, similarity, record, suggestion) VALUES (?,?,?,?,?,?) ON CONFLICT(a, b) DO UPDATE SET computed_at = excluded.computed_at, similarity = excluded.similarity, record = excluded.record, suggestion = excluded.suggestion', ida, idb, new Date().toISOString(), similarity, JSON.stringify(record), suggestion ? JSON.stringify(suggestion) : null);
  return record;
}

/** A person's decision: `oldId` leaves routing (deprecated, kept on record) because `newId` replaces it. */
export function supersede(sys: Sys, oldId: string, newId: string, opts: { reason?: string; by?: string } = {}) {
  if (oldId === newId) throw new Error('a capability cannot supersede itself');
  const n = sys.db.get<{ status: string }>('SELECT status FROM capabilities WHERE id = ?', newId);
  if (!n) throw new Error(`unknown capability ${newId}`);
  if (OUT.has(n.status)) throw new Error(`${newId} is ${n.status}; it cannot replace another capability`);
  const t = transitionCapability(sys, oldId, 'deprecated', { reason: opts.reason?.trim() || `superseded by ${newId}`, by: opts.by ?? 'person', payload: { supersededBy: newId } });
  emit(sys.db, 'capability.superseded', oldId, { by: newId });
  return t;
}
