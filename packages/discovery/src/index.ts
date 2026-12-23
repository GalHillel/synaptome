import {
  type CandidateDraft, type CandidateRow, type DiscoveryConnector, KINDS, type Settings, type Sys,
  emit, getCandidate, j, jaccard, linkedRepo, mapCandidate, notify, nowIso, pj, processAlive, shortHash, tokenize,
} from '@synaptome/core';
import { backfillIdentities, classifyPackage, publisherIdentity, recordIdentity } from './identity';
import { type SourceRef, recordRefs, refsOf } from './loop-b';
import { type RequestScope, checkStallMs, scanStallMs, whileAnswering, withRequests } from './requests';
import { recordSourceOutcome, sourceGate } from './sources';

export * from './identity';
export { countAnswer, countRequest, withRequests } from './requests';
export * from './sources';
export * from './scheduler';
export * from './watch';
export * from './loop-b';

export class ConnectorRegistry {
  readonly problems: string[] = [];
  private map = new Map<string, DiscoveryConnector>();
  register(c: DiscoveryConnector): this {
    if (this.map.has(c.id)) throw new Error(`Connector already registered: ${c.id}`);
    this.map.set(c.id, c);
    return this;
  }
  get(id: string): DiscoveryConnector {
    const c = this.map.get(id);
    if (!c) throw new Error(`Unknown source "${id}". Known: ${[...this.map.keys()].join(', ')}`);
    return c;
  }
  list(): DiscoveryConnector[] {
    return [...this.map.values()];
  }
}

export function syncSources(sys: Sys, reg: ConnectorRegistry) {
  const disabled = new Set(sys.settings().discovery.disabledSources);
  for (const c of reg.list()) {
    sys.db.run(
      `INSERT INTO sources (id, kind, title, official, enabled, created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, title=excluded.title, official=excluded.official, enabled=excluded.enabled`,
      c.id, c.kind, c.title, c.official, !disabled.has(c.id), nowIso(),
    );
  }
}

export interface SourceInfo {
  id: string;
  kind: string;
  title: string;
  description: string;
  official: boolean;
  enabled: boolean;
  health: string;
  healthDetail: string | null;
  rate: any;
  lastScanAt: string | null;
  lastOkAt: string | null;
  candidates: number;
  scanState: 'never-scanned' | 'failed-only' | 'partial-only' | 'complete';
  access: 'allowed' | 'blocked';
  accessBasis: string | null;
  scans: number;
  lastAttemptAt: string | null;
  lastCompleteAt: string | null;
  lastPartialAt: string | null;
  lastError: string | null;
  lastFullSyncAt: string | null;
  supportsFullSync: boolean;
}
export function listSources(sys: Sys, reg: ConnectorRegistry): SourceInfo[] {
  syncSources(sys, reg);
  return reg.list().map((c) => {
    const r = sys.db.get<any>('SELECT * FROM sources WHERE id=?', c.id)!;
    return {
      id: c.id, kind: c.kind, title: c.title, description: c.description, official: c.official, enabled: !!r.enabled, health: r.health,
      healthDetail: r.health_detail, rate: pj(r.rate, null), lastScanAt: r.last_scan_at, lastOkAt: r.last_ok_at,
      candidates: sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM candidates WHERE source_id=?', c.id)!.n,
      ...scanStateOf(sys, c.id),
      supportsFullSync: !!c.supportsFullSync,
      access: c.terms && !c.terms.allowed ? 'blocked' : 'allowed',
      accessBasis: c.terms && !c.terms.allowed ? c.terms.basis : null,
    };
  });
}

export function scanStateOf(sys: Sys, sourceId: string) {
  const s = sys.db.get<any>(
    `SELECT COUNT(*) scans, MAX(started_at) lastAttemptAt,
            MAX(CASE WHEN status='completed' THEN finished_at END) lastCompleteAt,
            MAX(CASE WHEN status='partial' THEN finished_at END) lastPartialAt
       FROM scan_runs WHERE source_id=? AND status != 'skipped'`,
    sourceId,
  )!;
  const lastError = sys.db.get<{ error: string | null }>("SELECT error FROM scan_runs WHERE source_id=? AND error IS NOT NULL AND id > COALESCE((SELECT MAX(id) FROM scan_runs WHERE source_id=? AND status='completed'), 0) ORDER BY id DESC LIMIT 1", sourceId, sourceId)?.error ?? null;
  const scanState: SourceInfo['scanState'] = s.lastCompleteAt ? 'complete' : s.lastPartialAt ? 'partial-only' : s.scans ? 'failed-only' : 'never-scanned';
  const lastFullSyncAt = sys.db.get<{ t: string | null }>("SELECT MAX(finished_at) t FROM scan_runs WHERE source_id=? AND mode='full' AND status='completed'", sourceId)?.t ?? null;
  return { scanState, scans: Number(s.scans), lastAttemptAt: s.lastAttemptAt ?? null, lastCompleteAt: s.lastCompleteAt ?? null, lastPartialAt: s.lastPartialAt ?? null, lastError, lastFullSyncAt };
}

