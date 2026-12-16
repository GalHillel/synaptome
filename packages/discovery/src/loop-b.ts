import crypto from 'node:crypto';
import { type CandidateDraft, type DiscoveryConnector, type Sys, emit, notify, nowIso } from '@synaptome/core';
import { type ConnectorRegistry, sameUnit } from './index';

/* =====================================================================
 * Loop B: new sources found from references, not hardcoded (plan NG §4, M5).
 *
 *   scan drafts ──refs──▶ source_refs ──unknown target──▶ source_candidates
 *        ▲                                                   │ classify (robots, well-known descriptors only)
 *        │                                                   │ dry run (read-only, capped)
 *        └──── registered source ◀── promote (standing source policy, or a person) ◀┘
 *
 * A reference is a repository or host that a scanned entry points at. A target that is not already a source becomes a
 * candidate. The classifier reads only what tells it what the target is: for a GitHub repository, whether it has a
 * Claude Code marketplace manifest; for a host, robots.txt and the well-known descriptors robots.txt allows (a registry
 * API answering in the official registry shape, a feed). A candidate of an allow-listed shape is dry-run (a capped,
 * read-only search) and then admitted by the standing source policy when the owner turned it on
 * (`discovery.sourceAdmission: allow-listed-shapes`), otherwise it waits in quarantine for a person. A source never
 * sets its own trust: every admitted source is unofficial. Admitted sources are versioned (connector configuration
 * per version) and can be retired.
 * ===================================================================== */

export type RefKind = 'repository' | 'homepage';
export interface SourceRef { target: string; kind: RefKind; candidateId?: string }

const GH_REPO = /^[\w.-]+\/[\w.-]+$/;
/** Hosts that are code or package hosts, social sites or documentation platforms: never a catalog by themselves. */
const NOT_CATALOGS = new Set(['github.com', 'www.github.com', 'gitlab.com', 'bitbucket.org', 'npmjs.com', 'www.npmjs.com', 'pypi.org', 'crates.io', 'twitter.com', 'x.com', 'www.youtube.com', 'youtube.com', 'linkedin.com', 'www.linkedin.com', 'discord.gg', 'discord.com', 'medium.com', 'docs.google.com', 'raw.githubusercontent.com', 'gist.github.com', 'en.wikipedia.org']);

/** The references in one draft: its repository, and its homepage when that is on another host than the source. */
export function refsOf(d: CandidateDraft, sourceHost?: string): SourceRef[] {
  const out: SourceRef[] = [];
  if (d.repo && GH_REPO.test(d.repo)) out.push({ target: `github:${d.repo.toLowerCase()}`, kind: 'repository' });
  if (d.url) {
    try {
      const u = new URL(d.url);
      const host = u.hostname.toLowerCase();
      if (u.protocol === 'https:' && host !== sourceHost && !NOT_CATALOGS.has(host)) out.push({ target: `host:${host}`, kind: 'homepage' });
    } catch {
      /* not a URL */
    }
  }
  return out;
}

/** Aggregated per target, source and kind (bounded: one row per triple, a count and an example). */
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

/* ---------- candidates ---------- */

