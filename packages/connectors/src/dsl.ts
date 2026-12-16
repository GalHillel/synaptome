import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type CandidateDraft, type DiscoveryConnector, KINDS, PRODUCT, type SearchRequest, type SearchResult, z } from '@synaptome/core';
import type { FetchLike, GitHubClient } from './github-api';
import { parseFeed } from './pypi-rss';
import { sitemapLocs } from './skills-sh';

/* =====================================================================
 * Connectors as data (plan NG §2, M4.2). A connector is a JSON document validated against the schema below. It can
 * only make GET requests to its own host (or read one file from a GitHub repository through the GitHub API), every
 * request is checked against the host's live robots.txt, it reads no files and no credentials, and it contains no
 * code: field paths, URL templates, path patterns and word filters only (no regular expressions, so a document cannot
 * cause catastrophic matching). A document that needs authentication or whose access is not allowed becomes a
 * registered source that makes no request and says why.
 * ===================================================================== */

const NAME = /^[a-z0-9][a-z0-9-]{1,40}$/;
const FIELD = /^[A-Za-z0-9_$@:-]+(\.[A-Za-z0-9_$@:-]+)*$/;
const httpsOrigin = z.string().max(200).refine((u) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && x.pathname === '/' && !x.search && !x.hash && !x.username && !x.password && u === x.origin;
  } catch {
    return false;
  }
}, 'must be an https origin such as https://example.org (no path)');
const reqPath = z.string().max(300).regex(/^\/[^\s#\\]*$/, 'must start with / and contain no spaces, # or backslash');
const field = z.string().max(120).regex(FIELD, 'must be a dotted field path');
const template = z.string().max(200).regex(/^[^\\]*$/);
const value = z.union([z.object({ field }).strict(), z.object({ template }).strict(), z.object({ const: z.union([z.string().max(200), z.number(), z.boolean()]) }).strict()]);
type Value = z.infer<typeof value>;
const words = z.array(z.string().min(1).max(60)).min(1).max(40);
type Filter = { any: Filter[] } | { all: Filter[] } | { not: Filter } | { field: 'name' | 'description' | 'topics' | 'externalId'; tokens?: string[]; phrases?: string[]; equals?: string[] };
const filter: z.ZodType<Filter> = z.lazy(() =>
  z.union([
    z.object({ any: z.array(filter).min(1).max(20) }).strict(),
    z.object({ all: z.array(filter).min(1).max(20) }).strict(),
    z.object({ not: filter }).strict(),
    z.object({ field: z.enum(['name', 'description', 'topics', 'externalId']), tokens: words.optional(), phrases: words.optional(), equals: words.optional() }).strict().refine((f) => !!(f.tokens || f.phrases || f.equals), 'a field test needs tokens, phrases or equals'),
  ]),
) as z.ZodType<Filter>;
/** A URL path pattern: literal segments and `{name}` segments that capture one path segment each. */
const pattern = z.string().max(200).regex(/^\/([A-Za-z0-9._~-]+|\{[a-z][a-zA-Z0-9]*\})(\/([A-Za-z0-9._~-]+|\{[a-z][a-zA-Z0-9]*\}))*\/?$/, 'path pattern: literal segments and {name} captures');

const strategy = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('json'),
    path: reqPath,
    query: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/), template).optional(),
    /** Query parameter that carries the user's words in need-driven scans; without it they filter locally. */
    searchParam: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/).optional(),
    items: z.union([field, z.literal('$root')]),
    pagination: z.discriminatedUnion('type', [
      z.object({ type: z.literal('none') }).strict(),
      z.object({ type: z.literal('page'), param: z.string().max(40), start: z.number().int().min(0).max(1).default(1), sizeParam: z.string().max(40).optional(), size: z.number().int().min(1).max(500) }).strict(),
      z.object({ type: z.literal('cursor'), param: z.string().max(40), next: field, sizeParam: z.string().max(40).optional(), size: z.number().int().min(1).max(500).optional() }).strict(),
    ]),
  }).strict(),
  z.object({ type: z.literal('feed'), paths: z.array(reqPath).min(1).max(10) }).strict(),
  z.object({
    type: z.literal('sitemap'),
    path: reqPath,
    /** Sub-sitemaps listed by an index to read as well: those matching a path pattern and/or containing a plain text. */
    follow: z.object({ pattern: pattern.optional(), containing: z.string().min(1).max(80).optional() }).strict().refine((x) => !!(x.pattern || x.containing), 'follow needs a pattern or a text').optional(),
    match: pattern,
  }).strict(),
  z.object({ type: z.literal('github-file'), repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/), path: z.string().max(200).regex(/^[\w./-]+$/), items: z.union([field, z.literal('$root')]) }).strict(),
]);

