import fs from 'node:fs';
import path from 'node:path';
import { type CandidateDraft, type DiscoveryConnector, KINDS, PRODUCT, type SearchRequest, type SearchResult, z } from '@synaptome/core';
import { type FetchLike, type GitHubClient, githubRepoOf } from './github-api';
import { readFeed } from './pypi-rss';
import { readSitemap } from './skills-sh';
import { countedFetch } from './network';
import { listingSnapshots } from './snapshots';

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
const pattern = z.string().max(200).regex(/^\/([A-Za-z0-9._~-]+|\{[a-z][a-zA-Z0-9]*\})(\/([A-Za-z0-9._~-]+|\{[a-z][a-zA-Z0-9]*\}))*\/?$/, 'path pattern: literal segments and {name} captures');

const strategy = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('json'),
    path: reqPath,
    query: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/), template).optional(),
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
      .strict()
      .refine((a) => !a.status || (a.status === 'open') === (a.allowed && a.auth === 'none'), 'status does not agree with allowed and auth'),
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

export function parseConnectorDoc(input: unknown): { ok: true; doc: ConnectorDoc } | { ok: false; errors: string[] } {
  const r = ConnectorDocSchema.safeParse(input);
  return r.success ? { ok: true, doc: r.data } : { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || '(document)'}: ${i.message}`) };
}

export interface RobotsPolicy { allowed(pathAndQuery: string): boolean; source: string }

const asOctets = (place: string) =>
  place
    .toWellFormed()
    .replace(/%([0-9a-f]{2})/gi, (escaped, hex) => {
      const c = String.fromCharCode(parseInt(hex, 16));
      return /[\w.~-]/.test(c) ? c : escaped.toUpperCase();
    })
    .replace(/[^\x00-\x7f]+/g, encodeURIComponent);

function globMatch(pattern: string, text: string): boolean {
  const anchored = pattern.endsWith('$');
  const p = anchored ? pattern.slice(0, -1) : pattern;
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
  for (const raw of text.split(/\r\n|\r|\n/)) {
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
    if (cur && (key === 'allow' || key === 'disallow') && val.length <= 500) cur.rules.push({ allow: key === 'allow', path: asOctets(val) });
  }
  const token = agent.toLowerCase().split(/[\s/]/)[0];
  const mine = groups.filter((g) => g.agents.some((a) => a && a !== '*' && token.startsWith(a)));
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
  return {
    source: 'robots.txt',
    allowed(place: string) {
      const p = asOctets(place);
      let best: { allow: boolean; len: number } | null = null;
      for (const r of rules) {
        if (r.path === '') continue;
        if (!globMatch(r.path, p)) continue;
        const len = r.path.length;
        if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
      }
      return best ? best.allow : true;
    },
  };
}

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
const PLACE = /\{([A-Za-z0-9_$@:.-]+)\}/g;
export function fillTemplate(t: string, item: unknown): string {
  return t.replace(PLACE, (_m, k) => text(getField(item, k)) ?? '');
}
const complete = (v: Value | undefined, item: unknown) => !v || !('template' in v) || [...v.template.matchAll(PLACE)].every((m) => text(getField(item, m[1])));
function valueOf(v: Value | undefined, item: unknown): unknown {
  if (!v) return undefined;
  if ('const' in v) return v.const;
  if ('template' in v) return fillTemplate(v.template, item);
  return getField(item, v.field);
}
const tokensOf = (s: string) => s.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
export function filterMatches(f: Filter | undefined, d: CandidateDraft): boolean {
  if (!f) return true;
  if ('any' in f) return f.any.some((x) => filterMatches(x, d));
  if ('all' in f) return f.all.every((x) => filterMatches(x, d));
  if ('not' in f) return !filterMatches(f.not, d);
  const raw = f.field === 'topics' ? (d.topics ?? []).join(' ') : String((d as any)[f.field] ?? '');
  const low = raw.toLowerCase();
  const values = f.field === 'topics' ? (d.topics ?? []).map((x) => x.toLowerCase()) : [low];
  if (f.equals?.some((w) => values.includes(w.toLowerCase()))) return true;
  if (f.phrases?.some((w) => low.includes(w.toLowerCase()))) return true;
  if (f.tokens) {
    const said = ` ${tokensOf(raw).join(' ')} `;
    if (f.tokens.map(tokensOf).some((w) => w.length > 0 && said.includes(` ${w.join(' ')} `))) return true;
  }
  return false;
}

function decoded(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function matchPattern(p: string, url: string, host: string): Record<string, string> | null {
  if (!url.startsWith(`${host}/`) || url.includes('?')) return null;
  const want = p.replace(/\/$/, '').split('/').slice(1);
  const got = url.slice(host.length).replace(/\/$/, '').split('/').slice(1);
  if (want.length !== got.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const cap = /^\{(.+)\}$/.exec(want[i]);
    if (cap) {
      const segment = decoded(got[i]);
      if (!segment) return null;
      out[cap[1]] = segment;
    } else if (want[i] !== got[i]) return null;
  }
  return out;
}

export interface DslRuntime {
  fetchImpl?: FetchLike;
  fetch?: FetchLike;
  github?: DiscoveryConnector & { client: GitHubClient };
  cacheDir?: string;
  official?: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function createDslConnector(doc: ConnectorDoc, rt: DslRuntime = {}): DiscoveryConnector {
  const f = rt.fetch ?? countedFetch(rt.fetchImpl);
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
  const REDIRECTS = 3;
  const ROBOTS_MS = 86_400_000;
  let robots: { policy: RobotsPolicy; until: number } | null = null;
  let requests = 0;
  let lastAt = 0;
  async function politeFetch(url: string, headers: Record<string, string>) {
    for (let attempt = 0; ; attempt++) {
      const wait = lastAt + doc.rate.minIntervalMs - clock();
      if (wait > 0) await sleep(wait);
      lastAt = clock();
      requests++;
      const res = await f(url, { headers: { 'User-Agent': PRODUCT.userAgent, ...headers }, redirect: 'manual' });
      if ((res.status === 429 || res.status === 503) && attempt < 2) {
        const after = Number(res.headers.get('retry-after'));
        await sleep(Math.min(30_000, Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt));
        continue;
      }
      return res;
    }
  }
  async function onHost(url: string, headers: Record<string, string>, check: (u: URL) => Promise<void> | void) {
    for (let hop = 0; ; hop++) {
      const u = new URL(url);
      if (u.origin !== doc.host) throw new Error(`refused: ${url} is not on the document's host ${doc.host}`);
      await check(u);
      const res = await politeFetch(url, headers);
      const next = res.status !== 304 && res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!next) return res;
      if (hop >= REDIRECTS) throw new Error(`${url}: more than ${REDIRECTS} redirects`);
      url = new URL(next, url).href;
    }
  }
  async function robotsFor(): Promise<RobotsPolicy> {
    if (robots && clock() < robots.until) return robots.policy;
    const res = await onHost(`${doc.host}/robots.txt`, { Accept: 'text/plain' }, () => {});
    const missing = res.status >= 400 && res.status < 500 && res.status !== 429;
    if (!missing && !res.ok) throw new Error(`${doc.host}/robots.txt answered ${res.status}; nothing is requested until it can be read`);
    const policy = missing ? { source: 'robots.txt missing', allowed: () => true } : parseRobots(await res.text());
    robots = { policy, until: clock() + ROBOTS_MS };
    return policy;
  }
  async function get(url: string, validators?: { etag?: string; lastModified?: string }): Promise<{ status: 'fresh' | 'unchanged'; body: string; etag?: string; lastModified?: string }> {
    const u = new URL(url);
    const headers: Record<string, string> = { Accept: st.type === 'json' ? 'application/json' : 'application/xml, text/xml, application/rss+xml, application/atom+xml' };
    if (validators?.lastModified) headers['If-Modified-Since'] = validators.lastModified;
    else if (validators?.etag) headers['If-None-Match'] = validators.etag;
    const res = await onHost(url, headers, async (at) => {
      if (!(await robotsFor()).allowed(at.pathname + at.search)) throw new Error(`refused: robots.txt of ${doc.host} disallows ${at.pathname}${at.search}`);
      if (requests >= doc.rate.maxRequests) throw new BudgetReached();
    });
    if (res.status === 304) return { status: 'unchanged', body: '', ...validators };
    if (res.status === 401 || res.status === 403) throw new Error(`${doc.title} refused the request (${res.status}); the source may need authentication`);
    if (res.status === 429) throw new Error(`${doc.title} rate limit reached; try again later`);
    if (!res.ok) throw new Error(`${doc.title} ${u.pathname} responded ${res.status}`);
    const body = await res.text();
    if (body.length > 20_000_000) throw new Error(`${doc.title} ${u.pathname}: response larger than 20 MB`);
    return { status: 'fresh', body, etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined };
  }

  const toDraft = (item: unknown): CandidateDraft | null => {
    const externalId = complete(map.externalId, item) ? text(valueOf(map.externalId, item)) : undefined;
    const name = text(valueOf(map.name, item));
    if (!externalId || !name) return null;
    const repoRaw = text(valueOf(map.repo, item));
    const statedRepo = githubRepoOf(repoRaw) ?? (repoRaw && /^[\w.-]+\/[\w.-]+$/.test(repoRaw) ? repoRaw : undefined);
    const updated = text(valueOf(map.updatedAt, item));
    const statusRaw = map.status ? text(getField(item, map.status.field))?.toLowerCase() : undefined;
    const upstreamStatus = statusRaw && map.status!.deleted.map((s) => s.toLowerCase()).includes(statusRaw) ? 'deleted' : statusRaw && map.status!.deprecated.map((s) => s.toLowerCase()).includes(statusRaw) ? 'deprecated' : 'active';
    const topicsRaw = valueOf(map.topics, item);
    const signals: Record<string, string | number | boolean> = { connectorDoc: `${doc.id}@${doc.version}`, role: doc.role };
    for (const [k, v] of Object.entries(map.signals ?? {})) {
      const x = valueOf(v, item);
      if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') signals[k] = typeof x === 'string' ? x.slice(0, 300) : x;
    }
    if (statedRepo) signals.statedRepo = statedRepo;
    const license = text(valueOf(map.license, item));
    if (license) signals.declaredLicense = license.slice(0, 80);
    return {
      externalId: externalId.slice(0, 300),
      kind: map.kind,
      name: name.slice(0, 200),
      description: (text(valueOf(map.description, item)) ?? '').slice(0, 2000),
      url: text(valueOf(map.url, item)),
      path: text(valueOf(map.path, item)),
      publisher: text(valueOf(map.publisher, item)) ?? statedRepo?.split('/')[0],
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

  async function walk(req: SearchRequest, cursor: any): Promise<{ items: unknown[]; complete: boolean; unchanged: boolean; notes: string[] }> {
    const notes: string[] = [];
    const items: unknown[] = [];
    const incremental = req.mode === 'incremental';
    cursor.validators ??= {};
    const fresh: Record<string, { etag?: string; lastModified?: string }> = {};
    const whole = <T>(result: T): T => {
      Object.assign(cursor.validators, fresh);
      return result;
    };
    const cond = (url: string) => (incremental ? cursor.validators[url] : undefined);
    const keep = (url: string, r: { etag?: string; lastModified?: string }) => {
      if (r.etag || r.lastModified) fresh[url] = { etag: r.etag, lastModified: r.lastModified };
    };
    try {
      if (st.type === 'json') {
        const most = req.mode === 'full' || req.mode === 'incremental' ? req.budget ?? Number.POSITIVE_INFINITY : req.limit;
        const start = st.pagination.type === 'page' ? st.pagination.start : 0;
        const from = req.mode === 'full' ? cursor.fullResume : req.mode === 'broad' ? cursor.page ?? cursor.next : undefined;
        let page = st.pagination.type === 'page' ? Number(from ?? start) : 0;
        let next: string | undefined = st.pagination.type === 'cursor' ? from : undefined;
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
          let r: Awaited<ReturnType<typeof get>>;
          try {
            r = await get(url, first ? cond(url) : undefined);
          } catch (e) {
            if (!first || req.mode !== 'full' || from === undefined || !/ responded 4\d\d$/.test((e as Error).message)) throw e;
            delete cursor.fullResume;
            delete cursor.fullStartedAt;
            [page, next] = [start, undefined];
            notes.push('the stored place in the list is no longer known; the walk started again');
            continue;
          }
          if (r.status === 'unchanged') return { items: [], complete: true, unchanged: true, notes: [`${st.path}: unchanged since the last scan`] };
          if (first) keep(url, r);
          const body = JSON.parse(r.body);
          const list = getField(body, st.items);
          if (!Array.isArray(list)) throw new Error(`${doc.title}: "${st.items}" is not a list in the response (parse yielded nothing from a non-empty response)`);
          items.push(...list);
          const lastSync = cursor.lastSync ? Date.parse(cursor.lastSync) : NaN;
          const olderThanLastSync = incremental && map.updatedAt && Number.isFinite(lastSync) && list.length > 0 && list.every((it) => Date.parse(text(valueOf(map.updatedAt, it)) ?? '') <= lastSync);
          if (st.pagination.type === 'none' || !list.length) return whole({ items, complete: true, unchanged: false, notes });
          if (olderThanLastSync) return whole({ items, complete: true, unchanged: false, notes: [...notes, 'reached entries older than the last incremental sync'] });
          if (st.pagination.type === 'page') page++;
          if (st.pagination.type === 'cursor') {
            next = text(getField(body, st.pagination.next));
            if (!next) return whole({ items, complete: true, unchanged: false, notes });
          }
          if (req.mode === 'broad') Object.assign(cursor, st.pagination.type === 'page' ? { page } : { next });
          if (req.mode === 'full') cursor.fullResume = st.pagination.type === 'page' ? page : next;
          if (items.length >= most) {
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
          items.push(...readFeed(r.body, `${doc.title} ${p}`));
        }
        return whole({ items, complete: false, unchanged: allUnchanged && incremental, notes: allUnchanged && incremental ? ['feeds unchanged since the last scan'] : notes });
      }
      if (st.type === 'sitemap') {
        const root = `${doc.host}${st.path}`;
        const fo = st.follow;
        const select = (locs: string[]) => (fo ? locs.filter((u) => u.startsWith(`${doc.host}/`) && u !== root && (!fo.pattern || !!matchPattern(fo.pattern, u, doc.host)) && (!fo.containing || u.includes(fo.containing))) : []);
        let r = await get(root, cond(root));
        if (r.status === 'unchanged') {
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
        const locs = readSitemap(r.body, `${doc.title} ${st.path}`);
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
          collect(readSitemap(x.body, `${doc.title} ${new URL(sub).pathname}`));
        }
        return whole({ items, complete: true, unchanged: false, notes });
      }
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

  const snapshots = listingSnapshots(rt.cacheDir ? path.join(rt.cacheDir, doc.id) : undefined, 'ids');

  return {
    ...base,
    async health() {
      try {
        const r = await robotsFor();
        const probe = st.type === 'json' ? st.path : st.type === 'feed' ? st.paths[0] : st.type === 'sitemap' ? st.path : '/';
        const ok = st.type === 'github-file' || r.allowed(probe);
        return { ok, authenticated: false, detail: st.type === 'github-file' ? 'read through the GitHub API' : `${r.source} ${ok ? 'allows' : 'disallows'} ${probe}` };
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
      const resumed = req.mode === 'full' && !!cursor.fullStartedAt;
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
        if (!filterMatches(doc.filter, d)) {
          filtered++;
          continue;
        }
        if (Number.isFinite(lastSync) && d.pushedAt && Date.parse(d.pushedAt) <= lastSync) {
          older++;
          seen.add(d.externalId);
          continue;
        }
        if (seen.has(d.externalId)) continue;
        if (q.length && !(st.type === 'json' && st.searchParam) && !q.every((x) => `${d.name} ${d.description}`.toLowerCase().includes(x))) continue;
        seen.add(d.externalId);
        drafts.push(d);
      }
      if (req.mode === 'need') drafts.splice(req.limit);
      const paged = st.type === 'json' && st.pagination.type !== 'none';
      const listed = w.complete && !resumed && req.mode !== 'need' && !q.length && (req.mode === 'full' || st.type === 'sitemap' || st.type === 'github-file' || (st.type === 'json' && st.pagination.type === 'none'));
      const before = listed ? snapshots.read(prev.snapshot) : undefined;
      const over = !paged && req.budget != null && drafts.length > req.budget;
      if (over) {
        const known = (d: CandidateDraft) => Number(!!before?.has(d.externalId));
        for (const d of drafts.sort((a, b) => known(a) - known(b)).splice(req.budget!)) if (!known(d)) seen.delete(d.externalId);
        cursor.validators = prev.validators ?? {};
        cursor.head = prev.head;
      }
      if (listed) {
        if (before?.size && w.items.length === unreadable) throw new Error(`${doc.title} listed ${before.size} entr${before.size === 1 ? 'y' : 'ies'} before and none${unreadable ? ' with an id and a name' : ''} now; the listing was not read`);
        if (before) {
          if (req.mode === 'incremental' && st.type === 'sitemap') for (let k = drafts.length - 1; k >= 0; k--) if (before.has(drafts[k].externalId)) drafts.splice(k, 1);
          for (const id of before) if (!seen.has(id)) drafts.push({ externalId: id, kind: map.kind, name: id.split(/[/:]/).pop() ?? id, description: '', upstreamStatus: 'deleted' });
        }
        cursor.snapshot = snapshots.write([...seen], prev.snapshot) ?? cursor.snapshot;
      }
      if (older) notes.push(`${older} entr${older === 1 ? 'y' : 'ies'} not changed since the last sync`);
      if ((req.mode === 'incremental' || req.mode === 'full') && w.complete && !over) cursor.lastSync = resumed ? cursor.fullStartedAt : startedAt;
      if (req.mode === 'full' && paged) {
        if (resumed && w.complete) notes.push('read in several scans, so entries that left the list were not looked for');
        if (w.complete) for (const k of ['fullResume', 'fullStartedAt']) delete cursor[k];
        else cursor.fullStartedAt ??= startedAt;
      }
      if (req.mode === 'broad' && w.complete) {
        delete cursor.page;
        delete cursor.next;
      }
      notes.push(`${requests} request(s); ${w.items.length} item(s) read, ${drafts.filter((d) => d.upstreamStatus !== 'deleted').length} kept${filtered ? `, ${filtered} outside the document's filter` : ''}${unreadable ? `, ${unreadable} without an id or name` : ''}; connector document ${doc.id}@${doc.version}${doc.role === 'reference' ? ' (reference source: entries point at capabilities hosted elsewhere)' : ''}`);
      const stoppedEarly = over ? `source budget of ${req.budget} item(s) reached; the next scan goes on with the rest` : !w.complete && (req.mode === 'full' || req.mode === 'incremental') && !(st.type === 'feed') ? `the walk stopped before the end of ${doc.title}` : undefined;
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