export async function checkSourceHealth(sys: Sys, c: DiscoveryConnector, opts: { now?: Date; beforeScan?: boolean; stop?: AbortSignal } = {}) {
  if (c.terms && !c.terms.allowed) {
    sys.db.run("UPDATE sources SET health='blocked', health_detail=?, terms=? WHERE id=?", `not queried: ${c.terms.basis}`, j(c.terms), c.id);
    return { id: c.id, ok: false, authenticated: false, detail: `not queried: ${c.terms.basis}`, health: 'blocked' };
  }
  let h: Awaited<ReturnType<DiscoveryConnector['health']>>;
  const t0 = performance.now();
  const scope: RequestScope = { count: 0 };
  try {
    h = await whileAnswering(c.id, ({ signal }) => withRequests(Object.assign(scope, { signal }), () => c.health()), { stallMs: checkStallMs(), stop: opts.stop });
  } catch (e: any) {
    h = { ok: false, detail: e?.message ?? String(e), authenticated: false };
  }
  const latencyMs = Math.round(performance.now() - t0);
  const prev = sys.db.get<{ health: string }>('SELECT health FROM sources WHERE id=?', c.id)?.health;
  const health = h.ok ? 'healthy' : 'unavailable';
  sys.db.run('UPDATE sources SET health=?, health_detail=?, rate=?, terms=? WHERE id=?', health, h.detail, j(h.rate), c.terms ? j(c.terms) : null, c.id);
  recordSourceOutcome(sys, c.id, { ok: h.ok, detail: `health: ${h.detail}`, latencyMs, requests: scope.count || 1, now: opts.now, affectsBackoff: h.ok ? !opts.beforeScan : !opts.stop?.aborted });
  if (prev !== health) emit(sys.db, 'source.health', c.id, { health, detail: h.detail });
  return { id: c.id, ...h, health, latencyMs };
}

export async function checkAllSources(sys: Sys, reg: ConnectorRegistry, opts: { now?: Date } = {}) {
  syncSources(sys, reg);
  const checked: Awaited<ReturnType<typeof checkSourceHealth>>[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const c of reg.list()) {
    const reason = whyClosed(sys, c, opts.now);
    if (reason) skipped.push({ id: c.id, reason });
    else checked.push(await checkSourceHealth(sys, c, opts));
  }
  return { checked, skipped };
}

function whyClosed(sys: Sys, c: DiscoveryConnector, now?: Date): string | null {
  if (!sys.db.get<{ enabled: number }>('SELECT enabled FROM sources WHERE id=?', c.id)?.enabled) return 'source disabled in settings';
  const gate = sourceGate(sys, c, now);
  return gate.ok ? null : gate.reason!;
}

const QUERY_REASON = /^\+?(-?\d+) (matches \d+\/\d+ query terms)$/;
export function rankDraft(d: CandidateDraft, ctx: { official: boolean; settings: Settings; query?: string; earlier?: string[] }): { rank: number; reasons: string[] } {
  let rank = 30;
  const reasons: string[] = [];
  const add = (n: number, why: string) => {
    rank += n;
    reasons.push(`${n >= 0 ? '+' : ''}${n} ${why}`);
  };
  const pol = ctx.settings.policy;
  if (d.publisher && pol.officialPublishers.includes(d.publisher.toLowerCase())) add(22, `official publisher ${d.publisher}`);
  else if (ctx.official) add(8, 'listed by an official registry');
  if (d.publisher && pol.denyPublishers.includes(d.publisher.toLowerCase())) add(-60, 'publisher on deny list');

  if (!d.licenseSpdx || d.licenseSpdx === 'NOASSERTION') add(-6, 'licence not stated by source');
  else if (pol.allowedLicenses.includes(d.licenseSpdx)) add(12, `licence ${d.licenseSpdx}`);
  else add(-18, `licence ${d.licenseSpdx} not on allow list`);

  const pop = Number(d.stars ?? 0);
  if (pop > 0) add(Math.min(14, Math.round(Math.log10(pop + 1) * 3.5)), `popularity signal ${pop} (weak evidence)`);
  const pos = Number(d.signals?.listingRank);
  const of = Number(d.signals?.listingTotal);
  if (Number.isFinite(pos) && pos > 0 && Number.isFinite(of) && of > 0) {
    const share = pos / of;
    const n = share <= 0.01 ? 12 : share <= 0.05 ? 8 : share <= 0.2 ? 4 : 0;
    if (n) add(n, `listed at position ${pos} of ${of} (popularity, weak evidence)`);
  }
  const dl = Number(d.signals?.downloads);
  if (!pop && Number.isFinite(dl) && dl > 0) add(Math.min(10, Math.round(Math.log10(dl + 1) * 2)), `${dl} downloads (popularity, weak evidence)`);

  if (d.pushedAt) {
    const days = (Date.now() - Date.parse(d.pushedAt)) / 864e5;
    if (days <= 120) add(8, 'updated within 120 days');
    else if (days > 730) add(-8, 'no update for over two years');
  }
  if ((d.description ?? '').trim().length >= 40) add(5, 'has a substantive description');
  else add(-4, 'thin or missing description');

  const matches = (ctx.earlier ?? []).flatMap((r) => QUERY_REASON.exec(r) ?? []).slice(1, 3);
  let match = matches.length ? { points: Number(matches[0]), why: matches[1] } : null;
  if (ctx.query) {
    const q = tokenize(ctx.query);
    const hay = tokenize(`${d.name} ${d.description} ${(d.topics ?? []).join(' ')}`);
    const hit = q.filter((t) => hay.some((h) => h.startsWith(t) || t.startsWith(h))).length;
    const points = Math.round((hit / q.length) * 14);
    if (q.length && points >= (match?.points ?? 0)) match = { points, why: `matches ${hit}/${q.length} query terms` };
  }
  if (match) add(match.points, match.why);
  const pref = ctx.settings.discovery;
  const topics = (d.topics ?? []).map((t) => t.toLowerCase());
  if (pref.excludedCategories.some((c) => topics.includes(c.toLowerCase()))) add(-40, 'excluded category');
  if (pref.preferredCategories.some((c) => topics.includes(c.toLowerCase()))) add(6, 'preferred category');
  return { rank: Math.max(0, Math.min(100, rank)), reasons };
}