export const ConnectorDocSchema = z
  .object({
    schema: z.literal('synaptome.connector/v1'),
    id: z.string().regex(NAME),
    version: z.number().int().min(1),
    title: z.string().min(1).max(80),
    description: z.string().min(1).max(400),
    kind: z.enum(['registry', 'marketplace', 'package-registry', 'list', 'feed', 'code-host']),
    /** capabilities: entries are candidate capabilities. reference: entries point at capabilities hosted elsewhere (Loop B). */
    role: z.enum(['capabilities', 'reference']),
    host: httpsOrigin,
    access: z
      .object({
        allowed: z.boolean(),
        basis: z.string().min(1).max(400),
        checkedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        auth: z.enum(['none', 'api-key', 'oauth', 'partner']),
        status: z.enum(['open', 'blocked', 'auth-required']).optional(),
      })
      .strict(),
    rate: z.object({ minIntervalMs: z.number().int().min(250).max(60_000).default(1000), maxRequests: z.number().int().min(1).max(2000).default(50) }).strict().default({ minIntervalMs: 1000, maxRequests: 50 }),
    strategy: strategy.optional(),
    map: z
      .object({
        externalId: value,
        kind: z.enum(KINDS),
        name: value,
        description: value.optional(),
        url: value.optional(),
        repo: value.optional(),
        path: value.optional(),
        publisher: value.optional(),
        version: value.optional(),
        updatedAt: value.optional(),
        license: value.optional(),
        topics: value.optional(),
        status: z.object({ field, deprecated: z.array(z.string()).max(10).default([]), deleted: z.array(z.string()).max(10).default([]) }).strict().optional(),
        signals: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,30}$/), value).optional(),
      })
      .strict()
      .optional(),
    filter: filter.optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    const open = d.access.allowed && d.access.auth === 'none';
    if (open && (!d.strategy || !d.map)) ctx.addIssue({ code: 'custom', message: 'an open source needs a strategy and a map' });
    if (d.strategy?.type === 'github-file' && d.host !== 'https://github.com') ctx.addIssue({ code: 'custom', message: 'a github-file strategy needs host https://github.com' });
  });
export type ConnectorDoc = z.infer<typeof ConnectorDocSchema>;

