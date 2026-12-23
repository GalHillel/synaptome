import { type CandidateDraft, type DiscoveryConnector, PRODUCT, type SearchRequest, type SearchResult } from '@synaptome/core';
import type { FetchLike } from './github-api';
import { countedFetch } from './network';

const BASE = 'https://pypi.org';
const FEEDS = ['/rss/packages.xml', '/rss/updates.xml'] as const;

export interface FeedItem { title: string; link: string; description: string; pubDate: string }

const character = (reference: string, code: number) => (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : reference);
const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (all, n) => character(all, Number(n)))
    .replace(/&#x([\da-f]{1,6});/gi, (all, n) => character(all, parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .trim();
const tag = (item: string, name: string) => decode(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? '');

export function parseFeed(xml: string): FeedItem[] {
  return [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g)].map((m) => ({ title: tag(m[1], 'title'), link: tag(m[1], 'link'), description: tag(m[1], 'description'), pubDate: tag(m[1], 'pubDate') }));
}

function linkOf(entry: string): string {
  const links = [...entry.matchAll(/<link\b[^>]*>/g)].map(([link]) => {
    const attribute = (name: string) => {
      const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(link);
      return m?.[1] ?? m?.[2];
    };
    return { rel: attribute('rel') ?? 'alternate', href: attribute('href') };
  }).filter((l) => l.href);
  return decode((links.find((l) => l.rel === 'alternate') ?? links[0])?.href ?? '');
}

export function parseAtom(xml: string): FeedItem[] {
  return [...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g)].map((m) => ({
    title: tag(m[1], 'title'),
    link: linkOf(m[1]),
    description: tag(m[1], 'summary') || tag(m[1], 'content'),
    pubDate: tag(m[1], 'updated') || tag(m[1], 'published'),
  }));
}

const FEED = /<(?:[\w-]+:)?(rss|feed|rdf)[\s>]/i;
export function readFeed(xml: string, what: string): FeedItem[] {
  if (!FEED.test(xml)) throw new Error(`${what} did not answer with a feed`);
  return [...parseFeed(xml), ...parseAtom(xml)];
}

export function projectOf(link: string): { name: string; version?: string } | null {
  const m = /^https:\/\/pypi\.org\/project\/([^/]+)\/(?:([^/]+)\/)?$/.exec(link);
  return m ? { name: m[1], version: m[2] } : null;
}

export function isMcpPackage(name: string, description: string): boolean {
  const n = name.toLowerCase();
  const d = description.toLowerCase();
  return /(^|[-_.])mcp([-_.]|$)/.test(n) || /\bmcp server\b|\bmcp-server\b|model context protocol/.test(d) || (/\bmcp\b/.test(d) && /\b(server|claude|tool|agent)s?\b/.test(d));
}

export function createPypiRssConnector(opts: { fetchImpl?: FetchLike; base?: string } = {}): DiscoveryConnector {
  const f = countedFetch(opts.fetchImpl);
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
      const limit = req.mode === 'incremental' && !q ? Number.POSITIVE_INFINITY : req.limit;
      for (const path of FEEDS) {
        if (drafts.length >= limit) break;
        const r = await feed(path, req.mode === 'incremental' ? cursor.etags[path] : undefined);
        requests++;
        if (r.status === 'unchanged') {
          notes.push(`${path}: unchanged since the last scan`);
          continue;
        }
        const list = readFeed(r.xml, `PyPI ${path}`);
        items += list.length;
        let read = 0;
        for (const it of list) {
          if (drafts.length >= limit) break;
          read++;
          const d = toDraft(it);
          if (!d || seen.has(d.externalId)) continue;
          if (q && !`${d.name} ${d.description}`.toLowerCase().includes(q)) continue;
          seen.add(d.externalId);
          drafts.push(d);
        }
        if (q || read < list.length) delete cursor.etags[path];
        else if (r.etag) cursor.etags[path] = r.etag;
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