type OverlapSelf = { id: string; name: string; description: string; kind: string; repo?: string | null; signals?: Record<string, unknown> | null; path?: string | null; sourceId: string };
type OverlapHit = { id: string; name: string; similarity: number; basis: string };
const OVERLAP_T = 0.5;
const unitName = (s: string) => s.toLowerCase().trim().replace(/[\s_]+/g, '-');
export function sameUnit(a: { name: string; path?: string | null }, b: { name: string; path?: string | null }): boolean {
  const ka = a.path != null;
  const kb = b.path != null;
  if (ka && kb) return a.path === b.path;
  const named = (known: { name: string; path?: string | null }, other: { name: string }) =>
    known.path === '' || unitName(known.name) === unitName(other.name) || unitName(String(known.path).split('/').pop() ?? '') === unitName(other.name);
  if (ka) return named(a, b);
  if (kb) return named(b, a);
  return unitName(a.name) === unitName(b.name);
}
const repoKeyOf = (c: { kind: string; repo?: string | null; signals?: Record<string, unknown> | null }) => {
  const repo = linkedRepo(c);
  return repo ? `${c.kind}\n${repo.toLowerCase()}` : null;
};
const isOriginal = (r: { claimed: boolean }, earlier: boolean, self: { repo?: string | null }) => (self.repo ? earlier && !r.claimed : earlier || !r.claimed);
const allTokens = (name: string, description: string) => tokenize(`${name.replace(/[-_]/g, ' ')} ${description}`);
const nameTokens = (name: string) => tokenize(name.replace(/[-_/]/g, ' '));
const tokenHash = (t: string) => {
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) (h ^= t.charCodeAt(i)), (h = Math.imul(h, 16777619));
  return h >>> 0;
};
function overlapPrefix(tokens: string[], t: number, freq: Map<string, number>): string[] {
  const u = [...new Set(tokens)].sort((a, b) => (freq.get(a) ?? 0) - (freq.get(b) ?? 0) || tokenHash(a) - tokenHash(b) || (a < b ? -1 : a > b ? 1 : 0));
  return u.slice(0, u.length - Math.ceil(t * u.length) + 1);
}
const NAME_T = 0.99;
interface OverlapDoc { id: string; name: string; kind: string; path: string | null; repoKey: string | null; claimed: boolean; sourceId: string; seq: number; all: string[]; names: string[] }

export class OverlapIndex {
  private docs = new Map<string, OverlapDoc>();
  private byRepo = new Map<string, Set<string>>();
  private byName = new Map<string, Set<string>>();
  private byPrefix = new Map<string, Set<string>>();
  private loadedKinds = new Set<string>();
  private seq = 0;
  private freq: Map<string, number> | null = null;
  constructor(private sys: Sys, private corpus: { name: string; description?: string | null }[] = []) {}
  private order(): Map<string, number> {
    if (this.freq) return this.freq;
    const freq = new Map<string, number>();
    const count = (name: string, description: string) => {
      for (const t of new Set([...allTokens(name, description), ...nameTokens(name)])) freq.set(t, (freq.get(t) ?? 0) + 1);
    };
    for (const r of this.sys.db.all<{ name: string; description: string }>('SELECT name, description FROM candidates')) count(r.name, r.description);
    for (const c of this.corpus) count(c.name, c.description ?? '');
    return (this.freq = freq);
  }
  private put(map: Map<string, Set<string>>, key: string, id: string) {
    (map.get(key) ?? map.set(key, new Set()).get(key)!).add(id);
  }
  private load(kind: string) {
    if (this.loadedKinds.has(kind)) return;
    this.loadedKinds.add(kind);
    for (const r of this.sys.db.all<any>("SELECT id, name, description, kind, repo, json_extract(signals, '$.statedRepo') stated, path, source_id FROM candidates WHERE kind = ? ORDER BY rowid", kind)) this.add({ id: r.id, name: r.name, description: r.description, kind: r.kind, repo: r.repo, signals: { statedRepo: r.stated }, path: r.path, sourceId: r.source_id });
  }
  replace(c: OverlapSelf) {
    this.load(c.kind);
    const old = this.docs.get(c.id);
    this.docs.delete(c.id);
    this.add(c, old?.seq);
  }
  add(c: OverlapSelf, seq = this.seq++) {
    if (this.docs.has(c.id)) return;
    const names = [...new Set(nameTokens(c.name))];
    const doc: OverlapDoc = { id: c.id, name: c.name, kind: c.kind, path: c.path ?? null, sourceId: c.sourceId, seq, all: allTokens(c.name, c.description), names, repoKey: repoKeyOf(c), claimed: !c.repo };
    this.docs.set(c.id, doc);
    if (doc.repoKey) this.put(this.byRepo, doc.repoKey, c.id);
    for (const t of overlapPrefix(names, NAME_T, this.order())) this.put(this.byName, `${c.kind}\n${t}`, c.id);
    for (const t of overlapPrefix(doc.all, OVERLAP_T, this.order())) this.put(this.byPrefix, `${c.kind}\n${t}`, c.id);
  }
  find(self: OverlapSelf): { duplicateOf: string | null; overlap: OverlapHit[] } {
    this.load(self.kind);
    const mine = allTokens(self.name, self.description);
    const nameToks = nameTokens(self.name);
    const pool = new Set<string>();
    const take = (s?: Set<string>) => s?.forEach((id) => pool.add(id));
    const repoKey = repoKeyOf(self);
    if (repoKey) take(this.byRepo.get(repoKey));
    for (const t of overlapPrefix(nameToks, NAME_T, this.order())) take(this.byName.get(`${self.kind}\n${t}`));
    for (const t of overlapPrefix(mine, OVERLAP_T, this.order())) take(this.byPrefix.get(`${self.kind}\n${t}`));
    pool.delete(self.id);
    const own = this.docs.get(self.id)?.seq ?? Number.POSITIVE_INFINITY;
    const out: OverlapHit[] = [];
    let duplicateOf: string | null = null;
    for (const r of [...pool].map((id) => this.docs.get(id)!).sort((a, b) => a.seq - b.seq)) {
      if (repoKey && r.repoKey === repoKey && sameUnit(self, r)) {
        if (isOriginal(r, r.seq < own, self)) duplicateOf ??= r.id;
        out.push({ id: r.id, name: r.name, similarity: 1, basis: `same repository and path via ${r.sourceId}` });
        continue;
      }
      const sim = jaccard(mine, r.all);
      const nameSim = jaccard(nameToks, r.names);
      if (nameSim >= 0.99 && nameToks.length) out.push({ id: r.id, name: r.name, similarity: Math.max(sim, 0.7), basis: 'identical name, different origin' });
      else if (sim >= OVERLAP_T) out.push({ id: r.id, name: r.name, similarity: Number(sim.toFixed(2)), basis: 'similar name and description (possible functional overlap)' });
    }
    out.sort((a, b) => b.similarity - a.similarity);
    return { duplicateOf, overlap: out.slice(0, 8) };
  }
}

