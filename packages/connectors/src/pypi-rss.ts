import { type CandidateDraft, type DiscoveryConnector, PRODUCT, type SearchRequest, type SearchResult } from '@synaptome/core';
import type { FetchLike } from './github-api';

const BASE = 'https://pypi.org';
/** The two feeds PyPI documents for following new and updated projects. */
const FEEDS = ['/rss/packages.xml', '/rss/updates.xml'] as const;

/** One feed item, as published. The item's author field (an e-mail address) is never read. */
export interface FeedItem { title: string; link: string; description: string; pubDate: string }

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
const tag = (item: string, name: string) => decode(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? '');

/** Reads the items of an RSS 2.0 feed (title, link, description, date only). */
export function parseFeed(xml: string): FeedItem[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => ({ title: tag(m[1], 'title'), link: tag(m[1], 'link'), description: tag(m[1], 'description'), pubDate: tag(m[1], 'pubDate') }));
}

/** Project name and version from a feed link: https://pypi.org/project/<name>/[<version>/] */
export function projectOf(link: string): { name: string; version?: string } | null {
  const m = /^https:\/\/pypi\.org\/project\/([^/]+)\/(?:([^/]+)\/)?$/.exec(link);
  return m ? { name: m[1], version: m[2] } : null;
}

/**
 * A capability, not a library: only packages that describe themselves as MCP servers (or Model Context Protocol
 * tooling) are kept; everything else in the feeds is ignored (plan §4: a package is a capability only with a
 * recognisable entry point; otherwise it is at most a signal).
 */
export function isMcpPackage(name: string, description: string): boolean {
  const n = name.toLowerCase();
  const d = description.toLowerCase();
  return /(^|[-_.])mcp([-_.]|$)/.test(n) || /\bmcp server\b|\bmcp-server\b|model context protocol/.test(d) || (/\bmcp\b/.test(d) && /\b(server|claude|tool|agent)s?\b/.test(d));
}

/**
 * PyPI, through its documented RSS feeds only (plan NG §3: robots.txt disallows /pypi/*\/json and /search, not /rss/).
 * New and updated projects are read from the two site-wide feeds; MCP servers among them become metadata-only
 * candidates. Nothing else on PyPI is requested, no package is downloaded, and the author e-mail in each item is never
 * stored. The feeds hold the latest 40 and 100 items, so this source finds what appears while it is polled; it cannot
 * be walked completely.
 */
export function createPypiRssConnector(opts: { fetchImpl?: FetchLike; base?: string } = {}): DiscoveryConnector {
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const base = opts.base ?? BASE;
  async function feed(path: string, etag?: string): Promise<{ status: 'fresh' | 'unchanged'; xml: string; etag?: string }> {
    const headers: Record<string, string> = { Accept: 'application/rss+xml, application/xml, text/xml', 'User-Agent': PRODUCT.userAgent };
    if (etag) headers['If-None-Match'] = etag;
    const res = await f(`${base}${path}`, { headers });
    if (res.status === 304) return { status: 'unchanged', xml: '', etag };
    if (res.status === 429) throw new Error('PyPI rate limit reached; try again later');
    if (!res.ok) throw new Error(`PyPI feed ${path} responded ${res.status}`);
    return { status: 'fresh', xml: await res.text(), etag: res.headers.get('etag') ?? undefined };
  }
  const toDraft = (it: FeedItem): CandidateDraft | null => {
    const p = projectOf(it.link);
    if (!p || !isMcpPackage(p.name, it.description)) return null;
    const when = Date.parse(it.pubDate);
    return {
      externalId: p.name.toLowerCase(),
      kind: 'mcp-server',
      name: p.name,
      description: it.description,
      url: `${base}/project/${p.name}/`,
      upstreamVersion: p.version,
      pushedAt: Number.isFinite(when) ? new Date(when).toISOString() : undefined,
      topics: ['mcp', 'pypi', 'python'],
      licenseEvidence: 'PyPI feed items do not state a licence',
      signals: { feed: p.version ? 'updates' : 'new' },
      raw: { link: it.link, title: it.title, description: it.description, pubDate: it.pubDate },
    };
  };

  return {
    id: 'pypi',
    kind: 'package-registry',
    title: 'PyPI (new and updated MCP servers, RSS)',
    description: 'Python packages that describe themselves as MCP servers, read only from the documented PyPI RSS feeds of new and updated projects. Metadata only; no package is downloaded.',
    official: false,
    terms: { allowed: true, basis: 'pypi.org/robots.txt allows /rss/ (it disallows /pypi/*/json, /search and /simple/, which are never requested); the feeds are the documented PyPI way to follow new and updated projects', checkedAt: '2026-11-17' },

    async health() {
      try {
        const r = await feed(FEEDS[0]);
        return { ok: r.status === 'unchanged' || parseFeed(r.xml).length > 0, authenticated: false, detail: 'RSS feeds reachable (no authentication required)' };
      } catch (e: any) {
        return { ok: false, authenticated: false, detail: e?.message ?? String(e) };
      }
    },

    async search(req: SearchRequest): Promise<SearchResult> {
      const cursor: { etags: Record<string, string> } = { etags: {}, ...(req.cursor ?? {}) };
      const notes: string[] = [];
      const drafts: CandidateDraft[] = [];
      const seen = new Set<string>();
      let requests = 0;
      let items = 0;
      const q = req.query?.toLowerCase();
      for (const path of FEEDS) {
        // Need-driven scans filter the same feeds by the query; they never use the PyPI search, which robots.txt disallows.
        const r = await feed(path, req.mode === 'incremental' ? cursor.etags[path] : undefined);
        requests++;
        if (r.etag) cursor.etags[path] = r.etag;
        if (r.status === 'unchanged') {
          notes.push(`${path}: unchanged since the last scan`);
          continue;
        }
        const list = parseFeed(r.xml);
        items += list.length;
        for (const it of list) {
          const d = toDraft(it);
          if (!d || seen.has(d.externalId)) continue;
          if (q && !`${d.name} ${d.description}`.toLowerCase().includes(q)) continue;
          seen.add(d.externalId);
          drafts.push(d);
          if (drafts.length >= req.limit) break;
        }
      }
      notes.push(`${requests} feed request(s), ${items} item(s) read, ${drafts.length} MCP server(s) kept; the feeds show only the latest items, so this source finds what appears while it is scanned regularly`);
      return { drafts, cursor, notes, requests };
    },

    async fetchPackage(c) {
      const content = JSON.stringify(c.raw ?? { externalId: c.externalId }, null, 2);
      return {
        files: [{ path: 'pypi-feed-item.json', content, size: Buffer.byteLength(content) }],
        skipped: [{ path: '(package files)', reason: 'only the RSS feed item was read; the package itself was not downloaded or reviewed' }],
        provenance: { url: `${base}/project/${c.externalId}/`, method: 'pypi-rss: feed item', verified: false },
      };
    },
  };
}
