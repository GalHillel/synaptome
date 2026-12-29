import { type Sys, ftsQuery } from '@synaptome/core';

interface Weights {
  rarity(term: string): number;
  exactRarity(term: string): number;
}

const MOST_WORDS = 200;
const CLOSENESS = 'bm25(capabilities_fts, 0.0, 8.0, 4.0, 6.0, 1.0)';

export function eligibleWhere(sys: Sys, assumed: Iterable<string> = []): { sql: string; params: string[] } {
  const { mode, approvedOnly } = sys.settings().autonomy;
  const approvedAlone = (mode === 'autonomous' || mode === 'extended') && approvedOnly;
  const installed = approvedAlone ? '' : " OR (c.origin = 'host-inventory' AND c.status NOT IN ('blocked', 'rejected', 'deprecated'))";
  const ids = [...assumed];
  const also = ids.length ? ' OR c.id IN (SELECT value FROM json_each(?))' : '';
  return { sql: `(c.status = 'approved'${installed}${also})`, params: ids.length ? [JSON.stringify(ids)] : [] };
}

export function closestByWords(sys: Sys, terms: string[], limit: number): { capabilityId: string; score: number }[] {
  const match = terms.slice(0, MOST_WORDS).map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
  const { sql, params } = eligibleWhere(sys);
  return match ? sys.db.all<{ capabilityId: string; score: number }>(`SELECT c.id capabilityId, -${CLOSENESS} score FROM capabilities_fts CROSS JOIN capabilities c ON c.rowid = capabilities_fts.rowid WHERE capabilities_fts MATCH ? AND ${sql} ORDER BY score DESC, c.id LIMIT ?`, match, ...params, limit) : [];
}

export function sharingWords(sys: Sys, terms: string[], limit: number): { capabilityId: string; score: number }[] {
  const { sql, params } = eligibleWhere(sys);
  const matches = JSON.stringify(terms.slice(0, MOST_WORDS).map((t) => `{name description tags} : "${t.replace(/"/g, '')}"`));
  return sys.db.all<{ capabilityId: string; score: number }>(`SELECT c.id capabilityId, COUNT(*) score FROM json_each(?) t CROSS JOIN capabilities_fts CROSS JOIN capabilities c ON c.rowid = capabilities_fts.rowid WHERE capabilities_fts MATCH t.value AND ${sql} GROUP BY c.id ORDER BY score DESC, c.id LIMIT ?`, matches, ...params, limit);
}

export function candidates(sys: Sys, assumed?: Iterable<string>) {
  const { sql, params } = eligibleWhere(sys, assumed);
  const { total, others } = sys.db.get<{ total: number; others: number }>(`SELECT COUNT(*) FILTER (WHERE ${sql}) total, COUNT(*) FILTER (WHERE NOT ${sql}) others FROM capabilities c`, ...params, ...params)!;
  const unusable = others ? `(SELECT c.rowid FROM capabilities c WHERE NOT ${sql})` : '()';
  const values = others ? params : [];
  const source = 'capabilities_fts WHERE capabilities_fts MATCH ? AND +rowid';
  const counts = new Map<string, number>();
  const count = (term: string, suffix: string) => {
    const match = `{name description tags} : "${term.replace(/"/g, '')}"${suffix}`;
    if (!counts.has(match)) counts.set(match, sys.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${source} NOT IN ${unusable}`, match, ...values)!.n);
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
  const search = (terms: string[], limit: number, kind: 'IN' | 'NOT IN') => {
    const match = ftsQuery(terms.join(' '));
    return match ? sys.db.all<{ id: string }>(`SELECT c.id FROM (SELECT rowid at, ${CLOSENESS} score FROM ${source} ${kind} ${unusable} ORDER BY score LIMIT ?) f CROSS JOIN capabilities c ON c.rowid = f.at ORDER BY f.score, c.id`, match, ...values, limit).map((r) => r.id) : [];
  };
  return {
    usable: weights(0),
    ifApproved: weights(1),
    search: (terms: string[], limit: number) => search(terms, limit, 'NOT IN'),
    searchOthers: (terms: string[], limit: number) => search(terms, limit, 'IN'),
  };
}
