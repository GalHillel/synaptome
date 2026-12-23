import net from 'node:net';
import { type CandidateDraft, type DiscoveryConnector, type Sys, assertOwner, emit, linkedRepo, notify, nowIso, pj, shortHash } from '@synaptome/core';
import { sameUnit } from './index';
import { type RequestScope, withRequests } from './requests';
import { listDisabled } from './sources';

export type RefKind = 'repository' | 'homepage';
export interface SourceRef { target: string; kind: RefKind; candidateId?: string }

const GH_REPO = /^[\w.-]+\/[\w.-]+$/;
const NOT_CATALOGS = new Set(['github.com', 'www.github.com', 'gitlab.com', 'bitbucket.org', 'npmjs.com', 'www.npmjs.com', 'pypi.org', 'crates.io', 'twitter.com', 'x.com', 'www.youtube.com', 'youtube.com', 'linkedin.com', 'www.linkedin.com', 'discord.gg', 'discord.com', 'medium.com', 'docs.google.com', 'raw.githubusercontent.com', 'gist.github.com', 'en.wikipedia.org']);

const INSIDE = new Set(['localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'arpa', 'onion']);
const publicName = (host: string) => host.includes('.') && !host.endsWith('.') && !net.isIP(host.replace(/^\[|\]$/g, '')) && !INSIDE.has(host.split('.').pop()!);

export function refsOf(d: CandidateDraft, sourceHost?: string): SourceRef[] {
  const out: SourceRef[] = [];
  const repo = linkedRepo(d);
  if (repo && GH_REPO.test(repo)) out.push({ target: `github:${repo.toLowerCase()}`, kind: 'repository' });
  if (d.url) {
    try {
      const u = new URL(d.url);
      const host = u.hostname.toLowerCase();
      if (u.protocol === 'https:' && host !== sourceHost && publicName(host) && !NOT_CATALOGS.has(host)) out.push({ target: `host:${host}`, kind: 'homepage' });
    } catch {
    }
  }
  return out;
}

export function recordRefs(sys: Sys, sourceId: string, refs: { ref: SourceRef; candidateId: string }[], now = nowIso()) {
  const agg = new Map<string, { target: string; kind: RefKind; n: number; example: string }>();
  for (const { ref, candidateId } of refs) {
    const k = `${ref.target}\n${ref.kind}`;
    const a = agg.get(k);
    if (a) a.n++;
    else agg.set(k, { target: ref.target, kind: ref.kind, n: 1, example: candidateId });
  }
  sys.db.tx(() => {
    for (const a of agg.values())
      sys.db.run(
        `INSERT INTO source_refs (target, from_source, ref_kind, example_candidate, count, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(target, from_source, ref_kind) DO UPDATE SET count=excluded.count, last_seen_at=excluded.last_seen_at`,
        a.target, sourceId, a.kind, a.example, a.n, now, now,
      );
  });
  return agg.size;
}

export type Shape = 'marketplace-manifest' | 'registry-api' | 'feed' | 'none' | 'disallowed' | 'unreachable';
export const SOURCE_CANDIDATE_STATUS = ['new', 'classified', 'awaiting-decision', 'promoted', 'rejected', 'retired', 'unrelated'] as const;

export interface SourceCandidate {
  id: string;
  target: string;
  status: (typeof SOURCE_CANDIDATE_STATUS)[number];
  shape: Shape | null;
  score: number | null;
  evidence: string[];
  dryRun: { entries: number; novel: number; requests: number; notes: string[] } | null;
  config: SourceConfig | null;
  configVersion: number | null;
  sourceId: string | null;
  decidedBy: string | null;
  reason: string | null;
  refs: { fromSource: string; kind: string; count: number; example: string | null }[];
}

export type SourceConfig = { type: 'marketplace'; repo: string } | { type: 'document'; doc: unknown };

const candId = (target: string) => `sc-${shortHash(target, 12)}`;

function mapCand(sys: Sys, r: any): SourceCandidate {
  return {
    id: r.id, target: r.target, status: r.status, shape: r.shape, score: r.score, evidence: pj(r.evidence, []), dryRun: pj(r.dry_run, null),
    config: pj(r.config, null), configVersion: r.config_version, sourceId: r.source_id, decidedBy: r.decided_by, reason: r.reason,
    refs: sys.db.all<any>('SELECT from_source, ref_kind, count, example_candidate FROM source_refs WHERE target=? ORDER BY count DESC', r.target).map((x) => ({ fromSource: x.from_source, kind: x.ref_kind, count: x.count, example: x.example_candidate })),
  };
}
export function listSourceCandidates(sys: Sys, f: { status?: string; limit?: number } = {}): SourceCandidate[] {
  return sys.db.all<any>(`SELECT * FROM source_candidates ${f.status ? 'WHERE status=?' : ''} ORDER BY COALESCE(score, 0) DESC, first_seen_at LIMIT ?`, ...(f.status ? [f.status] : []), f.limit ?? 50).map((r) => mapCand(sys, r));
}
export function getSourceCandidate(sys: Sys, idOrTarget: string): SourceCandidate | null {
  const r = sys.db.get<any>('SELECT * FROM source_candidates WHERE id=? OR target=? OR source_id=?', idOrTarget, idOrTarget, idOrTarget);
  return r ? mapCand(sys, r) : null;
}

export function proposeSourceCandidates(sys: Sys, known: { repos: Set<string>; hosts: Set<string> }, max = 200, now = nowIso()): number {
  const rows = sys.db.all<{ target: string; sources: number; total: number }>(
    `SELECT target, COUNT(DISTINCT from_source) AS sources, SUM(count) AS total FROM source_refs r
      WHERE NOT EXISTS (SELECT 1 FROM source_candidates c WHERE c.target = r.target)
      GROUP BY target ORDER BY sources DESC, total DESC, target LIMIT ?`,
    max * 4,
  );
  let added = 0;
  for (const r of rows) {
    if (added >= max) break;
    const [kind, value] = [r.target.slice(0, r.target.indexOf(':')), r.target.slice(r.target.indexOf(':') + 1)];
    if (kind === 'github' && known.repos.has(value)) continue;
    if (kind === 'host' && (known.hosts.has(value) || !publicName(value))) continue;
    sys.db.run('INSERT INTO source_candidates (id, target, status, score, first_seen_at, updated_at) VALUES (?,?,?,?,?,?)', candId(r.target), r.target, 'new', Math.round((r.sources * 10 + Math.log10(r.total + 1) * 5) * 10) / 10, now, now);
    added++;
  }
  return added;
}

export interface LoopBTools {
  githubGet: (path: string, accept?: string) => Promise<unknown>;
  httpGet: (url: string) => Promise<{ status: number; body: string; contentType: string } | { refused: string }>;
  connectorFor: (id: string, cfg: SourceConfig) => DiscoveryConnector;
}

export class TryLater extends Error {}
const temporary = (status: number) => status === 429 || status >= 500;
const said = (r: { status: number; body: string }) => (r.status === 599 ? r.body : `answered ${r.status}`);

function feedPath(html: string, host: string): string | null {
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const attribute = (name: string) => {
      const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
      return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replaceAll('&amp;', '&').trim();
    };
    const href = attribute('href');
    if (!href || !/^application\/(rss|atom)\+xml\b/i.test(attribute('type')) || !URL.canParse(href, `${host}/`)) continue;
    const u = new URL(href, `${host}/`);
    if (u.origin === host) return u.pathname + u.search;
  }
  return null;
}

export async function classifyCandidate(sys: Sys, c: SourceCandidate, t: LoopBTools): Promise<{ shape: Shape; evidence: string[]; config: SourceConfig | null }> {
  const [kind, value] = [c.target.slice(0, c.target.indexOf(':')), c.target.slice(c.target.indexOf(':') + 1)];
  if (kind === 'github') {
    const none = (why: string) => ({ shape: 'none' as const, evidence: [`github.com/${value}: ${why}`], config: null });
    let raw: string;
    try {
      raw = String(await t.githubGet(`/repos/${value}/contents/.claude-plugin/marketplace.json`, 'application/vnd.github.raw+json'));
    } catch (e) {
      const m = (e as Error).message;
      if (/rate limit/i.test(m)) throw e;
      if (/404|not found/i.test(m)) return none('no Claude Code marketplace manifest (not found)');
      throw new TryLater(`github.com/${value}: ${m.slice(0, 120)}`);
    }
    const manifest = pj<any>(raw, undefined);
    if (manifest === undefined) return none('.claude-plugin/marketplace.json is not valid JSON');
    if (!Array.isArray(manifest?.plugins)) return none('.claude-plugin/marketplace.json has no plugins list');
    return { shape: 'marketplace-manifest', evidence: [`github.com/${value} has .claude-plugin/marketplace.json with ${manifest.plugins.length} plugin entries`], config: { type: 'marketplace', repo: value } };
  }
  const host = `https://${value}`;
  const evidence: string[] = [];
  const api = await t.httpGet(`${host}/v0.1/servers?limit=1`);
  if ('refused' in api) evidence.push(api.refused);
  else if (api.status === 200 && /json/.test(api.contentType) && Array.isArray(pj<any>(api.body, null)?.servers)) {
    return { shape: 'registry-api', evidence: [`${host}/v0.1/servers answers in the official registry shape`], config: { type: 'document', doc: registryDoc(value, c.id) } };
  }
  const home = await t.httpGet(`${host}/`);
  if ('refused' in home) return { shape: 'disallowed', evidence: [...new Set([...evidence, home.refused])], config: null };
  if (temporary(home.status)) throw new TryLater(`${host}/ ${said(home)}`);
  if (home.status >= 400) return { shape: 'unreachable', evidence: [...evidence, `landing page answered ${home.status}`], config: null };
  const feed = feedPath(home.body, host);
  if (feed) return { shape: 'feed', evidence: [...evidence, `landing page names a feed at ${feed}`], config: { type: 'document', doc: feedDoc(value, c.id, feed) } };
  if ('status' in api && temporary(api.status)) throw new TryLater(`${host}/v0.1/servers ${said(api)}`);
  return { shape: 'none', evidence: [...evidence, 'no registry API, marketplace manifest or feed found'], config: null };
}

const idPart = (name: string, room: number) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, room).replace(/^-|-$/g, '')}-${shortHash(name.toLowerCase(), 8)}`;
const docId = (host: string) => `found-${idPart(host, 24)}`;
function registryDoc(host: string, cand: string): unknown {
  return {
    schema: 'synaptome.connector/v1', id: docId(host), version: 1, title: `${host} (MCP registry, found by source discovery)`,
    description: `A registry at ${host} that answers in the official MCP Registry API shape. Found through references (${cand}); metadata only.`,
    kind: 'registry', role: 'capabilities', host: `https://${host}`,
    access: { allowed: true, auth: 'none', checkedAt: nowIso().slice(0, 10), basis: 'robots.txt allowed /v0.1/servers when the source was classified; checked again before every request' },
    rate: { minIntervalMs: 1000, maxRequests: 50 },
    strategy: { type: 'json', path: '/v0.1/servers', query: { version: 'latest' }, items: 'servers', pagination: { type: 'cursor', param: 'cursor', next: 'metadata.nextCursor', sizeParam: 'limit', size: 100 } },
    map: { externalId: { field: 'server.name' }, kind: 'mcp-server', name: { field: 'server.name' }, description: { field: 'server.description' }, repo: { field: 'server.repository.url' }, version: { field: 'server.version' } },
  };
}
function feedDoc(host: string, cand: string, feedPath: string): unknown {
  return {
    schema: 'synaptome.connector/v1', id: docId(host), version: 1, title: `${host} (feed, found by source discovery)`,
    description: `The feed named by ${host}'s landing page, keeping entries about MCP servers, skills and agent plugins. Found through references (${cand}).`,
    kind: 'feed', role: 'reference', host: `https://${host}`,
    access: { allowed: true, auth: 'none', checkedAt: nowIso().slice(0, 10), basis: 'robots.txt allowed the feed when the source was classified; checked again before every request' },
    rate: { minIntervalMs: 2000, maxRequests: 5 },
    strategy: { type: 'feed', paths: [feedPath] },
    map: { externalId: { field: 'link' }, kind: 'mcp-server', name: { field: 'title' }, description: { field: 'description' }, url: { field: 'link' }, updatedAt: { field: 'pubDate' } },
    filter: { any: [{ field: 'name', tokens: ['mcp', 'skill', 'skills', 'plugin', 'agent'] }, { field: 'description', phrases: ['mcp server', 'model context protocol', 'claude code', 'agent skill'] }] },
  };
}

