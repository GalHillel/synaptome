import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { BUILTIN_CONNECTOR_DOCS, type FetchLike, buildConnectorRegistry, createDslConnector, filterMatches, loadConnectorDocs, matchPattern, parseConnectorDoc, parseRobots, registerConnectorDocs } from '../src/index';

type Route = [RegExp, (url: string, headers: Record<string, string>) => { status?: number; body: unknown; headers?: Record<string, string> }];
function fakeFetch(routes: Route[]) {
  const calls: string[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push(url);
    const route = routes.find(([re]) => re.test(url));
    const r = route ? route[1](url, (init?.headers ?? {}) as Record<string, string>) : { status: 404, body: 'not found' };
    const headers: Record<string, string> = { ...(r.headers ?? {}) };
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
  };
  return { impl, calls };
}
const noSleep = async () => {};
const ROBOTS: Route = [/\/robots\.txt$/, () => ({ body: 'User-agent: *\nDisallow: /private/\nAllow: /private/ok\n' })];
const base = (over: Record<string, unknown> = {}) => ({
  schema: 'synaptome.connector/v1', id: 'fixture', version: 1, title: 'Fixture', description: 'A fixture source', kind: 'registry', role: 'capabilities',
  host: 'https://src.example', access: { allowed: true, auth: 'none', checkedAt: '2026-11-17', basis: 'fixture' }, rate: { minIntervalMs: 250, maxRequests: 50 },
  ...over,
});
const jsonDoc = (over: Record<string, unknown> = {}) =>
  base({
    strategy: { type: 'json', path: '/api/items', query: { tag: 'mcp' }, searchParam: 'q', items: 'data.items', pagination: { type: 'page', param: 'page', start: 1, sizeParam: 'size', size: 2 } },
    map: { externalId: { template: 'fx:{id}' }, kind: 'mcp-server', name: { field: 'name' }, description: { field: 'about.text' }, repo: { field: 'repo' }, updatedAt: { field: 'updated' }, version: { field: 'v' }, license: { field: 'license' }, status: { field: 'state', deprecated: ['deprecated'], deleted: ['removed'] }, signals: { stars: { field: 'stars' } } },
    ...over,
  });
const doc = (input: unknown) => {
  const r = parseConnectorDoc(input);
  if (!r.ok) throw new Error(r.errors.join('; '));
  return r.doc;
};
const items = [
  { id: 1, name: 'alpha', about: { text: 'Alpha server' }, repo: 'https://github.com/acme/alpha', updated: '2026-11-10T00:00:00Z', v: '1.0', license: 'MIT', stars: 5 },
  { id: 2, name: 'beta', about: { text: 'Beta server' }, repo: 'acme/beta', updated: '2026-11-09T00:00:00Z', state: 'deprecated' },
  { id: 3, name: 'gamma', about: { text: 'Gamma server' }, updated: '2026-11-01T00:00:00Z', state: 'removed' },
];
const pagedRoute = (list: unknown[]): Route => [/\/api\/items/, (u) => {
  const page = Number(new URL(u).searchParams.get('page'));
  return { body: { data: { items: list.slice((page - 1) * 2, page * 2) } } };
}];

describe('connector documents: schema (M4.2)', () => {
  it('every built-in document validates; none claims to be official', () => {
    for (const d of BUILTIN_CONNECTOR_DOCS) expect(parseConnectorDoc(d), String((d as any).id)).toMatchObject({ ok: true });
    expect(JSON.stringify(BUILTIN_CONNECTOR_DOCS)).not.toMatch(/"official"/);
  });

  it('rejects unsafe or malformed documents', () => {
    const bad: [string, unknown][] = [
      ['plain http host', base({ host: 'http://src.example' })],
      ['host with a path', base({ host: 'https://src.example/api' })],
      ['unknown key (no code hooks)', { ...jsonDoc(), transform: 'x => x' }],
      ['open source without strategy', base()],
      ['field path with brackets', jsonDoc({ map: { externalId: { field: 'a[0]' }, kind: 'skill', name: { field: 'n' } } })],
      ['path pattern that is a regex', base({ strategy: { type: 'sitemap', path: '/sitemap.xml', match: '/servers/(.*)' }, map: { externalId: { field: 'url' }, kind: 'skill', name: { field: 'url' } } })],
      ['github-file on another host', base({ strategy: { type: 'github-file', repo: 'a/b', path: 'x.json', items: '$root' }, map: { externalId: { field: 'id' }, kind: 'skill', name: { field: 'id' } } })],
      ['request budget too large', jsonDoc({ rate: { minIntervalMs: 250, maxRequests: 100000 } })],
      ['rate faster than 250 ms', jsonDoc({ rate: { minIntervalMs: 10, maxRequests: 5 } })],
    ];
    for (const [why, d] of bad) expect(parseConnectorDoc(d).ok, why).toBe(false);
    const r = parseConnectorDoc(base({ host: 'http://src.example' }));
    expect(r.ok ? [] : r.errors.join(' ')).toMatch(/host/);
  });
});

