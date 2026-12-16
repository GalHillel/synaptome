import type { CandidateDraft, DiscoveryConnector, SearchRequest, SearchResult } from '@synaptome/core';
import { PRODUCT } from '@synaptome/core';
import type { FetchLike } from './github-api';

const BASE = 'https://registry.modelcontextprotocol.io';
const META = 'io.modelcontextprotocol.registry/official';

/** Official MCP registry (documented public REST API, cursor-paginated). Lists metadata, not source code. */
export function createMcpRegistryConnector(opts: { fetchImpl?: FetchLike; base?: string; fullSyncMaxRequests?: number } = {}): DiscoveryConnector {
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const base = opts.base ?? BASE;
  // A full sync reads 100 entries per request; 1,000 requests cover 100,000 servers. Measured 2026-11-17: more than
  // 30,000 latest-version entries (a 300-page budget stopped short and the sync was reported partial, as it must be).
  // If the registry outgrows the budget, the sync is reported as not finished, never as complete.
  const fullSyncMaxRequests = opts.fullSyncMaxRequests ?? 1000;
  async function get(pathAndQuery: string) {
    const res = await f(`${base}${pathAndQuery}`, { headers: { Accept: 'application/json', 'User-Agent': PRODUCT.userAgent } });
    if (res.status === 429) throw new Error('MCP registry rate limit reached; try again later');
    if (!res.ok) throw new Error(`MCP registry responded ${res.status}`);
    return JSON.parse(await res.text()) as { servers: any[]; metadata?: { nextCursor?: string; count?: number } };
  }
  const toDraft = (entry: any): CandidateDraft | null => {
    const s = entry.server ?? entry;
    const meta = entry._meta?.[META] ?? {};
    if (!s?.name) return null;
    // Withdrawn entries are returned labelled, not dropped: the scan adds none of them as new, but a known server that
    // was deprecated or deleted upstream must be noticed (plan §3: deprecated/deleted reflected).
    const upstreamStatus: 'active' | 'deprecated' | 'deleted' = meta.status === 'deprecated' || meta.status === 'deleted' ? meta.status : 'active';
    const repoUrl: string = s.repository?.url ?? '';
    const gh = /github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(repoUrl);
    const packages: any[] = s.packages ?? [];
    const remotes: any[] = s.remotes ?? [];
    const needsSecret = JSON.stringify([packages, remotes]).includes('"isSecret":true');
    return {
      externalId: s.name,
      kind: 'mcp-server',
      name: s.title || s.name,
      description: s.description ?? '',
      url: repoUrl || s.websiteUrl || `${base}/v0.1/servers?search=${encodeURIComponent(s.name)}`,
      repo: gh?.[1],
      publisher: String(s.name).split('/')[0],
      upstreamVersion: s.version,
      upstreamStatus,
      publishedAt: meta.publishedAt,
      pushedAt: meta.updatedAt ?? meta.publishedAt,
      topics: ['mcp', ...packages.map((p) => String(p.registryType ?? p.registry_type ?? '')).filter(Boolean)],
      signals: { remotes: remotes.length, packages: packages.length, transport: [...new Set([...remotes.map((r) => r.type), ...packages.map((p) => p.transport?.type)])].filter(Boolean).join(','), needsSecret },
      raw: { server: s },
    };
  };

  return {
    id: 'mcp-registry',
    kind: 'registry',
    title: 'Official MCP Registry',
    description: 'registry.modelcontextprotocol.io — server metadata published by maintainers. Implementation code is not hosted here, so every entry is treated as executable and needs approval.',
    official: true,
    supportsFullSync: true,

    async health() {
      try {
        const r = await get('/v0.1/servers?limit=1');
        return { ok: Array.isArray(r.servers), authenticated: false, detail: 'public API reachable (no authentication required)' };
      } catch (e: any) {
        return { ok: false, authenticated: false, detail: e?.message ?? String(e) };
      }
    },

    async search(req: SearchRequest): Promise<SearchResult> {
      const cursor: { next: string; lastIncremental: string; fullResume?: string; fullStartedAt?: string; fullPages?: number } = { next: '', lastIncremental: '', ...(req.cursor ?? {}) };
      const notes: string[] = [];
      // Walks pages (up to 100 entries each) until the requested number of items, the end of the registry, or the
      // per-scan request cap (plan NG, M1: one small first page per scan made the registry look like 15 servers).
      // A full sync walks from the beginning to the end of the registry (its own walk; the broad cursor is left alone).
      const full = req.mode === 'full' && !req.query;
      // An incremental scan reads every update in its window (bounded by requests, not by the per-query item count):
      // stopping at the item count left the window unfinished, so the next scan repeated it and never completed.
      const incremental = req.mode === 'incremental' && !req.query;
      const wanted = full || incremental ? Number.POSITIVE_INFINITY : Math.max(1, req.limit);
      const maxRequests = full ? fullSyncMaxRequests : incremental ? 100 : 20;
      const startedAt = new Date().toISOString();
      const drafts: CandidateDraft[] = [];
      let delivered = 0;
      let entries = 0;
      let requests = 0;
      // An interrupted full sync resumes after its last stored page (checkpoint), not from the start.
      const resumed = full && !!cursor.fullResume;
      let pageCursor = full ? cursor.fullResume ?? '' : req.query || req.mode === 'incremental' ? '' : cursor.next;
      if (full && !resumed) {
        cursor.fullStartedAt = startedAt;
        cursor.fullPages = 0;
      }
      let stoppedByRequest = false;
      let ended = false;
      const seenCursors = new Set<string>();
      const seenIds = new Set<string>();
      while (drafts.length < wanted && requests < maxRequests) {
        if (req.signal?.aborted) {
          stoppedByRequest = true;
          break;
        }
        if (pageCursor && seenCursors.has(pageCursor)) break; // a registry that repeats a cursor would loop forever
        if (pageCursor) seenCursors.add(pageCursor);
        const params = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, wanted - drafts.length))), version: 'latest' });
        if (req.query) params.set('search', req.query);
        if (req.mode === 'incremental' && !req.query) params.set('updated_since', cursor.lastIncremental || new Date(Date.now() - 7 * 864e5).toISOString());
        if (pageCursor) params.set('cursor', pageCursor);
        const r = await get(`/v0.1/servers?${params}`);
        requests++;
        entries += r.servers.length;
        const page: CandidateDraft[] = [];
        for (const d of r.servers.map(toDraft)) if (d && !seenIds.has(d.externalId)) seenIds.add(d.externalId), page.push(d);
        pageCursor = r.metadata?.nextCursor ?? '';
        if (full && req.onPage) {
          // Checkpoint: this page and the cursor after it are stored together by the scan.
          cursor.fullPages = (cursor.fullPages ?? 0) + 1;
          cursor.fullResume = pageCursor;
          req.onPage({ drafts: page, cursor: { ...cursor } });
          delivered += page.length;
        } else drafts.push(...page);
        if (!pageCursor || !r.servers.length) {
          ended = true;
          break;
        }
      }
      if (req.mode === 'broad' && !req.query) {
        cursor.next = ended ? '' : pageCursor;
        notes.push(ended ? 'reached the end of the registry; the next broad scan starts from the beginning' : 'registry walk continues from the stored cursor on the next broad scan');
      }
      // Incremental: the next window starts when this one started, and only once every page was read.
      if (req.mode === 'incremental' && !req.query && ended) cursor.lastIncremental = startedAt;
      if (req.mode === 'incremental' && !ended) notes.push('more updates than this scan could read; the next incremental scan repeats the same window');
      const withdrawn = drafts.filter((d) => d.upstreamStatus !== 'active').length;
      notes.push(`${requests} page(s), ${entries} entries returned${delivered ? ` (${delivered} stored page by page)` : `, ${drafts.length - withdrawn} active and ${withdrawn} withdrawn upstream`} (latest versions)`);
      if (full) {
        const since = cursor.fullStartedAt ? ` (walk started ${cursor.fullStartedAt.slice(0, 16)}${resumed ? ', resumed after an interruption' : ''}; ${cursor.fullPages ?? requests} page(s) in all)` : '';
        if (ended) {
          notes.push(`full sync reached the end of the registry${since}`);
          // Everything updated before the walk started has been read: incremental scans continue from there.
          if (cursor.fullStartedAt && (!cursor.lastIncremental || cursor.lastIncremental < cursor.fullStartedAt)) cursor.lastIncremental = cursor.fullStartedAt;
          delete cursor.fullResume;
          delete cursor.fullStartedAt;
          delete cursor.fullPages;
        } else notes.push(stoppedByRequest ? `full sync paused on request after ${requests} page(s); the next full scan resumes there` : `full sync stopped after ${requests} page(s): request budget reached; the next full scan resumes there`);
        if (!req.onPage && !ended) delete cursor.fullResume; // without page checkpoints nothing was stored page by page
      }
      const stoppedEarly = full ? (ended ? undefined : stoppedByRequest ? 'stopped on request before the end of the registry' : `request budget of ${maxRequests} page(s) reached before the end of the registry`) : stoppedByRequest ? 'stopped on request' : !ended && req.mode !== 'broad' ? 'item or request limit reached before the end of the updates' : undefined;
      return { drafts, cursor, notes, requests, stoppedEarly };
    },

    async fetchPackage(c) {
      const server = c.raw?.server;
      if (!server) throw new Error('MCP registry candidate has no stored server record');
      const content = JSON.stringify(server, null, 2);
      return {
        files: [{ path: 'server.json', content, size: Buffer.byteLength(content) }],
        skipped: [{ path: '(server implementation)', reason: 'the registry lists metadata only; implementation source was not fetched or reviewed' }],
        provenance: { url: `${base}/v0.1/servers?search=${encodeURIComponent(c.externalId)}`, method: 'mcp-registry-api: published server record', verified: true },
      };
    },

    async checkUpdate(c) {
      const r = await get(`/v0.1/servers?${new URLSearchParams({ search: c.externalId, version: 'latest', limit: '20' })}`);
      const hit = r.servers.map((e) => e.server ?? e).find((s) => s.name === c.externalId);
      if (!hit) return { changed: false, detail: 'entry no longer listed' };
      return hit.version !== c.upstreamVersion ? { changed: true, version: hit.version, detail: `registry version ${c.upstreamVersion} -> ${hit.version}` } : { changed: false, version: hit.version, detail: 'up to date' };
    },
  };
}