export async function dryRunCandidate(sys: Sys, c: SourceCandidate, t: LoopBTools): Promise<SourceCandidate['dryRun']> {
  const conn = t.connectorFor(`dry-${c.id}`, c.config!);
  const r = await conn.search({ mode: 'broad', limit: 200 });
  let novel = 0;
  for (const d of r.drafts) {
    const repo = linkedRepo(d);
    const known = repo
      ? sys.db.all<{ name: string; path: string | null }>("SELECT name, path FROM candidates WHERE lower(COALESCE(repo, json_extract(signals, '$.statedRepo')))=? AND kind=?", repo.toLowerCase(), d.kind).some((r) => sameUnit(r, d))
      : !!sys.db.get('SELECT 1 FROM candidates WHERE external_id=? LIMIT 1', d.externalId);
    if (!known) novel++;
  }
  return { entries: r.drafts.length, novel, requests: r.requests ?? 0, notes: (r.notes ?? []).slice(0, 4) };
}

export function admission(sys: Sys, c: SourceCandidate): { admit: boolean; why: string } {
  const policy = (sys.settings().discovery as any).sourceAdmission ?? 'ask';
  if (policy !== 'allow-listed-shapes') return { admit: false, why: 'standing source policy is "ask": a person decides (synaptome source promote / reject)' };
  if (!c.dryRun || c.dryRun.entries === 0) return { admit: false, why: 'the dry run found no entries' };
  if (c.shape === 'registry-api') return { admit: true, why: 'allow-listed shape: a registry implementing the official MCP Registry API' };
  if (c.shape === 'marketplace-manifest' && c.config?.type === 'marketplace') {
    const owner = c.config.repo.split('/')[0].toLowerCase();
    const official = sys.settings().policy.officialPublishers.map((p: string) => p.toLowerCase()).includes(owner);
    const verified = !!sys.db.get('SELECT 1 FROM publishers WHERE key=? AND verified=1', `github:${owner}`);
    if (official || verified) return { admit: true, why: `allow-listed shape: a marketplace manifest in a repository of ${official ? 'an official' : 'a registry-verified'} publisher (${owner})` };
    return { admit: false, why: `marketplace manifest, but ${owner} is neither an official nor a verified publisher: a person decides` };
  }
  return { admit: false, why: `shape "${c.shape}" is not admitted automatically` };
}