export function findOverlap(sys: Sys, self: OverlapSelf, index?: OverlapIndex) {
  return (index ?? new OverlapIndex(sys)).find(self);
}

export function findOverlapExhaustive(sys: Sys, self: OverlapSelf) {
  const out: { id: string; name: string; similarity: number; basis: string }[] = [];
  let duplicateOf: string | null = null;
  const mine = tokenize(`${self.name.replace(/[-_]/g, ' ')} ${self.description}`);
  const nameToks = tokenize(self.name.replace(/[-_/]/g, ' '));
  const repoKey = repoKeyOf(self);
  const rows = sys.db.all<any>("SELECT id, name, description, kind, repo, json_extract(signals, '$.statedRepo') stated, path, source_id, rowid AS seq FROM candidates WHERE id != ? AND kind = ? ORDER BY rowid", self.id, self.kind);
  const own = sys.db.get<{ seq: number }>('SELECT rowid AS seq FROM candidates WHERE id = ?', self.id)?.seq ?? Number.POSITIVE_INFINITY;
  for (const r of rows) {
    if (repoKey && repoKey === repoKeyOf({ ...r, signals: { statedRepo: r.stated } }) && sameUnit(self, r)) {
      if (isOriginal({ claimed: !r.repo }, r.seq < own, self)) duplicateOf ??= r.id;
      out.push({ id: r.id, name: r.name, similarity: 1, basis: `same repository and path via ${r.source_id}` });
      continue;
    }
    const sim = jaccard(mine, tokenize(`${String(r.name).replace(/[-_]/g, ' ')} ${r.description}`));
    const nameSim = jaccard(nameToks, tokenize(String(r.name).replace(/[-_/]/g, ' ')));
    if (nameSim >= 0.99 && nameToks.length) out.push({ id: r.id, name: r.name, similarity: Math.max(sim, 0.7), basis: 'identical name, different origin' });
    else if (sim >= 0.5) out.push({ id: r.id, name: r.name, similarity: Number(sim.toFixed(2)), basis: 'similar name and description (possible functional overlap)' });
  }
  out.sort((a, b) => b.similarity - a.similarity);
  return { duplicateOf, overlap: out.slice(0, 8) };
}

export interface ScanOptions {
  mode: 'broad' | 'incremental' | 'need' | 'full';
  query?: string;
  limit?: number;
  origin?: string;
  force?: boolean;
  now?: Date;
  signal?: AbortSignal;
}
export interface ScanReport {
  scanId: number;
  sourceId: string;
  mode: string;
  query: string | null;
  status: 'completed' | 'partial' | 'failed' | 'skipped';
  found: number;
  added: number;
  updated: number;
  unchanged: number;
  queued: number;
  notes: string[];
  error?: string;
  candidateIds: string[];
}

const candidateId = (sourceId: string, externalId: string) => `c-${shortHash(`${sourceId}\n${externalId}`, 12)}`;

const TEXT_FIELDS = ['description', 'url', 'repo', 'ref', 'path', 'publisher', 'licenseSpdx', 'licenseEvidence', 'pushedAt', 'upstreamVersion', 'publishedAt'] as const;
function wellFormed(d: any): d is CandidateDraft {
  if (!d || typeof d !== 'object' || typeof d.externalId !== 'string' || !d.externalId || typeof d.name !== 'string' || !d.name || !KINDS.includes(d.kind)) return false;
  if (TEXT_FIELDS.some((k) => d[k] != null && typeof d[k] !== 'string')) return false;
  return (d.stars == null || Number.isFinite(d.stars)) && (d.topics == null || (Array.isArray(d.topics) && d.topics.every((t: unknown) => typeof t === 'string')));
}

const DAY_MS = 86_400_000;
export function closeInterruptedScans(sys: Sys, now = new Date(), endingPid?: number): number {
  const orphans = sys.db
    .all<{ id: number; pid: number | null; origin: string; started_at: string }>("SELECT id, pid, origin, started_at FROM scan_runs WHERE status='running'")
    .filter((r) => r.origin === 'watch' || now.getTime() - Date.parse(r.started_at) > DAY_MS || (r.pid != null && (r.pid === endingPid || !processAlive(r.pid))));
  for (const r of orphans) sys.db.run("UPDATE scan_runs SET status='failed', finished_at=?, error='interrupted: its process ended during this scan; a full sync resumes from its checkpoint' WHERE id=? AND status='running'", now.toISOString(), r.id);
  return orphans.length;
}

const same = (a?: string | null, b?: string | null) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
const differs = (a?: string | null, b?: string | null) => !!a && !!b && !same(a, b);
interface Upstream { ref?: string | null; version?: string | null; repo?: string | null; publisher?: string | null }

