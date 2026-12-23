import { type Sys, ftsQuery } from '@synaptome/core';

interface Weights {
  rarity(term: string): number;
  exactRarity(term: string): number;
}

const MATCH_ORDER = 'bm25(capabilities_fts, 0.0, 8.0, 4.0, 6.0, 1.0), c.id';

export function eligibleWhere(sys: Sys, assumed: Iterable<string> = []): { sql: string; params: string[] } {
  const { mode, approvedOnly } = sys.settings().autonomy;
  const approvedAlone = (mode === 'autonomous' || mode === 'extended') && approvedOnly;
  const installed = approvedAlone ? '' : " OR (c.origin = 'host-inventory' AND c.status NOT IN ('blocked', 'rejected', 'deprecated'))";
  return { sql: `(c.status = 'approved'${installed} OR c.id IN (SELECT value FROM json_each(?)))`, params: [JSON.stringify([...assumed])] };
}

export function candidates(sys: Sys, assumed?: Iterable<string>) {
  const { sql, params } = eligibleWhere(sys, assumed);
  const source = 'capabilities_fts CROSS JOIN capabilities c ON c.rowid = capabilities_fts.rowid WHERE capabilities_fts MATCH ?';
  const total = sys.db.get<{ n: number }>(`SELECT COUNT(*) n FROM capabilities c WHERE ${sql}`, ...params)!.n;
  const counts = new Map<string, number>();
  const count = (term: string, suffix: string) => {
    const match = `{name description tags} : "${term.replace(/"/g, '')}"${suffix}`;
    if (!counts.has(match)) counts.set(match, sys.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${source} AND ${sql}`, match, ...params)!.n);
    return counts.get(match)!;
  };
  const weights = (added: number): Weights => {
    const size = total + added;
    const weigh = (df: number, unknown: number) => (df === 0 ? unknown : Math.min(1, Math.log(1 + size / (1 + df)) / (Math.log(1 + size) || 1)));
    return {
      rarity: (term) => weigh(count(term, '*') + added, 0),
      exactRarity: (term) => weigh(count(term, '') + added, 1),
    };
  };
  const search = (terms: string[], limit: number, where: string, values: string[]) => {
    const match = ftsQuery(terms.join(' '));
    return match ? sys.db.all<{ id: string }>(`SELECT c.id FROM ${source} AND ${where} ORDER BY ${MATCH_ORDER} LIMIT ?`, match, ...values, limit).map((r) => r.id) : [];
  };
  return {
    usable: weights(0),
    ifApproved: weights(1),
    search: (terms: string[], limit: number) => search(terms, limit, sql, params),
    searchOthers: (terms: string[], limit: number) => search(terms, limit, `NOT ${sql}`, params),
  };
}
