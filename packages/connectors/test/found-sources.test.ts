import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type CandidateDraft, listNotifications, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, type LoopBTools, getSourceCandidate, promoteCandidate, recordRefs, refsOf, retireSource, runLoopB, scan, sourceChecks, sourceIdFor, syncSources } from '@synaptome/discovery';
import { type FetchLike, createNpmConnector, loopBTools, registerPromotedSources } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

type Page = { status?: number; type?: string; body?: string; location?: string } | Error;
const web = (pages: Record<string, Page>, seen: string[] = []): FetchLike => async (url) => {
  seen.push(url);
  const p = pages[url] ?? (url.endsWith('/robots.txt') ? { body: 'User-agent: *\nAllow: /\n', type: 'text/plain' } : { status: 404, body: 'not found' });
  if (p instanceof Error) throw p;
  const status = p.status ?? 200;
  const headers: Record<string, string | undefined> = { 'content-type': p.type ?? 'text/html', location: p.location };
  return { status, ok: status < 400, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => p.body ?? '' };
};
const MANIFEST = JSON.stringify({ name: 'm', plugins: [{ name: 'alpha', description: 'Alpha', source: './alpha' }] });
const github = (answer: (path: string) => string) => ({ id: 'github', client: { get: async (p: string) => answer(p) } }) as any;
const notFound = () => {
  throw new Error('GitHub responded 404 Not Found');
};
const tools = (pages: Record<string, Page>, over: { github?: any; seen?: string[]; resolve?: (host: string) => Promise<string[]> } = {}) =>
  loopBTools(sys, { github: over.github ?? github(notFound), fetchImpl: web(pages, over.seen), sleep: async () => undefined, ...(over.resolve ? { resolve: over.resolve } : {}) } as any);
const propose = (...targets: string[]) => recordRefs(sys, 'catalog', targets.map((target) => ({ ref: { target, kind: 'homepage' as const }, candidateId: 'c-1' })));
const run = (t: LoopBTools, now?: string) => runLoopB(sys, t, { budget: 10, known: { repos: new Set(), hosts: new Set() }, now });
const T = '2026-12-01T08:00:00.000Z';
const hours = (n: number) => new Date(Date.parse(T) + n * 3_600_000).toISOString();
const REGISTRY = { type: 'application/json', body: JSON.stringify({ servers: [{ server: { name: 'io.example/one', description: 'One', version: '1' } }], metadata: {} }) };