export function sourceIdFor(c: Pick<SourceCandidate, 'config'>): string {
  const cfg = c.config!;
  if (cfg.type === 'marketplace') return `mk-${idPart(cfg.repo, 28)}`;
  return String((cfg.doc as any).id);
}

const STANDING_POLICY = 'standing-source-policy';
export function promoteCandidate(sys: Sys, id: string, by: string, reason: string, now = nowIso()): SourceCandidate {
  const c = getSourceCandidate(sys, id);
  if (!c) throw new Error(`no source candidate ${id}`);
  if (!c.config) throw new Error(`${c.target} has no connector configuration (shape: ${c.shape ?? 'not classified'}); it cannot become a source`);
  if (by !== STANDING_POLICY || !admission(sys, c).admit) assertOwner(by, `Admitting the found source ${c.target}`);
  const sourceId = c.sourceId ?? sourceIdFor(c);
  const version = (sys.db.get<{ v: number }>('SELECT MAX(version) v FROM source_doc_versions WHERE source_id=?', sourceId)?.v ?? 0) + 1;
  sys.db.tx(() => {
    sys.db.run('INSERT INTO source_doc_versions (source_id, version, config, candidate_id, created_at, origin) VALUES (?,?,?,?,?,?)', sourceId, version, JSON.stringify(c.config), c.id, now, by);
    sys.db.run("UPDATE source_candidates SET status='promoted', source_id=?, config_version=?, decided_by=?, reason=?, updated_at=? WHERE id=?", sourceId, version, by, reason, now, c.id);
    listDisabled(sys, sourceId, false);
  });
  emit(sys.db, 'source.promoted', sourceId, { candidate: c.id, target: c.target, by, reason, version }, by);
  return getSourceCandidate(sys, c.id)!;
}