export type Shape = 'marketplace-manifest' | 'registry-api' | 'feed' | 'none' | 'disallowed' | 'unreachable';
export interface SourceCandidate {
  id: string;
  target: string;
  status: 'new' | 'classified' | 'awaiting-decision' | 'promoted' | 'rejected' | 'retired' | 'unrelated';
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

/** What a promoted candidate becomes: a marketplace connector for one repository, or a connector document. */
export type SourceConfig = { type: 'marketplace'; repo: string } | { type: 'document'; doc: unknown };

const candId = (target: string) => `sc-${crypto.createHash('sha256').update(target).digest('hex').slice(0, 12)}`;
const pj = <T>(s: string | null | undefined, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};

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

/**
 * Targets referenced by scans that are not known sources yet become candidates, most referenced first (references from
 * several sources count more than many from one). Known: a registered source covers that repository or host.
 */
export function proposeSourceCandidates(sys: Sys, reg: ConnectorRegistry, known: { repos: Set<string>; hosts: Set<string> }, max = 200, now = nowIso()): number {
  const rows = sys.db.all<{ target: string; sources: number; total: number }>(
    `SELECT target, COUNT(DISTINCT from_source) AS sources, SUM(count) AS total FROM source_refs r
      WHERE NOT EXISTS (SELECT 1 FROM source_candidates c WHERE c.target = r.target)
      GROUP BY target ORDER BY sources DESC, total DESC LIMIT ?`,
    max * 4,
  );
  let added = 0;
  for (const r of rows) {
    if (added >= max) break;
    const [kind, value] = [r.target.slice(0, r.target.indexOf(':')), r.target.slice(r.target.indexOf(':') + 1)];
    if (kind === 'github' && known.repos.has(value)) continue;
    if (kind === 'host' && known.hosts.has(value)) continue;
    sys.db.run('INSERT INTO source_candidates (id, target, status, score, first_seen_at, updated_at) VALUES (?,?,?,?,?,?)', candId(r.target), r.target, 'new', Math.round((r.sources * 10 + Math.log10(r.total + 1) * 5) * 10) / 10, now, now);
    added++;
  }
  void reg;
  return added;
}

/* ---------- classification and dry run ---------- */

export interface LoopBTools {
  /** GET a GitHub API path through the authenticated client (same rate limits as the GitHub source). */
  githubGet: (path: string, accept?: string) => Promise<unknown>;
  /** Robots-checked GET of an https URL; returns null when robots.txt disallows it (no request made then). */
  httpGet: (url: string) => Promise<{ status: number; body: string; contentType: string } | null>;
  /** Builds a connector for a configuration, for a dry run or for registration. */
  connectorFor: (id: string, cfg: SourceConfig) => DiscoveryConnector;
}

export async function classifyCandidate(sys: Sys, c: SourceCandidate, t: LoopBTools): Promise<{ shape: Shape; evidence: string[]; config: SourceConfig | null }> {
  const [kind, value] = [c.target.slice(0, c.target.indexOf(':')), c.target.slice(c.target.indexOf(':') + 1)];
  if (kind === 'github') {
    try {
      const raw = String(await t.githubGet(`/repos/${value}/contents/.claude-plugin/marketplace.json`, 'application/vnd.github.raw+json'));
      const j = JSON.parse(raw);
      if (Array.isArray(j?.plugins)) return { shape: 'marketplace-manifest', evidence: [`github.com/${value} has .claude-plugin/marketplace.json with ${j.plugins.length} plugin entries`], config: { type: 'marketplace', repo: value } };
      return { shape: 'none', evidence: [`github.com/${value}: .claude-plugin/marketplace.json has no plugins list`], config: null };
    } catch (e) {
      const m = (e as Error).message;
      if (/rate limit/i.test(m)) throw e;
      return { shape: 'none', evidence: [`github.com/${value}: no Claude Code marketplace manifest (${/404|not found/i.test(m) ? 'not found' : m.slice(0, 80)})`], config: null };
    }
  }
  const host = `https://${value}`;
  const evidence: string[] = [];
  // A registry implementing the official MCP Registry API.
  const reg = await t.httpGet(`${host}/v0.1/servers?limit=1`);
  if (reg === null) evidence.push('robots.txt disallows /v0.1/servers');
  else if (reg.status === 200 && /json/.test(reg.contentType)) {
    const j = pj<any>(reg.body, null);
    if (Array.isArray(j?.servers)) {
      evidence.push(`${host}/v0.1/servers answers in the official registry shape`);
      return { shape: 'registry-api', evidence, config: { type: 'document', doc: registryDoc(value, c.id) } };
    }
  }
  // A feed named in the landing page.
  const home = await t.httpGet(`${host}/`);
  if (home === null) return { shape: 'disallowed', evidence: [...evidence, 'robots.txt disallows the landing page'], config: null };
  if (home.status >= 400) return { shape: 'unreachable', evidence: [...evidence, `landing page answered ${home.status}`], config: null };
  const feed = /<link[^>]+type="application\/(?:rss|atom)\+xml"[^>]*href="([^"]+)"/i.exec(home.body)?.[1];
  if (feed) {
    const u = new URL(feed, `${host}/`);
    if (u.origin === host) {
      evidence.push(`landing page names a feed at ${u.pathname}`);
      return { shape: 'feed', evidence, config: { type: 'document', doc: feedDoc(value, c.id, u.pathname + u.search) } };
    }
  }
  return { shape: 'none', evidence: [...evidence, 'no registry API, marketplace manifest or feed found'], config: null };
}