describe('robots.txt (RFC 9309)', () => {
  it('longest match wins, Allow wins a tie, * and $ work, the product group overrides *', () => {
    const r = parseRobots('User-agent: *\nDisallow: /api/\nAllow: /api/public\nDisallow: /*?*q=\nDisallow: /exact$\n\nUser-agent: other\nDisallow: /\n');
    expect(r.allowed('/api/x')).toBe(false);
    expect(r.allowed('/api/public/1')).toBe(true);
    expect(r.allowed('/search?x=1&q=a')).toBe(false);
    expect(r.allowed('/sitemap.xml?section=servers&page=1')).toBe(true);
    expect(r.allowed('/exact')).toBe(false);
    expect(r.allowed('/exact/more')).toBe(true);
    expect(parseRobots('User-agent: *\nDisallow:\n').allowed('/anything')).toBe(true);
    const mine = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: synaptome-discovery\nAllow: /\n');
    expect(mine.allowed('/x')).toBe(true);
  });
});

describe('connector documents: runtime (M4.2)', () => {
  let dir = '';
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('JSON API: full walk to the end, field mapping, status and licence, signals, provenance', async () => {
    const { impl, calls } = fakeFetch([ROBOTS, pagedRoute(items)]);
    const c = createDslConnector(doc(jsonDoc()), { fetchImpl: impl, sleep: noSleep });
    const r = await c.search({ mode: 'full', limit: Infinity });
    expect(r.drafts.map((d) => [d.externalId, d.upstreamStatus])).toEqual([['fx:1', 'active'], ['fx:2', 'deprecated'], ['fx:3', 'deleted']]);
    expect(r.drafts[0]).toMatchObject({ kind: 'mcp-server', name: 'alpha', description: 'Alpha server', publisher: 'acme', upstreamVersion: '1.0', licenseSpdx: 'MIT', signals: { statedRepo: 'acme/alpha', stars: 5, connectorDoc: 'fixture@1', role: 'capabilities' } });
    expect(r.drafts[1].signals!.statedRepo).toBe('acme/beta');
    expect(r.drafts.some((d) => d.repo)).toBe(false);
    expect(r.stoppedEarly).toBeUndefined();
    expect(calls[0]).toBe('https://src.example/robots.txt');
    expect(calls.slice(1).every((u) => u.startsWith('https://src.example/api/items?tag=mcp&page='))).toBe(true);
    expect(c.official).toBe(false);
    const pkg = await c.fetchPackage({ externalId: 'fx:1', raw: r.drafts[0].raw });
    expect(pkg.provenance.method).toMatch(/connector document fixture@1/);
  });

  it('a request budget ends a full walk as partial; broad scans continue from the stored page', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: i, name: `n${i}`, updated: '2026-11-01T00:00:00Z' }));
    const { impl } = fakeFetch([ROBOTS, pagedRoute(many)]);
    const tight = createDslConnector(doc(jsonDoc({ rate: { minIntervalMs: 250, maxRequests: 3 } })), { fetchImpl: impl, sleep: noSleep });
    const full = await tight.search({ mode: 'full', limit: Infinity });
    expect(full.stoppedEarly).toMatch(/stopped before the end/);
    expect(full.notes!.join(' ')).toMatch(/request budget of 3/);
    const c = createDslConnector(doc(jsonDoc()), { fetchImpl: impl, sleep: noSleep });
    const a = await c.search({ mode: 'broad', limit: 4 });
    expect(a.drafts.map((d) => d.name)).toEqual(['n0', 'n1', 'n2', 'n3']);
    const b = await c.search({ mode: 'broad', limit: 4, cursor: a.cursor });
    expect(b.drafts.map((d) => d.name)).toEqual(['n4', 'n5', 'n6', 'n7']);
  });

  it('a full walk that its budget stopped goes on where it was, to the end', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: i, name: `n${i}`, updated: '2026-11-01T00:00:00Z' }));
    const { impl } = fakeFetch([ROBOTS, pagedRoute(many)]);
    const tight = createDslConnector(doc(jsonDoc({ rate: { minIntervalMs: 250, maxRequests: 3 } })), { fetchImpl: impl, sleep: noSleep });
    const names: string[] = [];
    let cursor: any;
    let passes = 0;
    for (let stopped: string | undefined = 'yes'; stopped && passes < 6; passes++) {
      const r = await tight.search({ mode: 'full', limit: Infinity, cursor });
      names.push(...r.drafts.map((d) => d.name));
      ({ cursor, stoppedEarly: stopped } = r);
      expect(!!cursor.fullResume).toBe(!!stopped);
    }
    expect([...new Set(names)]).toEqual(many.map((m) => m.name));
    expect(passes).toBeLessThan(6);
    expect(cursor.lastSync).toBeTruthy();
  });

  it('a full walk whose stored place is no longer known starts again', async () => {
    const { impl } = fakeFetch([ROBOTS, [/\/api\/items/, (u) => (new URL(u).searchParams.get('page') === '7' ? { status: 404, body: '' } : { body: { data: { items: new URL(u).searchParams.get('page') === '1' ? items : [] } } })]]);
    const c = createDslConnector(doc(jsonDoc()), { fetchImpl: impl, sleep: noSleep });
    const r = await c.search({ mode: 'full', limit: Infinity, cursor: { fullResume: 7 } });
    expect(r.drafts.map((d) => d.name)).toContain('alpha');
    expect(r.cursor).not.toHaveProperty('fullResume');
  });

  it('incremental scans return only entries changed since the last sync and stop at older pages', async () => {
    let list: unknown[] = items.slice(0, 2);
    const { impl, calls } = fakeFetch([ROBOTS, [/\/api\/items/, (u) => {
      const page = Number(new URL(u).searchParams.get('page'));
      return { body: { data: { items: list.slice((page - 1) * 2, page * 2) } } };
    }]]);
    let now = Date.parse('2026-11-12T00:00:00Z');
    const c = createDslConnector(doc(jsonDoc()), { fetchImpl: impl, sleep: noSleep, now: () => now });
    const first = await c.search({ mode: 'full', limit: Infinity });
    expect(first.cursor.lastSync).toBe('2026-11-12T00:00:00.000Z');
    list = [{ id: 9, name: 'new', updated: '2026-11-13T00:00:00Z' }, ...items.slice(0, 2)];
    now = Date.parse('2026-11-14T00:00:00Z');
    calls.length = 0;
    const inc = await c.search({ mode: 'incremental', limit: 15, cursor: first.cursor });
    expect(inc.drafts.map((d) => d.name)).toEqual(['new']);
    expect(calls.filter((u) => /page=3/.test(u))).toEqual([]);
  });

  it('need scans pass the words to the declared search parameter', async () => {
    const { impl, calls } = fakeFetch([ROBOTS, pagedRoute(items)]);
    const c = createDslConnector(doc(jsonDoc()), { fetchImpl: impl, sleep: noSleep });
    await c.search({ mode: 'need', query: 'weather', limit: 1 });
    expect(calls.some((u) => /[?&]q=weather/.test(u))).toBe(true);
  });

  it('robots.txt is obeyed: a disallowed path is never requested; a server error on robots.txt stops everything', async () => {
    const { impl, calls } = fakeFetch([ROBOTS]);
    const c = createDslConnector(doc(jsonDoc({ strategy: { type: 'json', path: '/private/items', items: '$root', pagination: { type: 'none' } } })), { fetchImpl: impl, sleep: noSleep });
    await expect(c.search({ mode: 'full', limit: Infinity })).rejects.toThrow(/robots\.txt of https:\/\/src\.example disallows \/private\/items/);
    expect(calls).toEqual(['https://src.example/robots.txt']);
    const down = fakeFetch([[/\/robots\.txt$/, () => ({ status: 500, body: '' })]]);
    await expect(createDslConnector(doc(jsonDoc()), { fetchImpl: down.impl, sleep: noSleep }).search({ mode: 'full', limit: Infinity })).rejects.toThrow(/robots\.txt answered 500/);
    expect(down.calls).toEqual(['https://src.example/robots.txt']);
    const missing = fakeFetch([[/\/robots\.txt$/, () => ({ status: 404, body: '' })], pagedRoute(items)]);
    expect((await createDslConnector(doc(jsonDoc()), { fetchImpl: missing.impl, sleep: noSleep }).search({ mode: 'full', limit: Infinity })).drafts).toHaveLength(3);
  });

  it('waits between requests, honours Retry-After on 429, and then succeeds', async () => {
    let n = 0;
    const waits: number[] = [];
    const page = pagedRoute(items)[1];
    const { impl } = fakeFetch([ROBOTS, [/\/api\/items/, (u) => (++n === 1 ? { status: 429, body: '', headers: { 'retry-after': '2' } } : page(u, {}))]]);
    let t = 0;
    const c = createDslConnector(doc(jsonDoc()), { fetchImpl: impl, sleep: async (ms) => { waits.push(ms); t += ms; }, now: () => t });
    const r = await c.search({ mode: 'full', limit: Infinity });
    expect(r.drafts).toHaveLength(3);
    expect(waits).toContain(2000);
    expect(waits.filter((w) => w === 250).length).toBeGreaterThan(0);
  });

  it('sitemaps: follows only matching sub-sitemaps on its own host, captures path segments, and tracks removals', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsl-'));
    let sub2 = '<urlset><url><loc>https://src.example/servers/acme/two</loc></url><url><loc>https://src.example/es/servers/acme/two</loc></url></urlset>';
    const index = '<sitemapindex><sitemap><loc>https://src.example/sitemaps/servers/1.xml</loc></sitemap><sitemap><loc>https://src.example/sitemaps/servers/2.xml</loc></sitemap><sitemap><loc>https://src.example/sitemaps/static.xml</loc></sitemap><sitemap><loc>https://evil.example/sitemaps/servers/3.xml</loc></sitemap></sitemapindex>';
    const { impl, calls } = fakeFetch([
      ROBOTS,
      [/\/sitemap\.xml$/, (_u, h) => (h['If-None-Match'] === '"i1"' ? { status: 304, body: '' } : { body: index, headers: { etag: '"i1"' } })],
      [/servers\/1\.xml$/, (_u, h) => (h['If-None-Match'] === '"s1"' ? { status: 304, body: '' } : { body: '<urlset><url><loc>https://src.example/servers/acme/one</loc></url></urlset>', headers: { etag: '"s1"' } })],
      [/servers\/2\.xml$/, (_u, h) => (h['If-None-Match'] === `"${sub2.length}"` ? { status: 304, body: '' } : { body: sub2, headers: { etag: `"${sub2.length}"` } })],
    ]);
    const d = doc(base({ kind: 'list', role: 'reference', strategy: { type: 'sitemap', path: '/sitemap.xml', follow: { pattern: '/sitemaps/servers/{file}' }, match: '/servers/{owner}/{name}' }, map: { externalId: { template: 'fx:{owner}/{name}' }, kind: 'mcp-server', name: { field: 'name' }, publisher: { field: 'owner' }, url: { field: 'url' } } }));
    const c = createDslConnector(d, { fetchImpl: impl, sleep: noSleep, cacheDir: dir });
    const full = await c.search({ mode: 'full', limit: Infinity });
    expect(full.drafts.map((x) => [x.externalId, x.publisher])).toEqual([['fx:acme/one', 'acme'], ['fx:acme/two', 'acme']]);
    expect(calls.some((u) => /evil\.example|static\.xml/.test(u))).toBe(false);
    const same = await c.search({ mode: 'incremental', limit: 15, cursor: full.cursor });
    expect(same.drafts).toEqual([]);
    expect(same.notes!.join(' ')).toMatch(/sub-sitemaps unchanged/);
    sub2 = '<urlset><url><loc>https://src.example/servers/acme/three</loc></url></urlset>';
    const next = await c.search({ mode: 'incremental', limit: 15, cursor: same.cursor });
    expect(next.drafts.map((x) => [x.externalId, x.upstreamStatus ?? 'active'])).toEqual([['fx:acme/three', 'active'], ['fx:acme/two', 'deleted']]);
  });

  it('a listing whose entries all lost their id is a failed read and not a list of deletions', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-dsl-'));
    let list: object[] = items;
    const { impl } = fakeFetch([ROBOTS, [/\/api\/items/, () => ({ body: { data: { items: list } } })]]);
    const c = createDslConnector(doc(jsonDoc({ strategy: { type: 'json', path: '/api/items', items: 'data.items', pagination: { type: 'none' } } })), { fetchImpl: impl, sleep: noSleep, cacheDir: dir });
    const full = await c.search({ mode: 'full', limit: Infinity });
    expect(full.drafts).toHaveLength(3);
    list = items.map(({ id, ...rest }) => ({ slug: id, ...rest }));
    await expect(c.search({ mode: 'full', limit: Infinity, cursor: full.cursor })).rejects.toThrow('the listing was not read');
  });

  it('feeds (RSS and Atom) and a GitHub file through the GitHub client', async () => {
    const rss = '<rss><channel><item><title>weather-mcp</title><link>https://src.example/p/weather-mcp/</link><description>An MCP server</description><pubDate>Tue, 17 Nov 2026 00:00:00 GMT</pubDate></item></channel></rss>';
    const atom = '<feed><entry><title>notes-mcp</title><link href="https://src.example/p/notes-mcp/"/><summary>Notes server</summary><updated>2026-11-16T00:00:00Z</updated></entry><entry><title>numpy-extras</title><link href="https://src.example/p/numpy-extras/"/><summary>Arrays</summary><updated>2026-11-16T00:00:00Z</updated></entry></feed>';
    const { impl } = fakeFetch([ROBOTS, [/new\.xml$/, () => ({ body: rss })], [/atom\.xml$/, () => ({ body: atom })]]);
    const feedDoc = doc(base({ kind: 'feed', strategy: { type: 'feed', paths: ['/new.xml', '/atom.xml'] }, map: { externalId: { field: 'link' }, kind: 'mcp-server', name: { field: 'title' }, description: { field: 'description' }, updatedAt: { field: 'pubDate' } }, filter: { any: [{ field: 'name', tokens: ['mcp'] }, { field: 'description', phrases: ['model context protocol'] }] } }));
    const f = await createDslConnector(feedDoc, { fetchImpl: impl, sleep: noSleep }).search({ mode: 'broad', limit: 10 });
    expect(f.drafts.map((d) => d.name)).toEqual(['weather-mcp', 'notes-mcp']);
    expect(createDslConnector(feedDoc, {}).supportsFullSync).toBe(false);
    const gh = { id: 'github', client: { async get(p: string) { return p.endsWith('/commits/HEAD') ? 'h'.repeat(40) : JSON.stringify({ plugins: [{ id: 'p1', name: 'One' }] }); } }, async health() { return { ok: true, authenticated: true, detail: '' }; } } as any;
    const ghDoc = doc(base({ host: 'https://github.com', kind: 'marketplace', strategy: { type: 'github-file', repo: 'acme/catalog', path: 'catalog.json', items: 'plugins' }, map: { externalId: { template: 'cat:{id}' }, kind: 'plugin', name: { field: 'name' } } }));
    const g = await createDslConnector(ghDoc, { github: gh }).search({ mode: 'full', limit: Infinity });
    expect(g.drafts.map((d) => d.externalId)).toEqual(['cat:p1']);
    const again = await createDslConnector(ghDoc, { github: gh }).search({ mode: 'incremental', limit: 10, cursor: g.cursor });
    expect(again.drafts).toEqual([]);
  });

  it('documents that need authentication or are not allowed make no request and say why', async () => {
    const { impl, calls } = fakeFetch([]);
    for (const raw of BUILTIN_CONNECTOR_DOCS.filter((d: any) => !d.access.allowed)) {
      const c = createDslConnector(doc(raw), { fetchImpl: impl });
      expect((await c.health()).ok).toBe(false);
      await expect(c.search({ mode: 'broad', limit: 1 })).rejects.toThrow(/not queried/);
      expect(c.terms).toMatchObject({ allowed: false, basis: expect.stringMatching(/^(AUTH_REQUIRED|BLOCKED): /) });
    }
    expect(calls).toEqual([]);
  });

  it('pattern matching and filters need no regular expressions', () => {
    expect(matchPattern('/servers/{owner}/{name}', 'https://src.example/servers/a/b', 'https://src.example')).toEqual({ owner: 'a', name: 'b' });
    expect(matchPattern('/servers/{owner}/{name}', 'https://src.example/es/servers/a/b', 'https://src.example')).toBeNull();
    expect(matchPattern('/servers/{owner}/{name}', 'https://other.example/servers/a/b', 'https://src.example')).toBeNull();
    const d = { externalId: 'x', kind: 'skill' as const, name: 'pdf-mcp', description: 'Model Context Protocol bridge', topics: ['docs'] };
    expect(filterMatches({ all: [{ field: 'name', tokens: ['mcp'] }, { not: { field: 'topics', equals: ['spam'] } }] }, d)).toBe(true);
    expect(filterMatches({ field: 'description', phrases: ['mcp server'] }, d)).toBe(false);
  });
});