function pendingUpdate(sys: Sys, row: any, up: Upstream, newer: boolean): { signals: Record<string, unknown>; moved: boolean; news: boolean } {
  const signals = pj<Record<string, any>>(row.signals, {});
  const before = linkedRepo({ repo: row.repo, signals });
  const moved = differs(up.publisher, row.publisher) || differs(up.repo, before);
  const to = { publisher: up.publisher ?? row.publisher, repo: up.repo ?? before };
  const knownMove = moved && same(signals.publisherChange?.to?.repo, to.repo) && same(signals.publisherChange?.to?.publisher, to.publisher);
  if (moved && !knownMove) {
    signals.publisherChange = { from: { publisher: row.publisher, repo: before }, to, detectedAt: nowIso() };
    notify(sys, {
      level: 'warning', kind: 'capability.publisher-change', subject: row.capability_id ?? row.id, dedupeKey: `publisher-change:${row.id}:${up.repo ?? up.publisher}`,
      title: `Publisher changed: ${row.name}`,
      body: `${before ?? row.publisher} is now ${up.repo ?? up.publisher}. The next version needs a person's approval before it is installed.`,
    });
  }
  const seen = { version: signals.upstreamVersionSeen, ref: signals.upstreamRef };
  const known = !!row.update_available && (up.version && seen.version ? up.version === seen.version : up.ref && seen.ref ? up.ref === seen.ref : !up.version && !up.ref);
  if (newer || moved) Object.assign(signals, { upstreamRef: up.ref || (known ? seen.ref ?? '' : ''), upstreamVersionSeen: up.version || (known ? seen.version ?? '' : '') });
  return { signals, moved, news: (newer && !known) || (moved && !knownMove) };
}