const docId = (host: string) => `found-${host.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30)}`;
function registryDoc(host: string, cand: string): unknown {
  return {
    schema: 'synaptome.connector/v1', id: docId(host), version: 1, title: `${host} (MCP registry, found by source discovery)`,
    description: `A registry at ${host} that answers in the official MCP Registry API shape. Found through references (${cand}); metadata only.`,
    kind: 'registry', role: 'capabilities', host: `https://${host}`,
    access: { allowed: true, auth: 'none', checkedAt: nowIso().slice(0, 10), basis: 'robots.txt allowed /v0.1/servers when the source was classified; checked again before every request' },
    rate: { minIntervalMs: 1000, maxRequests: 50 },
    strategy: { type: 'json', path: '/v0.1/servers', query: { version: 'latest' }, items: 'servers', pagination: { type: 'cursor', param: 'cursor', next: 'metadata.nextCursor', sizeParam: 'limit', size: 100 } },
    // Withdrawn-entry status sits under a metadata key with dots and a slash, which a field path cannot name; a
    // registry found this way is tracked without it (the official registry's own connector reads it).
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

/** A capped, read-only search through the would-be connector; nothing is stored. Novel: entries not already known. */
export async function dryRunCandidate(sys: Sys, c: SourceCandidate, t: LoopBTools): Promise<SourceCandidate['dryRun']> {
  const conn = t.connectorFor(`dry-${c.id}`, c.config!);
  const r = await conn.search({ mode: 'broad', limit: 200 });
  let novel = 0;
  for (const d of r.drafts) {
    // Known: the same unit already exists from any source (same rule as duplicate detection).
    const known = d.repo
      ? sys.db.all<{ name: string; path: string | null }>('SELECT name, path FROM candidates WHERE lower(repo)=? AND kind=?', d.repo.toLowerCase(), d.kind).some((r) => sameUnit(r, d))
      : !!sys.db.get('SELECT 1 FROM candidates WHERE external_id=? LIMIT 1', d.externalId);
    if (!known) novel++;
  }
  return { entries: r.drafts.length, novel, requests: r.requests ?? 0, notes: (r.notes ?? []).slice(0, 4) };
}

/* ---------- admission, retirement, versions ---------- */

/** The standing source policy (plan §5): admit metadata-only sources of an allow-listed shape when the owner turned it on. */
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

/** Stable id of the source a candidate becomes. */
export function sourceIdFor(c: Pick<SourceCandidate, 'config'>): string {
  const cfg = c.config!;
  if (cfg.type === 'marketplace') return `mk-${cfg.repo.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 48);
  return String((cfg.doc as any).id);
}

export function promoteCandidate(sys: Sys, id: string, by: string, reason: string, now = nowIso()): SourceCandidate {
  const c = getSourceCandidate(sys, id);
  if (!c) throw new Error(`no source candidate ${id}`);
  if (!c.config) throw new Error(`${c.target} has no connector configuration (shape: ${c.shape ?? 'not classified'}); it cannot become a source`);
  const sourceId = sourceIdFor(c);
  const version = (sys.db.get<{ v: number }>('SELECT MAX(version) v FROM source_doc_versions WHERE source_id=?', sourceId)?.v ?? 0) + 1;
  sys.db.tx(() => {
    sys.db.run('INSERT INTO source_doc_versions (source_id, version, config, candidate_id, created_at, origin) VALUES (?,?,?,?,?,?)', sourceId, version, JSON.stringify(c.config), c.id, now, by);
    sys.db.run("UPDATE source_candidates SET status='promoted', source_id=?, config_version=?, decided_by=?, reason=?, updated_at=? WHERE id=?", sourceId, version, by, reason, now, c.id);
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

/** Retires a source found by Loop B: it stops being registered; its candidates stay, with their history. */
export function retireSource(sys: Sys, sourceId: string, by: string, reason: string, now = nowIso()) {
  const n = sys.db.run("UPDATE source_candidates SET status='retired', decided_by=?, reason=?, updated_at=? WHERE source_id=? AND status='promoted'", by, reason, now, sourceId).changes;
  if (!Number(n)) throw new Error(`${sourceId} is not a source found by source discovery (built-in sources are switched off with: synaptome source disable)`);
  sys.db.run('UPDATE sources SET enabled=0 WHERE id=?', sourceId);
  emit(sys.db, 'source.retired', sourceId, { by, reason }, by);
}

/** Promoted candidates, as connectors to register (each at its current configuration version). */
export function promotedSources(sys: Sys): { sourceId: string; config: SourceConfig; candidateId: string; version: number }[] {
  return sys.db
    .all<any>("SELECT c.id, c.source_id, v.config, v.version FROM source_candidates c JOIN source_doc_versions v ON v.source_id = c.source_id AND v.version = c.config_version WHERE c.status='promoted'")
    .map((r) => ({ sourceId: r.source_id, config: pj(r.config, null as any), candidateId: r.id, version: r.version }));
}

/* ---------- one Loop B pass ---------- */

export interface LoopBReport { proposed: number; classified: number; dryRuns: number; promoted: string[]; awaiting: string[]; unrelated: number; requestsNote: string }

/**
 * Proposes candidates from recorded references, classifies up to `budget` of them (most referenced first), dry-runs the
 * ones of a usable shape, and applies the standing source policy. Read-only towards the targets; bounded by `budget`.
 */
export async function runLoopB(sys: Sys, reg: ConnectorRegistry, t: LoopBTools, o: { budget?: number; known: { repos: Set<string>; hosts: Set<string> }; now?: string } = { known: { repos: new Set(), hosts: new Set() } }): Promise<LoopBReport> {
  const now = o.now ?? nowIso();
  const report: LoopBReport = { proposed: proposeSourceCandidates(sys, reg, o.known, Math.max(50, (o.budget ?? 20) * 4), now), classified: 0, dryRuns: 0, promoted: [], awaiting: [], unrelated: 0, requestsNote: '' };
  for (const c of listSourceCandidates(sys, { status: 'new', limit: o.budget ?? 20 })) {
    const cls = await classifyCandidate(sys, c, t);
    report.classified++;
    const status = cls.config ? 'classified' : 'unrelated';
    if (!cls.config) report.unrelated++;
    sys.db.run('UPDATE source_candidates SET shape=?, evidence=?, config=?, status=?, updated_at=? WHERE id=?', cls.shape, JSON.stringify(cls.evidence), cls.config ? JSON.stringify(cls.config) : null, status, now, c.id);
    if (!cls.config) continue;
    const fresh = getSourceCandidate(sys, c.id)!;
    let dry: SourceCandidate['dryRun'] = null;
    try {
      dry = await dryRunCandidate(sys, fresh, t);
      report.dryRuns++;
    } catch (e) {
      dry = { entries: 0, novel: 0, requests: 0, notes: [`dry run failed: ${(e as Error).message}`] };
    }
    sys.db.run('UPDATE source_candidates SET dry_run=?, updated_at=? WHERE id=?', JSON.stringify(dry), now, c.id);
    const decided = admission(sys, { ...fresh, dryRun: dry });
    if (decided.admit) {
      const p = promoteCandidate(sys, c.id, 'standing-source-policy', decided.why, now);
      report.promoted.push(p.sourceId!);
    } else {
      sys.db.run("UPDATE source_candidates SET status='awaiting-decision', reason=?, updated_at=? WHERE id=?", decided.why, now, c.id);
      report.awaiting.push(c.target);
    }
  }
  if (report.awaiting.length) notify(sys, { level: 'action', kind: 'source-candidate', title: `${report.awaiting.length} new source(s) found, waiting for a decision`, body: `Review them with: synaptome sources candidates --status awaiting-decision`, dedupeKey: `loopb:awaiting:${now.slice(0, 10)}` });
  emit(sys.db, 'source.discovery', 'loop-b', { ...report }, 'loop-b');
  return report;
}