describe('connector documents in a home (M4.2)', () => {
  it('loads valid documents from <home>/connectors, reports invalid ones, skips reused ids, never trusts them as official', () => {
    const sys = tempSystem();
    try {
      const dirc = path.join(sys.paths.home, 'connectors');
      fs.mkdirSync(dirc, { recursive: true });
      fs.writeFileSync(path.join(dirc, 'good.json'), JSON.stringify(jsonDoc({ id: 'my-source' })));
      fs.writeFileSync(path.join(dirc, 'bad.json'), JSON.stringify(base({ host: 'http://insecure.example', id: 'bad-one' })));
      fs.writeFileSync(path.join(dirc, 'taken.json'), JSON.stringify(jsonDoc({ id: 'github' })));
      fs.writeFileSync(path.join(dirc, 'broken.json'), '{ not json');
      expect(loadConnectorDocs(dirc).docs.map((d) => d.id)).toEqual(['my-source', 'github']);
      const reg = buildConnectorRegistry(sys, { token: null });
      expect(reg.get('my-source').official).toBe(false);
      expect(() => reg.get('bad-one')).toThrow();
      const again = new ConnectorRegistry().register({ ...reg.get('github') });
      const { problems } = registerConnectorDocs(again, sys, {});
      expect(problems.join('\n')).toMatch(/bad\.json: host/);
      expect(problems.join('\n')).toMatch(/broken\.json/);
      expect(problems.join('\n')).toMatch(/github: id already used/);
    } finally {
      sys.dispose();
    }
  });
});