describe('who may admit a found source', () => {
  it('only the owner, or the standing policy when it really admits this source', async () => {
    propose('host:mcp.found.example');
    await run(tools({ 'https://mcp.found.example/v0.1/servers?limit=1': REGISTRY, 'https://mcp.found.example/v0.1/servers?version=latest&limit=100': REGISTRY }));
    expect(getSourceCandidate(sys, 'host:mcp.found.example')!.status).toBe('awaiting-decision');
    for (const by of ['cli', 'web', 'mcp', 'standing-source-policy']) expect(() => promoteCandidate(sys, 'host:mcp.found.example', by, 'x'), by).toThrow(/owner's decision/);
    expect(promoteCandidate(sys, 'host:mcp.found.example', 'owner-cli', 'reviewed')).toMatchObject({ status: 'promoted', decidedBy: 'owner-cli' });
  });

  it('a retired source stays off in every process, and an admitted one is on again', async () => {
    propose('github:acme/plugins');
    const gh = github((p) => (p.includes('marketplace.json') ? MANIFEST : notFound()));
    await run(tools({}, { github: gh }));
    const { sourceId } = promoteCandidate(sys, 'github:acme/plugins', 'owner-cli', 'reviewed');
    const reg = new ConnectorRegistry();
    registerPromotedSources(reg, sys, { github: gh });
    syncSources(sys, reg);
    const enabled = () => sys.db.get<any>('SELECT enabled FROM sources WHERE id=?', sourceId!).enabled;
    expect(enabled()).toBe(1);
    retireSource(sys, sourceId!, 'owner-cli', 'stopped');
    syncSources(sys, reg);
    expect(enabled()).toBe(0);
    promoteCandidate(sys, 'github:acme/plugins', 'owner-cli', 'publishing again');
    syncSources(sys, reg);
    expect(enabled()).toBe(1);
  });
});

describe('a source that cannot be read now', () => {
  it('is tried again later with growing waits, and given up only after several attempts', async () => {
    propose('host:down.found.example', 'host:busy.found.example', 'github:acme/plugins');
    const pages: Record<string, Page> = { 'https://down.found.example/robots.txt': new Error('getaddrinfo ENOTFOUND'), 'https://busy.found.example/': { status: 503 } };
    let up = false;
    const gh = github(() => (up ? MANIFEST : (() => { throw new Error('GitHub responded 502 Bad Gateway'); })()));
    const status = (t: string) => getSourceCandidate(sys, t)!.status;
    const first = await run(tools(pages, { github: gh }), T);
    expect(first).toMatchObject({ classified: 0, postponed: 3 });
    expect(['host:down.found.example', 'host:busy.found.example', 'github:acme/plugins'].map(status)).toEqual(['new', 'new', 'new']);
    expect((await run(tools(pages, { github: gh }), hours(1))).postponed).toBe(0);
    up = true;
    expect((await run(tools(pages, { github: gh }), hours(24))).awaiting).toEqual(['github:acme/plugins']);
    for (let day = 2; day < 40; day++) await run(tools(pages, { github: gh }), hours(24 * day));
    expect(getSourceCandidate(sys, 'host:down.found.example')).toMatchObject({ status: 'unrelated', shape: 'unreachable', evidence: [expect.stringMatching(/ENOTFOUND.*5 attempts/)] });
  });

  it('is not given up while this computer is offline, and is given up once other sources answer again', async () => {
    propose('host:mcp.found.example', 'host:gone.found.example');
    const offline = () => { throw new Error('getaddrinfo ENOTFOUND'); };
    const pages: Record<string, Page> = { 'https://mcp.found.example/v0.1/servers?limit=1': REGISTRY, 'https://mcp.found.example/v0.1/servers?version=latest&limit=100': REGISTRY, 'https://gone.found.example/robots.txt': new Error('getaddrinfo ENOTFOUND') };
    let up = false;
    const fetchImpl: FetchLike = async (url) => (up ? web(pages)(url) : offline());
    const pass = (day: number) => run(loopBTools(sys, { github: github(notFound), fetchImpl, sleep: async () => undefined }), hours(24 * day));
    for (let day = 0; day < 10; day++) expect((await pass(day)).postponed, `day ${day}`).toBe(2);
    up = true;
    expect((await pass(10)).awaiting).toEqual(['host:mcp.found.example']);
    const npm = createNpmConnector({ fetchImpl: web({}) });
    for (let day = 11; day < 30; day++) await pass(day);
    expect(getSourceCandidate(sys, 'host:gone.found.example')!.status).toBe('new');
    syncSources(sys, new ConnectorRegistry().register(npm));
    sys.db.run('INSERT INTO source_checks (source_id, at, ok, requests) VALUES (?,?,1,1)', 'npm', hours(24 * 60));
    for (let day = 30; day < 60; day++) await pass(day);
    expect(getSourceCandidate(sys, 'host:gone.found.example')).toMatchObject({ status: 'unrelated', shape: 'unreachable' });
  });

  it('does not keep the others from being read, and what was found before a rate limit is announced', async () => {
    propose('github:a/one', 'github:b/two', 'github:c/three');
    const gh = github((p) => {
      if (p.includes('/a/one/')) return MANIFEST;
      if (p.includes('/b/two/')) return '{broken';
      throw new Error('GitHub core rate limit reached');
    });
    const t = tools({}, { github: gh });
    const real = t.connectorFor;
    t.connectorFor = (id, cfg) => ({ ...real(id, cfg), search: async () => ({ drafts: [] }) });
    const r = await run(t, T);
    expect(r.awaiting).toEqual(['github:a/one']);
    expect(r.stopped).toMatch(/rate limit/);
    expect(getSourceCandidate(sys, 'github:b/two')).toMatchObject({ status: 'unrelated', evidence: [expect.stringMatching(/not valid JSON/)] });
    expect(getSourceCandidate(sys, 'github:c/three')!.status).toBe('new');
    expect(listNotifications(sys, { unreadOnly: true }).map((n) => n.kind)).toEqual(['source-candidate']);
  });
});

describe('addresses inside a network', () => {
  const d = (url: string): CandidateDraft => ({ externalId: 'x', kind: 'mcp-server', name: 'x', description: '', url });
  it('are never proposed from what a source lists', () => {
    for (const host of ['127.0.0.1', '10.0.0.5', '[::1]', '[fd00::1]', '169.254.169.254', 'localhost', 'app.localhost', 'printer.local', 'router', 'vault.internal', 'nas.lan', '8.8.8.8']) expect(refsOf(d(`https://${host}/mcp`)), host).toEqual([]);
    expect(refsOf(d('https://mcp.found.dev/x'))).toEqual([{ target: 'host:mcp.found.dev', kind: 'homepage' }]);
    propose('host:10.0.0.5', 'host:localhost');
    return run(tools({})).then((r) => expect(r.proposed).toBe(0));
  });

  it('are not requested when a public name resolves or redirects to them', async () => {
    propose('host:inside.found.dev', 'host:hop.found.dev', 'host:mixed.found.dev');
    const seen: string[] = [];
    const resolve = async (host: string) => ({ 'inside.found.dev': ['192.168.1.4'], 'mixed.found.dev': ['93.184.215.14', '::ffff:10.0.0.1'], 'hop.found.dev': ['93.184.215.14'] })[host] ?? ['127.0.0.1'];
    const t = tools({ 'https://hop.found.dev/': { status: 302, location: 'https://metadata.found.dev/latest' } }, { seen, resolve });
    await run(t);
    expect(new Set(seen.map((u) => new URL(u).hostname))).toEqual(new Set(['hop.found.dev']));
    for (const x of ['inside', 'mixed', 'hop']) expect(getSourceCandidate(sys, `host:${x}.found.dev`)!.status, x).toBe('unrelated');
  });

  it('a found document source checks every request the same way', async () => {
    const seen: string[] = [];
    const t = tools({}, { seen, resolve: async () => ['10.1.1.1'] });
    const doc = { schema: 'synaptome.connector/v1', id: 'found-x', version: 1, title: 'x', description: 'x', kind: 'feed', role: 'reference', host: 'https://moved.found.dev', access: { allowed: true, auth: 'none', checkedAt: '2026-12-01', basis: 'x' }, rate: { minIntervalMs: 250, maxRequests: 5 }, strategy: { type: 'feed', paths: ['/feed.xml'] }, map: { externalId: { field: 'link' }, kind: 'skill', name: { field: 'title' } } };
    await expect(t.connectorFor('found-x', { type: 'document', doc }).search({ mode: 'broad', limit: 5 })).rejects.toThrow(/private address/);
    expect(seen).toEqual([]);
  });
});

it('a feed is found in any attribute order and quoting, and a broken link is passed over', async () => {
  const feeds: Record<string, string> = {
    'one.found.dev': '<link href="/a.xml?x=1&amp;y=2" rel="alternate" type="application/rss+xml">',
    'two.found.dev': "<link rel=alternate type='application/atom+xml' href='/b.xml'/>",
    'three.found.dev': '<link type="application/rss+xml" href="http://[bad"><link type=application/rss+xml href=/c.xml>',
  };
  propose(...Object.keys(feeds).map((h) => `host:${h}`));
  await run(tools(Object.fromEntries(Object.entries(feeds).map(([h, body]) => [`https://${h}/`, { body }]))));
  const path = (h: string) => (getSourceCandidate(sys, `host:${h}`)!.config as any)?.doc.strategy.paths[0];
  expect(Object.keys(feeds).map(path)).toEqual(['/a.xml?x=1&y=2', '/b.xml', '/c.xml']);
});

it('different places never share a source id', () => {
  const mk = (repo: string) => sourceIdFor({ config: { type: 'marketplace', repo } });
  const long = 'a-very-long-organisation-name/with-a-very-long-repository-name';
  const ids = [mk('a-b/c'), mk('a/b-c'), mk(`${long}-one`), mk(`${long}-two`)];
  expect(new Set(ids).size).toBe(4);
  for (const id of ids) expect(id).toMatch(/^mk-[a-z0-9-]{1,45}$/);
});

it('requests that really went out are counted, also when the search fails', async () => {
  let n = 0;
  const c = createNpmConnector({ fetchImpl: async (url) => {
    if (++n > 3) throw new Error('socket hang up');
    return web({ [url]: { type: 'application/json', body: '{"objects":[],"total":0}' } })(url);
  } });
  syncSources(sys, new ConnectorRegistry().register(c));
  await scan(sys, c, { mode: 'broad' });
  expect(sourceChecks(sys, 'npm').reduce((a, x) => a + x.requests, 0)).toBe(n);
});