export function rejectCandidate(sys: Sys, id: string, by: string, reason: string, now = nowIso()) {
  const c = getSourceCandidate(sys, id);
  if (!c) throw new Error(`no source candidate ${id}`);
  sys.db.run("UPDATE source_candidates SET status='rejected', decided_by=?, reason=?, updated_at=? WHERE id=?", by, reason, now, c.id);
  emit(sys.db, 'source.rejected', c.id, { target: c.target, by, reason }, by);
}

export function retireSource(sys: Sys, sourceId: string, by: string, reason: string, now = nowIso()) {
  const n = sys.db.run("UPDATE source_candidates SET status='retired', decided_by=?, reason=?, updated_at=? WHERE source_id=? AND status='promoted'", by, reason, now, sourceId).changes;
  if (!Number(n)) throw new Error(`${sourceId} is not a source found by source discovery (built-in sources are switched off with: synaptome source disable)`);
  listDisabled(sys, sourceId, true);
  sys.db.run('UPDATE sources SET enabled=0 WHERE id=?', sourceId);
  emit(sys.db, 'source.retired', sourceId, { by, reason }, by);
}

export function promotedSources(sys: Sys): { sourceId: string; config: SourceConfig; candidateId: string; version: number }[] {
  return sys.db
    .all<any>("SELECT c.id, c.source_id, v.config, v.version FROM source_candidates c JOIN source_doc_versions v ON v.source_id = c.source_id AND v.version = c.config_version WHERE c.status='promoted'")
    .map((r) => ({ sourceId: r.source_id, config: pj(r.config, null as any), candidateId: r.id, version: r.version }));
}