/** Validates a document; never throws. */
export function parseConnectorDoc(input: unknown): { ok: true; doc: ConnectorDoc } | { ok: false; errors: string[] } {
  const r = ConnectorDocSchema.safeParse(input);
  return r.success ? { ok: true, doc: r.data } : { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || '(document)'}: ${i.message}`) };
}

/* ---------- robots.txt (RFC 9309) ---------- */

export interface RobotsPolicy { allowed(pathAndQuery: string): boolean; source: string }

/** Wildcard match without regular expressions: `*` any run of characters, `$` at the end anchors. */
function globMatch(pattern: string, text: string): boolean {
  const anchored = pattern.endsWith('$');
  const p = anchored ? pattern.slice(0, -1) : pattern;
  // dp over pattern prefix: positions in text reachable
  let states = new Set<number>([0]);
  for (const ch of p) {
    const next = new Set<number>();
    if (ch === '*') {
      const min = Math.min(...states);
      for (let k = min; k <= text.length; k++) next.add(k);
    } else for (const s of states) if (s < text.length && text[s] === ch) next.add(s + 1);
    states = next;
    if (!states.size) return false;
  }
  return anchored ? states.has(text.length) : true;
}

export function parseRobots(text: string, agent = PRODUCT.userAgent): RobotsPolicy {
  type Group = { agents: string[]; rules: { allow: boolean; path: string }[] };
  const groups: Group[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (cur && (key === 'allow' || key === 'disallow') && val.length <= 500) cur.rules.push({ allow: key === 'allow', path: val });
  }
  const token = agent.toLowerCase().split(/[\s/]/)[0];
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  return {
    source: 'robots.txt',
    allowed(p: string) {
      let best: { allow: boolean; len: number } | null = null;
      for (const r of rules) {
        if (r.path === '') continue; // "Disallow:" with no path allows everything
        if (!globMatch(r.path, p)) continue;
        const len = r.path.length;
        if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
      }
      return best ? best.allow : true;
    },
  };
}

/* ---------- reading values from data ---------- */

export function getField(obj: unknown, p: string): unknown {
  if (p === '$root') return obj;
  let cur: any = obj;
  for (const k of p.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[k];
  }
  return cur;
}
const text = (v: unknown): string | undefined => (v == null ? undefined : Array.isArray(v) ? v.map(String).join(', ') : typeof v === 'object' ? undefined : String(v));
export function fillTemplate(t: string, item: unknown): string {
  return t.replace(/\{([A-Za-z0-9_$@:.-]+)\}/g, (_m, k) => text(getField(item, k)) ?? '');
}
function valueOf(v: Value | undefined, item: unknown): unknown {
  if (!v) return undefined;
  if ('const' in v) return v.const;
  if ('template' in v) return fillTemplate(v.template, item);
  return getField(item, v.field);
}
const tokensOf = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
export function filterMatches(f: Filter | undefined, d: CandidateDraft): boolean {
  if (!f) return true;
  if ('any' in f) return f.any.some((x) => filterMatches(x, d));
  if ('all' in f) return f.all.every((x) => filterMatches(x, d));
  if ('not' in f) return !filterMatches(f.not, d);
  const raw = f.field === 'topics' ? (d.topics ?? []).join(' ') : String((d as any)[f.field] ?? '');
  const low = raw.toLowerCase();
  if (f.equals?.some((w) => low === w.toLowerCase())) return true;
  if (f.phrases?.some((w) => low.includes(w.toLowerCase()))) return true;
  if (f.tokens) {
    const t = new Set(tokensOf(raw));
    if (f.tokens.some((w) => t.has(w.toLowerCase()))) return true;
  }
  return false;
}

/** A path pattern's captures for a URL on the document's host, or null (exact segment count; query strings never match). */
export function matchPattern(p: string, url: string, host: string): Record<string, string> | null {
  if (!url.startsWith(`${host}/`) || url.includes('?')) return null;
  const want = p.replace(/\/$/, '').split('/').slice(1);
  const got = url.slice(host.length).replace(/\/$/, '').split('/').slice(1);
  if (want.length !== got.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const cap = /^\{(.+)\}$/.exec(want[i]);
    if (cap) {
      if (!got[i]) return null;
      out[cap[1]] = decodeURIComponent(got[i]);
    } else if (want[i] !== got[i]) return null;
  }
  return out;
}

const GH_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/.*)?$/;

/* ---------- the connector ---------- */

export interface DslRuntime {
  fetchImpl?: FetchLike;
  github?: DiscoveryConnector & { client: GitHubClient };
  cacheDir?: string;
  /** Trust is assigned by whoever registers the document, never by the document. */
  official?: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function createDslConnector(doc: ConnectorDoc, rt: DslRuntime = {}): DiscoveryConnector {
  const f = rt.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const sleep = rt.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const clock = rt.now ?? (() => Date.now());
  const open = doc.access.allowed && doc.access.auth === 'none';
  const status = doc.access.status ?? (doc.access.auth !== 'none' ? 'auth-required' : doc.access.allowed ? 'open' : 'blocked');
  const blockedReason = status === 'auth-required' ? `not queried: ${doc.title} needs ${doc.access.auth === 'api-key' ? 'an API key' : doc.access.auth === 'oauth' ? 'an OAuth sign-in' : 'partner access'} (${doc.access.basis})` : `not queried: ${doc.access.basis}`;
  const base: Omit<DiscoveryConnector, 'health' | 'search' | 'fetchPackage'> = {
    id: doc.id,
    kind: doc.kind,
    title: doc.title,
    description: doc.description,
    official: rt.official ?? false,
    supportsFullSync: open && doc.strategy?.type !== 'feed',
    terms: { allowed: open, basis: status === 'open' ? doc.access.basis : `${status === 'auth-required' ? 'AUTH_REQUIRED' : 'BLOCKED'}: ${doc.access.basis}`, checkedAt: doc.access.checkedAt },
  };
  if (!open || !doc.strategy || !doc.map) {
    return {
      ...base,
      async health() {
        return { ok: false, authenticated: false, detail: blockedReason };
      },
      async search() {
        throw new Error(blockedReason);
      },
      async fetchPackage() {
        throw new Error(blockedReason);
      },
    };
  }
  const st = doc.strategy;
  const map = doc.map;

  class BudgetReached extends Error {}
  let robots: RobotsPolicy | null = null;
  let requests = 0;
  let lastAt = 0;
  async function politeFetch(url: string, headers: Record<string, string>) {
    for (let attempt = 0; ; attempt++) {
      const wait = lastAt + doc.rate.minIntervalMs - clock();
      if (wait > 0) await sleep(wait);
      lastAt = clock();
      requests++;
      const res = await f(url, { headers: { 'User-Agent': PRODUCT.userAgent, ...headers } });
      if ((res.status === 429 || res.status === 503) && attempt < 2) {
        const after = Number(res.headers.get('retry-after'));
        await sleep(Math.min(30_000, Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt));
        continue;
      }
      return res;
    }
  }
  async function robotsFor(): Promise<RobotsPolicy> {
    if (robots) return robots;
    const res = await politeFetch(`${doc.host}/robots.txt`, { Accept: 'text/plain' });
    // RFC 9309: a missing robots.txt allows everything; a server error means assume everything is disallowed.
    if (res.status >= 400 && res.status < 500) robots = { source: 'robots.txt missing', allowed: () => true };
    else if (!res.ok) throw new Error(`${doc.host}/robots.txt answered ${res.status}; nothing is requested until it can be read`);
    else robots = parseRobots(await res.text());
    return robots;
  }
  /** One GET to the document's host, after the robots check; conditional when validators are known. */
  async function get(url: string, validators?: { etag?: string; lastModified?: string }): Promise<{ status: 'fresh' | 'unchanged'; body: string; etag?: string; lastModified?: string }> {
    const u = new URL(url);
    if (u.origin !== doc.host) throw new Error(`refused: ${url} is not on the document's host ${doc.host}`);
    if (!(await robotsFor()).allowed(u.pathname + u.search)) throw new Error(`refused: robots.txt of ${doc.host} disallows ${u.pathname}${u.search}`);
    if (requests >= doc.rate.maxRequests) throw new BudgetReached();
    const headers: Record<string, string> = { Accept: st.type === 'json' ? 'application/json' : 'application/xml, text/xml, application/rss+xml, application/atom+xml' };
    if (validators?.lastModified) headers['If-Modified-Since'] = validators.lastModified;
    else if (validators?.etag) headers['If-None-Match'] = validators.etag;
    const res = await politeFetch(url, headers);
    if (res.status === 304) return { status: 'unchanged', body: '', ...validators };
    if (res.status === 401 || res.status === 403) throw new Error(`${doc.title} refused the request (${res.status}); the source may need authentication`);
    if (res.status === 429) throw new Error(`${doc.title} rate limit reached; try again later`);
    if (!res.ok) throw new Error(`${doc.title} ${u.pathname} responded ${res.status}`);
    const body = await res.text();
    if (body.length > 20_000_000) throw new Error(`${doc.title} ${u.pathname}: response larger than 20 MB`);
    return { status: 'fresh', body, etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined };
  }

  const toDraft = (item: unknown): CandidateDraft | null => {
    const externalId = text(valueOf(map.externalId, item));
    const name = text(valueOf(map.name, item));
    if (!externalId || !name) return null;
    const repoRaw = text(valueOf(map.repo, item));
    const gh = repoRaw ? GH_URL.exec(repoRaw) ?? (/^[\w.-]+\/[\w.-]+$/.test(repoRaw) ? [repoRaw, repoRaw] : null) : null;
    const updated = text(valueOf(map.updatedAt, item));
    const statusRaw = map.status ? text(getField(item, map.status.field))?.toLowerCase() : undefined;
    const upstreamStatus = statusRaw && map.status!.deleted.map((s) => s.toLowerCase()).includes(statusRaw) ? 'deleted' : statusRaw && map.status!.deprecated.map((s) => s.toLowerCase()).includes(statusRaw) ? 'deprecated' : 'active';
    const topicsRaw = valueOf(map.topics, item);
    const signals: Record<string, string | number | boolean> = { connectorDoc: `${doc.id}@${doc.version}`, role: doc.role };
    for (const [k, v] of Object.entries(map.signals ?? {})) {
      const x = valueOf(v, item);
      if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') signals[k] = typeof x === 'string' ? x.slice(0, 300) : x;
    }
    const license = text(valueOf(map.license, item));
    if (license) signals.declaredLicense = license.slice(0, 80);
    return {
      externalId: externalId.slice(0, 300),
      kind: map.kind,
      name: name.slice(0, 200),
      description: (text(valueOf(map.description, item)) ?? '').slice(0, 2000),
      url: text(valueOf(map.url, item)),
      repo: gh?.[1],
      path: text(valueOf(map.path, item)),
      publisher: text(valueOf(map.publisher, item)) ?? gh?.[1].split('/')[0],
      upstreamVersion: text(valueOf(map.version, item)) ?? updated,
      upstreamStatus,
      pushedAt: updated && !Number.isNaN(Date.parse(updated)) ? new Date(updated).toISOString() : undefined,
      licenseSpdx: license && /^[A-Za-z0-9.+-]+$/.test(license) ? license : undefined,
      licenseEvidence: license ? `declared by ${doc.title}: ${license.slice(0, 80)}` : `not stated by ${doc.title}`,
      topics: Array.isArray(topicsRaw) ? topicsRaw.map(String).slice(0, 20) : typeof topicsRaw === 'string' ? topicsRaw.split(/[,\s]+/).filter(Boolean).slice(0, 20) : [],
      signals,
      raw: { doc: `${doc.id}@${doc.version}`, item },
    };
  };

  /** Items of the source, walked per strategy; `complete` only when the walk reached the end. */
  async function walk(req: SearchRequest, cursor: any): Promise<{ items: unknown[]; complete: boolean; unchanged: boolean; notes: string[] }> {
    const notes: string[] = [];
    const items: unknown[] = [];
    const incremental = req.mode === 'incremental';
    cursor.validators ??= {};
    const cond = (url: string) => (incremental ? cursor.validators[url] : undefined);
    const keep = (url: string, r: { etag?: string; lastModified?: string }) => {
      if (r.etag || r.lastModified) cursor.validators[url] = { etag: r.etag, lastModified: r.lastModified };
    };
    try {
      if (st.type === 'json') {
        const wantAll = req.mode === 'full' || req.mode === 'incremental';
        let page = st.pagination.type === 'page' ? (req.mode === 'broad' ? cursor.page ?? st.pagination.start : st.pagination.start) : 0;
        let next: string | undefined = st.pagination.type === 'cursor' && req.mode === 'broad' ? cursor.next : undefined;
        for (let first = true; ; first = false) {
          const params = new URLSearchParams();
          for (const [k, v] of Object.entries(st.query ?? {})) params.set(k, v.replace('{query}', req.query ?? ''));
          if (req.query && st.searchParam) params.set(st.searchParam, req.query);
          if (st.pagination.type === 'page') {
            params.set(st.pagination.param, String(page));
            if (st.pagination.sizeParam) params.set(st.pagination.sizeParam, String(st.pagination.size));
          }
          if (st.pagination.type === 'cursor') {
            if (next) params.set(st.pagination.param, next);
            if (st.pagination.sizeParam && st.pagination.size) params.set(st.pagination.sizeParam, String(st.pagination.size));
          }
          const url = `${doc.host}${st.path}${params.size ? `${st.path.includes('?') ? '&' : '?'}${params}` : ''}`;
          const r = await get(url, first ? cond(url) : undefined);
          if (r.status === 'unchanged') return { items: [], complete: true, unchanged: true, notes: [`${st.path}: unchanged since the last scan`] };
          if (first) keep(url, r);
          const body = JSON.parse(r.body);
          const list = getField(body, st.items);
          if (!Array.isArray(list)) throw new Error(`${doc.title}: "${st.items}" is not a list in the response (parse yielded nothing from a non-empty response)`);
          items.push(...list);
          const lastSync = cursor.lastSync ? Date.parse(cursor.lastSync) : NaN;
          const olderThanLastSync = incremental && map.updatedAt && Number.isFinite(lastSync) && list.length > 0 && list.every((it) => Date.parse(text(valueOf(map.updatedAt, it)) ?? '') <= lastSync);
          if (st.pagination.type === 'none' || !list.length) return { items, complete: true, unchanged: false, notes };
          if (olderThanLastSync) return { items, complete: true, unchanged: false, notes: [...notes, 'reached entries older than the last incremental sync'] };
          if (st.pagination.type === 'page') page++;
          if (st.pagination.type === 'cursor') {
            next = text(getField(body, st.pagination.next));
            if (!next) return { items, complete: true, unchanged: false, notes };
          }
          if (!wantAll && items.length >= req.limit) {
            if (st.pagination.type === 'page') cursor.page = page;
            if (st.pagination.type === 'cursor') cursor.next = next;
            return { items, complete: false, unchanged: false, notes };
          }
        }
      }
      if (st.type === 'feed') {
        let allUnchanged = true;
        for (const p of st.paths) {
          const url = `${doc.host}${p}`;
          const r = await get(url, cond(url));
          if (r.status === 'unchanged') continue;
          allUnchanged = false;
          keep(url, r);
          items.push(...parseFeed(r.body), ...parseAtom(r.body));
        }
        return { items, complete: false, unchanged: allUnchanged && incremental, notes: allUnchanged && incremental ? ['feeds unchanged since the last scan'] : notes };
      }
      if (st.type === 'sitemap') {
        const root = `${doc.host}${st.path}`;
        const fo = st.follow;
        const select = (locs: string[]) => (fo ? locs.filter((u) => u.startsWith(`${doc.host}/`) && u !== root && (!fo.pattern || !!matchPattern(fo.pattern, u, doc.host)) && (!fo.containing || u.includes(fo.containing))) : []);
        let r = await get(root, cond(root));
        if (r.status === 'unchanged') {
          // An unchanged index says nothing about the sitemaps it lists: each is checked (conditionally) before
          // the source is called unchanged. Any change means the whole listing is read again, so removals are exact.
          let changed = false;
          for (const sub of (cursor.subs as string[] | undefined) ?? []) {
            if ((await get(sub, cond(sub))).status === 'fresh') {
              changed = true;
              break;
            }
          }
          if (!changed) return { items: [], complete: true, unchanged: true, notes: ['sitemap and its sub-sitemaps unchanged since the last scan'] };
          r = await get(root);
        }
        keep(root, r);
        const locs = sitemapLocs(r.body);
        const subs = select(locs);
        cursor.subs = subs;
        const collect = (list: string[]) => {
          for (const u of list) {
            const cap = matchPattern(st.match, u, doc.host);
            if (cap) items.push({ ...cap, url: u });
          }
        };
        collect(locs);
        for (const sub of subs) {
          const x = await get(sub);
          keep(sub, x);
          collect(sitemapLocs(x.body));
        }
        return { items, complete: true, unchanged: false, notes };
      }
      // github-file
      if (!rt.github) throw new Error(`${doc.title} reads a GitHub file; no GitHub connector is configured`);
      const gh = rt.github.client;
      const head = String(await gh.get<string>(`/repos/${st.repo}/commits/HEAD`, { accept: 'application/vnd.github.sha' })).trim();
      requests++;
      if (incremental && cursor.head === head) return { items: [], complete: true, unchanged: true, notes: [`${st.repo} unchanged since the last scan (${head.slice(0, 7)})`] };
      const body = JSON.parse(String(await gh.get<string>(`/repos/${st.repo}/contents/${st.path}?ref=${head}`, { accept: 'application/vnd.github.raw+json' })));
      requests++;
      const list = getField(body, st.items);
      if (!Array.isArray(list)) throw new Error(`${doc.title}: "${st.items}" is not a list in ${st.repo}/${st.path}`);
      cursor.head = head;
      return { items: list, complete: true, unchanged: false, notes };
    } catch (e) {
      if (e instanceof BudgetReached) return { items, complete: false, unchanged: false, notes: [...notes, `request budget of ${doc.rate.maxRequests} reached before the end`] };
      throw e;
    }
  }

  const snapshot = {
    path: (hash: string) => (rt.cacheDir ? path.join(rt.cacheDir, doc.id, `ids-${hash}.txt`) : null),
    read(hash?: string): Set<string> | null {
      const p = hash ? this.path(hash) : null;
      return p && fs.existsSync(p) ? new Set(fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)) : null;
    },
    write(ids: string[]): string | undefined {
      const t = [...ids].sort().join('\n');
      const hash = crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);
      const p = this.path(hash);
      if (!p) return undefined;
      fs.mkdirSync(path.dirname(p), { recursive: true });
      if (!fs.existsSync(p)) fs.writeFileSync(p, t);
      return hash;
    },
  };

  return {
    ...base,
    async health() {
      try {
        const r = await robotsFor();
        const probe = st.type === 'json' ? st.path : st.type === 'feed' ? st.paths[0] : st.type === 'sitemap' ? st.path : '/';
        return { ok: st.type === 'github-file' || r.allowed(probe.split('?')[0]), authenticated: false, detail: st.type === 'github-file' ? 'read through the GitHub API' : `${r.source} allows ${probe}` };
      } catch (e: any) {
        return { ok: false, authenticated: false, detail: e?.message ?? String(e) };
      }
    },

    async search(req: SearchRequest): Promise<SearchResult> {
      requests = 0;
      const prev = req.cursor ?? {};
      const cursor: any = JSON.parse(JSON.stringify(prev));
      const startedAt = new Date(clock()).toISOString();
      const w = await walk(req, cursor);
      const notes = [...w.notes];
      if (w.unchanged) return { drafts: [], cursor, notes, requests };
      const q = (req.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const seen = new Set<string>();
      const drafts: CandidateDraft[] = [];
      let unreadable = 0;
      let filtered = 0;
      let older = 0;
      const lastSync = req.mode === 'incremental' && prev.lastSync ? Date.parse(prev.lastSync) : NaN;
      for (const it of w.items) {
        const d = toDraft(it);
        if (!d) {
          unreadable++;
          continue;
        }
        // Incremental: only what changed since the last completed sync (when the source dates its entries).
        if (Number.isFinite(lastSync) && d.pushedAt && Date.parse(d.pushedAt) <= lastSync) {
          older++;
          seen.add(d.externalId);
          continue;
        }
        if (!filterMatches(doc.filter, d)) {
          filtered++;
          continue;
        }
        if (seen.has(d.externalId)) continue;
        if (q.length && !(st.type === 'json' && st.searchParam) && !q.every((x) => `${d.name} ${d.description}`.toLowerCase().includes(x))) continue;
        seen.add(d.externalId);
        drafts.push(d);
      }
      // Entries that left a complete listing are withdrawn upstream (only after a full, complete walk).
      if (w.complete && req.mode !== 'need' && !q.length && (req.mode === 'full' || st.type === 'sitemap' || st.type === 'github-file' || (st.type === 'json' && st.pagination.type === 'none'))) {
        const before = snapshot.read(prev.snapshot);
        if (before) {
          // A listing without dates (a sitemap): an incremental scan reports only what is new and what left.
          if (req.mode === 'incremental' && st.type === 'sitemap') for (let k = drafts.length - 1; k >= 0; k--) if (before.has(drafts[k].externalId)) drafts.splice(k, 1);
          for (const id of before) if (!seen.has(id)) drafts.push({ externalId: id, kind: map.kind, name: id.split(/[/:]/).pop() ?? id, description: '', upstreamStatus: 'deleted' });
        }
        cursor.snapshot = snapshot.write([...seen]) ?? cursor.snapshot;
      }
      if (older) notes.push(`${older} entr${older === 1 ? 'y' : 'ies'} not changed since the last sync`);
      if ((req.mode === 'incremental' || req.mode === 'full') && w.complete) cursor.lastSync = startedAt;
      if (req.mode === 'broad' && w.complete) {
        delete cursor.page;
        delete cursor.next;
      }
      notes.push(`${requests} request(s); ${w.items.length} item(s) read, ${drafts.filter((d) => d.upstreamStatus !== 'deleted').length} kept${filtered ? `, ${filtered} outside the document's filter` : ''}${unreadable ? `, ${unreadable} without an id or name` : ''}; connector document ${doc.id}@${doc.version}${doc.role === 'reference' ? ' (reference source: entries point at capabilities hosted elsewhere)' : ''}`);
      const stoppedEarly = !w.complete && (req.mode === 'full' || req.mode === 'incremental') && !(st.type === 'feed') ? `the walk stopped before the end of ${doc.title}` : undefined;
      if (req.mode === 'full') notes.push(stoppedEarly ? 'full sync not finished' : `full sync reached the end of ${doc.title}`);
      return { drafts, cursor: req.mode === 'need' ? req.cursor : cursor, notes, requests, stoppedEarly };
    },

    async fetchPackage(c) {
      const content = JSON.stringify(c.raw?.item ?? { externalId: c.externalId }, null, 2);
      return {
        files: [{ path: 'listing.json', content, size: Buffer.byteLength(content) }],
        skipped: [{ path: '(capability content)', reason: `${doc.title} lists metadata only (connector document ${doc.id}@${doc.version}); the capability itself was not fetched` }],
        provenance: { url: doc.host, method: `connector document ${doc.id}@${doc.version} (${st.type})`, verified: false },
      };
    },
  };
}

/** Atom entries (title, link href, summary or content, updated) in the same shape as RSS items. */
export function parseAtom(xml: string): { title: string; link: string; description: string; pubDate: string }[] {
  const tag = (s: string, n: string) => (new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`).exec(s)?.[1] ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => ({
    title: tag(m[1], 'title'),
    link: /<link[^>]*href="([^"]+)"/.exec(m[1])?.[1] ?? '',
    description: tag(m[1], 'summary') || tag(m[1], 'content'),
    pubDate: tag(m[1], 'updated') || tag(m[1], 'published'),
  }));
}

/** Documents a person or Loop B placed in `<home>/connectors/*.json`: validated, never trusted as official. */
export function loadConnectorDocs(dir: string): { docs: ConnectorDoc[]; problems: string[] } {
  const docs: ConnectorDoc[] = [];
  const problems: string[] = [];
  if (!fs.existsSync(dir)) return { docs, problems };
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    try {
      const r = parseConnectorDoc(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
      if (r.ok) docs.push(r.doc);
      else problems.push(`${name}: ${r.errors.join('; ')}`);
    } catch (e) {
      problems.push(`${name}: ${(e as Error).message}`);
    }
  }
  return { docs, problems };
}