it('refuses a document that is allowed and blocked at once', () => {
  const access = (over: object) => parseConnectorDoc(jsonDoc({ access: { allowed: true, auth: 'none', checkedAt: '2026-11-17', basis: 'fixture', ...over } })).ok;
  expect([access({}), access({ status: 'open' }), access({ allowed: false, status: 'blocked' }), access({ auth: 'oauth', status: 'auth-required' })]).toEqual([true, true, true, true]);
  expect([access({ status: 'blocked' }), access({ status: 'auth-required' }), access({ allowed: false, status: 'open' })]).toEqual([false, false, false]);
});

it('reads the rules of a robots file in any spelling of its letters and lines', () => {
  const robots = (rule: string) => parseRobots(`User-agent: *\nDisallow: ${rule}`);
  expect([robots('/ü').allowed('/%C3%BC'), robots('/%c3%bc').allowed('/%C3%BC/x'), robots('/%7Eann').allowed('/~ann')]).toEqual([false, false, false]);
  expect([robots('/ü').allowed('/u'), robots('/a%2Fb').allowed('/a/b')]).toEqual([true, true]);
  expect(parseRobots('User-agent: *\rDisallow: /').allowed('/x')).toBe(false);
});

it('a filter finds whole words of any script, also with a hyphen inside', () => {
  const matches = (name: string, token: string) => filterMatches({ field: 'name', tokens: [token] }, { name } as any);
  expect([matches('my mcp-server', 'mcp-server'), matches('погода сервер', 'сервер'), matches('my_mcp', 'mcp')]).toEqual([true, true, true]);
  expect([matches('server of mcp', 'mcp-server'), matches('mcp-servers', 'mcp-server'), matches('погодасервер', 'сервер'), matches('x', '-')]).toEqual([false, false, false, false]);
});