export interface LoopBReport { proposed: number; classified: number; postponed: number; dryRuns: number; promoted: string[]; awaiting: string[]; unrelated: number; requests: number; stopped: string | null }

const ATTEMPTS = 5;
const FIRST_WAIT_MS = 6 * 3_600_000;

export async function runLoopB(sys: Sys, t: LoopBTools, o: { budget?: number; known: { repos: Set<string>; hosts: Set<string> }; now?: string; signal?: AbortSignal }): Promise<LoopBReport> {
  const now = o.now ?? nowIso();
  const budget = o.budget ?? 20;
  const scope: RequestScope = { count: 0, signal: o.signal };
  const report: LoopBReport = { proposed: proposeSourceCandidates(sys, o.known, Math.max(50, budget * 4), now), classified: 0, postponed: 0, dryRuns: 0, promoted: [], awaiting: [], unrelated: 0, requests: 0, stopped: null };
  const settle = (id: string, r: { shape: Shape; evidence: string[]; config: SourceConfig | null }) => {
    if (!r.config) report.unrelated++;
    sys.db.run('UPDATE source_candidates SET shape=?, evidence=?, config=?, status=?, updated_at=? WHERE id=?', r.shape, JSON.stringify(r.evidence), r.config ? JSON.stringify(r.config) : null, r.config ? 'classified' : 'unrelated', now, id);
  };
  const online = (since: string) => !!scope.answers || !!sys.db.get('SELECT 1 FROM source_checks WHERE ok=1 AND requests>0 AND at>=? LIMIT 1', since);
  const postpone = (row: { id: string; attempts: number; updated_at: string }, why: string) => {
    const attempts = online(row.updated_at) ? row.attempts + 1 : row.attempts;
    if (attempts >= ATTEMPTS) return settle(row.id, { shape: 'unreachable', evidence: [`${why} (given up after ${attempts} attempts)`], config: null });
    report.postponed++;
    sys.db.run('UPDATE source_candidates SET attempts=?, next_try_at=?, evidence=?, updated_at=? WHERE id=?', attempts, new Date(Date.parse(now) + FIRST_WAIT_MS * 2 ** Math.max(0, attempts - 1)).toISOString(), JSON.stringify([why]), now, row.id);
  };
  const consider = async (id: string) => {
    const found = getSourceCandidate(sys, id)!;
    const cls = await classifyCandidate(sys, found, t);
    report.classified++;
    settle(id, cls);
    if (!cls.config) return;
    const fresh = getSourceCandidate(sys, id)!;
    let dry: SourceCandidate['dryRun'];
    try {
      dry = await dryRunCandidate(sys, fresh, t);
      report.dryRuns++;
    } catch (e) {
      if (/rate limit/i.test((e as Error).message)) throw e;
      dry = { entries: 0, novel: 0, requests: 0, notes: [`dry run failed: ${(e as Error).message}`] };
    }
    sys.db.run('UPDATE source_candidates SET dry_run=?, updated_at=? WHERE id=?', JSON.stringify(dry), now, id);
    const decided = admission(sys, { ...fresh, dryRun: dry });
    if (decided.admit) {
      report.promoted.push(promoteCandidate(sys, id, STANDING_POLICY, decided.why, now).sourceId!);
      return;
    }
    sys.db.run("UPDATE source_candidates SET status='awaiting-decision', reason=?, updated_at=? WHERE id=?", decided.why, now, id);
    report.awaiting.push(found.target);
  };
  const due = sys.db.all<{ id: string; attempts: number; updated_at: string }>("SELECT id, attempts, updated_at FROM source_candidates WHERE status IN ('new', 'classified') AND (next_try_at IS NULL OR next_try_at <= ?) ORDER BY COALESCE(score, 0) DESC, first_seen_at, target LIMIT ?", now, budget);
  const failed: { row: (typeof due)[number]; why: string }[] = [];
  await withRequests(scope, async () => {
    for (const row of due) {
      if (o.signal?.aborted) break;
      try {
        await consider(row.id);
      } catch (e) {
        const why = (e as Error).message;
        if (/rate limit/i.test(why)) {
          report.stopped = why;
          break;
        }
        if (!o.signal?.aborted) failed.push({ row, why });
      }
    }
  });
  for (const { row, why } of failed) postpone(row, why);
  report.requests = scope.count;
  if (report.awaiting.length) notify(sys, { level: 'action', kind: 'source-candidate', title: `${report.awaiting.length} new source(s) found, waiting for a decision`, body: 'Review them with: synaptome sources candidates --status awaiting-decision', dedupeKey: `loopb:awaiting:${now.slice(0, 10)}` });
  emit(sys.db, 'source.discovery', 'loop-b', { ...report }, 'loop-b');
  return report;
}
