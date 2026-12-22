import { type Sys, getCapability, tokenize } from '@synaptome/core';
import { classifyIntent, qualifierConflict } from './v2';
import { effectiveEligibility } from './index';

/**
 * The second opinion (D-080). The router selects only what it is sure of, so on unfamiliar tasks it often returns
 * nothing although a fitting capability is registered. The host's own model reads the task better than any word
 * statistics, is already running and costs nothing extra: it gets a short, clearly marked list of near matches with one
 * line each, and decides. Nothing on this list is recommended, and nothing on it is loaded unless the model asks.
 *
 * Ranking: full-text relevance with the name and tags weighted above the description and the body, plus how many
 * different words of the task a capability covers, so one repeated word cannot win.
 */
export interface NearMatch { capabilityId: string; name: string; description: string; covers: string[] }

const FILLER = new Set('add all also and any are can code create do does file files fix for from get give has have help how into its just like make me my need needs new not now of on one our out please project see set should show so some than that the their them then there these this to up us use using want was we what when where which will with work write you your'.split(' '));

export function nearMatches(sys: Sys, task: string, opts: { max?: number; exclude?: string[] } = {}): NearMatch[] {
  if (classifyIntent(task).kind !== 'substantive') return [];
  const max = opts.max ?? 5;
  // Every word the task says, in its order, none weighed by how rare it is in the registry: that was tried and halved the
  // list's recall, because the useful words ("api", "test", "typescript") are the common ones.
  const words = [...new Set(tokenize(task.replace(/[-_/]/g, ' ')))].filter((w) => w.length > 2 && !FILLER.has(w) && !/^\d+$/.test(w)).slice(0, 40);
  if (words.length < 2) return [];
  const match = words.map((w) => `"${w}"*`).join(' OR ');
  const rows = sys.db.all<{ id: string; score: number }>('SELECT c.id id, bm25(capabilities_fts, 0, 9, 3, 5, 0.6) score FROM capabilities_fts f JOIN capabilities c ON c.rowid = f.rowid WHERE capabilities_fts MATCH ? ORDER BY score LIMIT 80', match);
  const out: (NearMatch & { rank: number })[] = [];
  const names = new Set<string>();
  const skip = new Set(opts.exclude ?? []);
  for (const r of rows) {
    const c = skip.has(r.id) ? null : getCapability(sys, r.id);
    if (!c || !effectiveEligibility(sys, c).ok || qualifierConflict(c, task)) continue;
    const own = `${c.name} ${c.tags.join(' ')} ${c.description}`.toLowerCase();
    const covers = words.filter((w) => own.includes(w.length > 5 ? w.slice(0, -2) : w));
    if (covers.length < 2) continue;
    out.push({ capabilityId: c.id, name: c.name, description: c.description, covers, rank: -r.score * (0.6 + 0.4 * Math.min(1, covers.length / 5)) });
  }
  return out.sort((a, b) => b.rank - a.rank).filter((x) => !names.has(x.name) && names.add(x.name)).slice(0, max).map(({ rank: _, ...x }) => x);
}
