import { type Sys, getCapability, tokenize } from '@synaptome/core';
import { readRequest } from '@synaptome/language';
import { classifyIntent, excerpt, ownWords, qualifierConflict } from './v2';
import { eligibleWhere } from './candidates';

export interface NearMatch { capabilityId: string; name: string; description: string; covers: string[] }

const FILLER = new Set('add all also and any are can code create do does file files fix for from get give has have help how into its just like make me my need needs new not now of on one our out please project see set should show so some than that the their them then there these this to up us use using want was we what when where which will with work write you your'.split(' '));

export function nearMatches(sys: Sys, request: string, opts: { max?: number; exclude?: string[]; minShared?: number } = {}): NearMatch[] {
  const { text: task, translated } = readRequest(excerpt(request));
  const enough = Math.max(1, (opts.minShared ?? 2) - (translated.length ? 1 : 0));
  if (classifyIntent(task).kind !== 'substantive') return [];
  const max = opts.max ?? 5;
  const words = [...new Set([...(translated.length ? ownWords(request, 20) : []), ...tokenize(task.replace(/[-_/]/g, ' '))])].filter((w) => w.length > 2 && !FILLER.has(w) && !/^\d+$/.test(w)).slice(0, 40);
  if (words.length < 2) return [];
  const match = words.map((w) => `"${w}"*`).join(' OR ');
  const usable = eligibleWhere(sys);
  const rows = sys.db.all<{ id: string; score: number }>(`SELECT c.id id, bm25(capabilities_fts, 0, 9, 3, 5, 0.6) score FROM capabilities_fts f CROSS JOIN capabilities c ON c.rowid = f.rowid WHERE capabilities_fts MATCH ? AND ${usable.sql} ORDER BY score, c.id LIMIT 80`, match, ...usable.params);
  const out: (NearMatch & { rank: number })[] = [];
  const names = new Set<string>();
  const skip = new Set(opts.exclude ?? []);
  for (const r of rows) {
    const c = skip.has(r.id) ? null : getCapability(sys, r.id);
    if (!c || qualifierConflict(c, task)) continue;
    const own = `${c.name} ${c.tags.join(' ')} ${c.description}`.toLowerCase();
    const covers = words.filter((w) => own.includes(w.length > 5 ? w.slice(0, -2) : w));
    const named = `${c.name} ${c.tags.join(' ')}`.toLowerCase();
    if (covers.length < enough || (covers.length === 1 && !named.includes(covers[0].slice(0, 6)))) continue;
    out.push({ capabilityId: c.id, name: c.name, description: c.description, covers, rank: -r.score * (0.6 + 0.4 * Math.min(1, covers.length / 5)) });
  }
  return out.sort((a, b) => b.rank - a.rank).filter((x) => !names.has(x.name) && names.add(x.name)).slice(0, max).map(({ rank: _, ...x }) => x);
}