export async function scan(sys: Sys, c: DiscoveryConnector, opts: ScanOptions): Promise<ScanReport> {
  const settings = sys.settings();
  const src = sys.db.get<any>('SELECT * FROM sources WHERE id=?', c.id);
  if (!src) throw new Error(`Source ${c.id} is not registered; call syncSources first`);
  const started = opts.now ? opts.now.toISOString() : nowIso();
  const scanId = Number(
    sys.db.run('INSERT INTO scan_runs (source_id, mode, query, origin, started_at, status, pid) VALUES (?,?,?,?,?,?,?)', c.id, opts.mode, opts.query ?? null, opts.origin ?? 'cli', started, 'running', process.pid).lastInsertRowid,
  );
  const report: ScanReport = { scanId, sourceId: c.id, mode: opts.mode, query: opts.query ?? null, status: 'completed', found: 0, added: 0, updated: 0, unchanged: 0, queued: 0, notes: [], candidateIds: [] };
  const finish = (status: ScanReport['status'], error?: string, rate?: unknown) => {
    report.status = status;
    report.error = error;
    sys.db.run('UPDATE scan_runs SET finished_at=?, status=?, found=?, added=?, updated=?, unchanged=?, error=?, notes=?, rate=? WHERE id=?', nowIso(), status, report.found, report.added, report.updated, report.unchanged, error ?? null, j(report.notes), j(rate), scanId);
    sys.db.run('UPDATE sources SET last_scan_at=? WHERE id=?', nowIso(), c.id);
    emit(sys.db, `scan.${status}`, c.id, { scanId, mode: opts.mode, query: opts.query, found: report.found, added: report.added, updated: report.updated, error }, opts.origin);
    return report;
  };
  if (!src.enabled) {
    report.notes.push('source disabled in settings');
    return finish('skipped');
  }
  if (opts.mode === 'full' && !c.supportsFullSync) {
    report.notes.push('this source cannot be walked completely; use broad and incremental scans');
    return finish('skipped');
  }
  const gate = sourceGate(sys, c, opts.now);
  const backingOffOnly = !gate.ok && gate.reason?.startsWith('backing off');
  if (!gate.ok && !(backingOffOnly && opts.force)) {
    report.notes.push(gate.reason!);
    return finish('skipped');
  }
  emit(sys.db, 'scan.started', c.id, { scanId, mode: opts.mode, query: opts.query }, opts.origin);

  backfillIdentities(sys);
  const health = await checkSourceHealth(sys, c, { now: opts.now, beforeScan: true, stop: opts.signal });
  if (!health.ok) return finish('failed', `source unavailable: ${health.detail}`);

  const cap = gate.budget.maxPerScan;
  const limit = opts.mode === 'full' ? (cap ?? Number.POSITIVE_INFINITY) : Math.min(opts.limit ?? settings.discovery.maxPerQuery, cap ?? Number.POSITIVE_INFINITY);
  const budget = opts.mode === 'incremental' ? undefined : cap;
  if (budget != null && (opts.limit ?? settings.discovery.maxPerQuery) > budget) report.notes.push(`limited to ${cap} item(s) by the source budget`);
  let withdrawnUnseen = 0;
  let malformed = 0;
  const refs: { ref: SourceRef; candidateId: string }[] = [];
  let overlapIndex: OverlapIndex | null = null;
  let pages = 0;
  const store = (received: CandidateDraft[], checkpoint?: unknown) => {
    const drafts = received.filter(wellFormed);
    malformed += received.length - drafts.length;
    overlapIndex ??= new OverlapIndex(sys, drafts);
    report.found += drafts.length;
    for (let i = 0; i < Math.max(drafts.length, checkpoint !== undefined ? 1 : 0); i += 500) {
      const last = i + 500 >= drafts.length;
      sys.db.tx(() => {
        for (const d of drafts.slice(i, i + 500)) storeOne(d);
        if (last && checkpoint !== undefined) sys.db.run('UPDATE sources SET cursor=? WHERE id=?', j(checkpoint), c.id);
      });
    }
  };
  let result: Awaited<ReturnType<DiscoveryConnector['search']>>;
  const t0 = performance.now();
  const scope: RequestScope = { count: 0 };
  try {
    result = await whileAnswering(
      c.id,
      ({ signal, progress }) =>
        withRequests(Object.assign(scope, { signal }), () =>
          c.search({
            mode: opts.mode, query: opts.query, limit, budget, cursor: pj(src.cursor, undefined), signal: opts.signal ? AbortSignal.any([opts.signal, signal]) : signal,
            onPage: (pg) => {
              if (signal.aborted) throw new Error(`this scan of ${c.id} has ended`);
              progress();
              store(pg.drafts, pg.cursor);
              pages++;
            },
          }),
        ),
      { stallMs: scanStallMs(), stop: opts.signal },
    );
    store(result.drafts);
  } catch (e: any) {
    if (!opts.signal?.aborted) sys.db.run("UPDATE sources SET health='degraded', health_detail=? WHERE id=?", e?.message ?? String(e), c.id);
    recordSourceOutcome(sys, c.id, { ok: false, detail: `scan: ${e?.message ?? String(e)}`, latencyMs: Math.round(performance.now() - t0), requests: scope.count, now: opts.now, affectsBackoff: !opts.signal?.aborted });
    if (pages) report.notes.push(`${pages} page(s) were stored with their checkpoint before the failure; the next scan of this mode resumes after them`);
    return finish('failed', e?.message ?? String(e));
  }
  report.notes.push(...(result.notes ?? []));
  if (malformed) report.notes.push(`${malformed} malformed entries left out`);
  recordSourceOutcome(sys, c.id, { ok: true, detail: `scan: ${report.found} item(s)`, latencyMs: Math.round(performance.now() - t0), requests: Math.max(scope.count, result.requests ?? 0), now: opts.now });
  if (withdrawnUnseen) report.notes.push(`${withdrawnUnseen} withdrawn upstream, not added`);
  if (refs.length) recordRefs(sys, c.id, refs);
  if (result.cursor !== undefined) sys.db.run('UPDATE sources SET cursor=? WHERE id=?', j(result.cursor), c.id);
  if (result.rate) sys.db.run('UPDATE sources SET rate=? WHERE id=?', j(result.rate), c.id);
  return finish(result.stoppedEarly ? 'partial' : 'completed', result.stoppedEarly, result.rate);

  function storeOne(d: CandidateDraft) {
    const id = candidateId(c.id, d.externalId);
    const now = nowIso();
    const existing = sys.db.get<any>('SELECT * FROM candidates WHERE id=?', id);
    const upstream = d.upstreamStatus ?? 'active';
    if (!existing && upstream !== 'active') {
      withdrawnUnseen++;
      return;
    }
    const { rank, reasons } = rankDraft(d, { official: c.official, settings, query: opts.query });
    if (!existing) {
      sys.db.run(
        `INSERT INTO candidates (id, source_id, external_id, kind, name, description, url, repo, ref, path, publisher, license_spdx, license_evidence, stars, pushed_at,
          topics, upstream_version, signals, raw, state, rank, rank_reasons, first_seen_at, last_seen_at, first_scan_id, last_scan_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, c.id, d.externalId, d.kind, d.name, d.description ?? '', d.url ?? null, d.repo ?? null, d.ref ?? null, d.path ?? null, d.publisher ?? null,
        d.licenseSpdx ?? null, d.licenseEvidence ?? null, d.stars ?? null, d.pushedAt ?? null, j(d.topics ?? []), d.upstreamVersion ?? null, j(d.signals ?? {}),
        j(d.raw ?? null), 'discovered', rank, j(reasons), now, now, scanId, scanId,
      );
      sys.db.run('UPDATE candidates SET upstream_status=?, upstream_status_at=?, published_at=? WHERE id=?', upstream, now, d.publishedAt ?? null, id);
      const self = { id, name: d.name, description: d.description ?? '', kind: d.kind, repo: d.repo, signals: d.signals, path: d.path, sourceId: c.id };
      const { duplicateOf, overlap } = findOverlap(sys, self, overlapIndex!);
      overlapIndex!.add(self);
      const finalRank = duplicateOf ? Math.max(0, rank - 30) : rank;
      const cls = c.kind === 'package-registry' ? classifyPackage(d) : null;
      const action = c.kind === 'host-inventory' ? 'inventory' : recommend({ rank: finalRank, duplicateOf, licenseSpdx: d.licenseSpdx, settings, classification: cls?.classification });
      recordIdentity(sys, id, publisherIdentity({ externalId: d.externalId, sourceId: c.id, publisher: d.publisher, repo: d.repo }), now);
      if (cls) sys.db.run(`UPDATE candidates SET classification=?, rank_reasons=json_insert(rank_reasons, '$[#]', ?) WHERE id=?`, cls.classification, `${cls.classification}: ${cls.basis}`, id);
      const state = action === 'evaluate' ? 'queued' : 'discovered';
      sys.db.run('UPDATE candidates SET duplicate_of=?, overlap=?, rank=?, rank_reasons=?, recommended_action=?, state=? WHERE id=?', duplicateOf, j(overlap), finalRank, j(duplicateOf ? [...reasons, DUPLICATE_REASON] : reasons), action, state, id);
      if (state === 'queued') report.queued++;
      report.added++;
      emit(sys.db, 'candidate.discovered', id, { name: d.name, kind: d.kind, source: c.id, rank: finalRank, action }, opts.origin);
    } else {
      const evaluated = !['discovered', 'queued'].includes(existing.state);
      const newer = d.upstreamVersion && existing.upstream_version ? d.upstreamVersion !== existing.upstream_version : !!(d.ref && existing.ref && d.ref !== existing.ref);
      if (upstream !== existing.upstream_status) markUpstreamStatus(sys, existing, upstream, now, opts.origin);
      const news = evaluated ? refreshEvaluated(existing, d, newer, now) : (refreshUnevaluated(existing, d, now), newer);
      if (news) {
        report.updated++;
        emit(sys.db, 'candidate.update-detected', id, { name: existing.name, from: existing.ref ?? existing.upstream_version, to: d.ref ?? d.upstreamVersion }, opts.origin);
      } else report.unchanged++;
    }
    report.candidateIds.push(id);
    for (const ref of refsOf(d)) refs.push({ ref, candidateId: id });
  }

  function refreshEvaluated(row: any, d: CandidateDraft, newer: boolean, now: string): boolean {
    const { signals, moved, news } = pendingUpdate(sys, row, { ref: d.ref, version: d.upstreamVersion, repo: linkedRepo(d), publisher: d.publisher }, newer);
    sys.db.run(
      `UPDATE candidates SET last_seen_at=?, last_scan_id=?, stars=COALESCE(?, stars), pushed_at=COALESCE(?, pushed_at), published_at=COALESCE(published_at, ?), signals=?,
         description=CASE WHEN description='' THEN ? ELSE description END, update_available=CASE WHEN ? THEN 1 ELSE update_available END WHERE id=?`,
      now, scanId, d.stars ?? null, d.pushedAt ?? null, d.publishedAt ?? null, j({ ...signals, ...(d.signals ?? {}) }), d.description ?? '', newer || moved, row.id,
    );
    return news;
  }

  function refreshUnevaluated(row: any, d: CandidateDraft, now: string) {
    const linkedBefore = linkedRepo({ repo: row.repo, signals: pj(row.signals, {}) });
    const elsewhere = differs(linkedRepo(d), linkedBefore);
    const kept = (stated: unknown, before: unknown) => stated ?? (elsewhere ? null : before) ?? null;
    const next: CandidateDraft = {
      externalId: d.externalId, kind: d.kind, name: d.name, description: d.description || row.description, url: d.url ?? row.url ?? undefined, repo: d.repo ?? row.repo ?? undefined,
      ref: kept(d.ref, row.ref) as string, path: kept(d.path, row.path) as string, publisher: kept(d.publisher, row.publisher) as string,
      licenseSpdx: kept(d.licenseSpdx, row.license_spdx) as string, licenseEvidence: kept(d.licenseEvidence, row.license_evidence) as string,
      stars: kept(d.stars, row.stars) as number, pushedAt: d.pushedAt ?? row.pushed_at ?? undefined, publishedAt: d.publishedAt ?? row.published_at ?? undefined, topics: d.topics ?? pj(row.topics, []),
      upstreamVersion: kept(d.upstreamVersion, row.upstream_version) as string, signals: { ...pj(row.signals, {}), ...(d.signals ?? {}) }, raw: d.raw ?? pj(row.raw, null),
    };
    let duplicateOf: string | null = row.duplicate_of;
    let overlap: string = row.overlap;
    if (next.name !== row.name || next.description !== row.description || next.kind !== row.kind || !same(linkedRepo(next), linkedBefore) || (next.path ?? null) !== row.path) {
      const self = { id: row.id, name: next.name, description: next.description, kind: next.kind, repo: next.repo, signals: next.signals, path: next.path, sourceId: c.id };
      overlapIndex!.replace(self);
      const found = findOverlap(sys, self, overlapIndex!);
      duplicateOf = found.duplicateOf;
      overlap = j(found.overlap);
    }
    const cls = c.kind === 'package-registry' ? classifyPackage(next) : null;
    const { rank, reasons } = rankDraft(next, { official: c.official, settings, query: opts.query, earlier: pj(row.rank_reasons, []) });
    const finalRank = duplicateOf ? Math.max(0, rank - 30) : rank;
    const upstream = d.upstreamStatus ?? 'active';
    const action = upstream !== 'active' ? `upstream-${upstream}` : c.kind === 'host-inventory' ? 'inventory' : recommend({ rank: finalRank, duplicateOf, licenseSpdx: next.licenseSpdx, settings, classification: cls?.classification });
    const state = action === 'evaluate' ? 'queued' : 'discovered';
    const why = [...reasons, ...(duplicateOf ? [DUPLICATE_REASON] : []), ...(cls ? [`${cls.classification}: ${cls.basis}`] : [])];
    sys.db.run(
      `UPDATE candidates SET last_seen_at=?, last_scan_id=?, kind=?, name=?, description=?, url=?, repo=?, ref=?, path=?, publisher=?, license_spdx=?, license_evidence=?, stars=?, pushed_at=?, published_at=?,
         topics=?, upstream_version=?, signals=?, raw=?, classification=?, duplicate_of=?, overlap=?, rank=?, rank_reasons=?, recommended_action=?, state=? WHERE id=?`,
      now, scanId, next.kind, next.name, next.description, next.url ?? null, next.repo ?? null, next.ref, next.path, next.publisher, next.licenseSpdx, next.licenseEvidence, next.stars, next.pushedAt ?? null, next.publishedAt ?? null,
      j(next.topics), next.upstreamVersion, j(next.signals), j(next.raw), cls?.classification ?? row.classification, duplicateOf, overlap, finalRank, j(why), action, state, row.id,
    );
    recordIdentity(sys, row.id, publisherIdentity({ externalId: d.externalId, sourceId: c.id, publisher: next.publisher, repo: next.repo }), now);
    if (state === 'queued' && row.state !== 'queued') report.queued++;
  }
}

const DUPLICATE_REASON = '-30 duplicate of an already discovered candidate';

function markUpstreamStatus(sys: Sys, existing: any, status: 'active' | 'deprecated' | 'deleted', now: string, origin?: string) {
  sys.db.run('UPDATE candidates SET upstream_status=?, upstream_status_at=? WHERE id=?', status, now, existing.id);
  if (status === 'active') {
    sys.db.run("UPDATE candidates SET recommended_action=CASE WHEN state IN ('quarantined', 'audited') AND capability_id IS NULL THEN 'retry' END WHERE id=? AND recommended_action LIKE 'upstream-%'", existing.id);
    return;
  }
  sys.db.run("UPDATE candidates SET recommended_action=?, state=CASE WHEN state='queued' THEN 'discovered' ELSE state END WHERE id=?", `upstream-${status}`, existing.id);
  emit(sys.db, 'candidate.upstream-withdrawn', existing.id, { name: existing.name, status, capability: existing.capability_id ?? null }, origin);
  if (existing.capability_id) {
    notify(sys, {
      level: 'warning', kind: 'upstream', subject: existing.capability_id, dedupeKey: `upstream:${existing.id}:${status}`,
      title: `${existing.name} was ${status} upstream`,
      body: `The source lists ${existing.external_id} as ${status}. The acquired capability ${existing.capability_id} is unchanged; review whether to keep it.`,
    });
  }
}

export function recommend(x: { rank: number; duplicateOf: string | null; licenseSpdx?: string | null; settings: Settings; classification?: string | null }): string {
  if (x.duplicateOf) return 'skip-duplicate';
  if (x.classification === 'library') return 'library-signal';
  if (x.licenseSpdx && x.licenseSpdx !== 'NOASSERTION' && !x.settings.policy.allowedLicenses.includes(x.licenseSpdx)) return 'review-license';
  if (x.rank >= 50) return 'evaluate';
  return 'low-priority';
}

export async function scanAll(sys: Sys, reg: ConnectorRegistry, opts: ScanOptions & { sources?: string[] }): Promise<ScanReport[]> {
  syncSources(sys, reg);
  const out: ScanReport[] = [];
  for (const c of reg.list()) {
    if (opts.sources?.length && !opts.sources.includes(c.id)) continue;
    out.push(await scan(sys, c, opts));
  }
  return out;
}

export async function checkUpdates(sys: Sys, reg: ConnectorRegistry, limit = 25, opts: { signal?: AbortSignal; now?: Date } = {}): Promise<{ id: string; name: string; ok: boolean; changed: boolean; detail: string }[]> {
  const open = reg.list().filter((c) => c.checkUpdate && !whyClosed(sys, c, opts.now));
  const rows = sys.db.all<any>(
    "SELECT * FROM candidates WHERE state IN ('registered','audited') AND source_id IN (SELECT value FROM json_each(?)) ORDER BY COALESCE(checked_at, ''), last_seen_at, id LIMIT ?",
    j(open.map((c) => c.id)), limit,
  );
  const out: Awaited<ReturnType<typeof checkUpdates>> = [];
  for (const r of rows) {
    if (opts.signal?.aborted) break;
    const c = reg.get(r.source_id);
    if (whyClosed(sys, c, opts.now)) continue;
    const cand = mapCandidate(r);
    const scope: RequestScope = { count: 0 };
    const t0 = performance.now();
    const done = (detail: string, ok: boolean, changed = false) => {
      recordSourceOutcome(sys, c.id, { ok, detail: `update check: ${detail}`, latencyMs: Math.round(performance.now() - t0), requests: scope.count, now: opts.now, affectsBackoff: false });
      out.push({ id: cand.id, name: cand.name, ok, changed, detail });
    };
    sys.db.run('UPDATE candidates SET checked_at=? WHERE id=?', nowIso(), cand.id);
    try {
      const u = await whileAnswering(
        c.id,
        ({ signal }) => withRequests(Object.assign(scope, { signal }), () => c.checkUpdate!({ externalId: cand.externalId, repo: cand.repo, ref: cand.ref, path: cand.path, upstreamVersion: cand.upstreamVersion, raw: cand.raw })),
        { stallMs: checkStallMs(), stop: opts.signal },
      );
      const { signals, moved, news } = pendingUpdate(sys, r, u, u.changed);
      const status = u.upstreamStatus;
      const statusChanged = !!status && status !== r.upstream_status;
      const changed = u.changed || moved;
      sys.db.run('UPDATE candidates SET update_available=?, signals=?, last_seen_at=? WHERE id=?', changed, j(signals), nowIso(), cand.id);
      if (statusChanged) markUpstreamStatus(sys, r, status, nowIso());
      if (news) emit(sys.db, 'candidate.update-detected', cand.id, { name: cand.name, from: cand.ref ?? cand.upstreamVersion, to: u.ref ?? u.version, publisherChange: moved ? signals.publisherChange : null });
      done(moved ? `publisher changed: ${linkedRepo(cand) ?? cand.publisher} -> ${u.repo ?? u.publisher}` : u.detail ?? (u.changed ? `upstream moved to ${u.ref ?? u.version}` : 'up to date'), true, changed || statusChanged);
    } catch (e: any) {
      done(`check failed: ${e?.message ?? e}`, false);
    }
  }
  return out;
}

export function evaluationQueue(sys: Sys, limit = 20): CandidateRow[] {
  return sys.db.all<any>("SELECT * FROM candidates WHERE state='queued' ORDER BY rank DESC, first_seen_at ASC LIMIT ?", limit).map(mapCandidate);
}

export function scanHistory(sys: Sys, limit = 30) {
  return sys.db.all<any>('SELECT * FROM scan_runs ORDER BY id DESC LIMIT ?', limit).map((r) => ({ ...r, notes: pj(r.notes, []), rate: pj(r.rate, null) }));
}

export { getCandidate };

