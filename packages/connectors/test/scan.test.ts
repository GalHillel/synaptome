import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { CandidateDraft } from '@synaptome/core';
import { type FetchLike, createCollectiveBrainConnector, createDslConnector, createMcpRegistryConnector, filterMatches, parseConnectorDoc } from '../src/index';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-connectors-scan-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

const page = (body: unknown, headers: Record<string, string> = {}, status = 200) => ({ status, ok: status < 300, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), json: async () => body });
function source(over: Record<string, unknown>, answer: (url: URL, headers: Record<string, string>) => ReturnType<typeof page>, robots = 'User-agent: *\nAllow: /\n', cacheDir?: string) {
  const parsed = parseConnectorDoc({
    schema: 'synaptome.connector/v1', id: 'fixture', version: 1, title: 'Fixture', description: 'A fixture source', kind: 'registry', role: 'capabilities',
    host: 'https://src.example', access: { allowed: true, auth: 'none', checkedAt: '2026-11-17', basis: 'fixture' }, rate: { minIntervalMs: 250, maxRequests: 50 }, ...over,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join('; '));
  const fetchImpl = (async (url: string, init?: any) => (url.endsWith('/robots.txt') ? page(robots) : answer(new URL(url), init?.headers ?? {}))) as unknown as FetchLike;
  return createDslConnector(parsed.doc, { fetchImpl, sleep: async () => {}, cacheDir });
}
const map = { externalId: { template: 'fx:{id}' }, kind: 'skill', name: { field: 'name' } };
const json = (over: Record<string, unknown> = {}) => ({ map, strategy: { type: 'json', path: '/api/items', items: '$root', pagination: { type: 'none' }, ...over } });
const names = (r: { drafts: CandidateDraft[] }) => r.drafts.map((d) => d.name);

describe('sources, after an independent scan', () => {
  it('the health check asks about the path that a scan requests, and says what the rules say', async () => {
    const list = () => page([{ id: 1, name: 'a' }]);
    const queried = source(json({ path: '/api/items?kind=mcp' }), list, 'User-agent: *\nDisallow: /*?*kind=\n');
    expect(await queried.health()).toMatchObject({ ok: false, detail: expect.stringMatching(/disallows \/api\/items\?kind=mcp/) });
    await expect(queried.search({ mode: 'full', limit: Infinity })).rejects.toThrow(/disallows/);
    expect(await source(json(), list).health()).toMatchObject({ ok: true, detail: expect.stringMatching(/ allows \/api\/items/) });
  });

  it('counts an entry without an id, also when the id is built from a template', async () => {
    const r = await source(json(), () => page([{ name: 'a' }, { name: 'b' }, { id: 3, name: 'c' }])).search({ mode: 'full', limit: Infinity });
    expect(r.drafts.map((d) => d.externalId)).toEqual(['fx:3']);
    expect(r.notes?.join(' ')).toContain('2 without an id or name');
  });

  it('compares a topic with each topic of an entry', () => {
    const d = { externalId: 'x', kind: 'skill', name: 'x', topics: ['Spam', 'docs'] } as CandidateDraft;
    expect(filterMatches({ field: 'topics', equals: ['spam'] }, d)).toBe(true);
    expect(filterMatches({ field: 'topics', equals: ['spam docs'] }, d)).toBe(false);
  });

  it('a broad scan that used up its requests goes on from there the next time', async () => {
    const all = Array.from({ length: 7 }, (_, i) => ({ id: i, name: `n${i + 1}` }));
    const c = source({ ...json({ pagination: { type: 'page', param: 'page', start: 1, size: 1 } }), rate: { minIntervalMs: 250, maxRequests: 3 } }, (u) => {
      const at = Number(u.searchParams.get('page'));
      return page(all.slice(at - 1, at));
    });
    const seen: string[][] = [];
    let cursor: any;
    while (seen.flat().length < 7 && seen.length < 7) {
      const r = await c.search({ mode: 'broad', limit: 5, cursor });
      cursor = r.cursor;
      seen.push(names(r));
    }
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.flat()).toEqual(all.map((x) => x.name));
  });

  const sitemap = { map: { externalId: { field: 'url' }, kind: 'skill', name: { field: 'name' } }, strategy: { type: 'sitemap', path: '/sitemap.xml', match: '/s/{name}' } };
  const listed = (count: number) => (_: URL, headers: Record<string, string>) => (headers['If-None-Match'] ? page('', {}, 304) : page(`<urlset>${Array.from({ length: count }, (_x, i) => `<url><loc>https://src.example/s/n${i + 1}</loc></url>`).join('')}</urlset>`, { etag: '"1"' }));

  it('a list that is read as a whole keeps to the budget of the person, and the next scan brings the rest', async () => {
    const c = source(sitemap, listed(12), undefined, path.join(folder, 'sitemap'));
    const first = await c.search({ mode: 'broad', limit: 5, budget: 5 });
    expect(names(first)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']);
    expect(first.stoppedEarly).toMatch(/budget/);
    const second = await c.search({ mode: 'broad', limit: 5, budget: 5, cursor: first.cursor });
    expect(names(second)).toEqual(['n6', 'n7', 'n8', 'n9', 'n10']);
    const rest = await c.search({ mode: 'incremental', limit: 5, cursor: second.cursor });
    expect(names(rest)).toEqual(['n11', 'n12']);
    expect(rest.stoppedEarly).toBeUndefined();
    expect((await c.search({ mode: 'incremental', limit: 5, cursor: rest.cursor })).drafts).toEqual([]);
  });

  it('without a budget the whole list arrives, and a search for a need stays short', async () => {
    const c = source(sitemap, listed(12), undefined, path.join(folder, 'whole'));
    expect((await c.search({ mode: 'broad', limit: 5 })).drafts).toHaveLength(12);
    expect((await c.search({ mode: 'need', query: 'n1', limit: 2 })).drafts).toHaveLength(2);
  });

  it('the curated catalog keeps to the budget too, and the next scan brings the rest', async () => {
    const list = Array.from({ length: 7 }, (_, i) => ({ slug: `s${i + 1}`, name: `s${i + 1}`, title: `S${i + 1}`, description: 'x' }));
    const c = createCollectiveBrainConnector({ fetchImpl: (async (_url: string, init?: any) => (init?.headers?.['If-None-Match'] ? page('', {}, 304) : page({ skills: list }, { etag: '"1"' }))) as any });
    const first = await c.search({ mode: 'broad', limit: 5, budget: 5 });
    expect(first.drafts).toHaveLength(5);
    expect(first.stoppedEarly).toMatch(/budget/);
    const rest = await c.search({ mode: 'incremental', limit: 5, cursor: first.cursor });
    expect(new Set([...names(first), ...names(rest)]).size).toBe(7);
  });

  it('a full sync of pages keeps to the budget and says so', async () => {
    const c = source(json({ pagination: { type: 'page', param: 'page', start: 1, size: 2 } }), (u) => {
      const at = Number(u.searchParams.get('page'));
      return page(at > 9 ? [] : [{ id: at * 2, name: `a${at}` }, { id: at * 2 + 1, name: `b${at}` }]);
    });
    const r = await c.search({ mode: 'full', limit: 4, budget: 4 });
    expect(names(r)).toEqual(['a1', 'b1', 'a2', 'b2']);
    expect(r.stoppedEarly).toBeTruthy();
  });

  it('a full sync of the server registry keeps to the budget and goes on from there', async () => {
    const server = (n: number) => ({ server: { name: `acme/s${n}`, version: '1.0.0', description: 'x' }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } } });
    const c = createMcpRegistryConnector({ fetchImpl: (async (url: string) => {
      const q = new URL(url).searchParams;
      const from = Number(q.get('cursor') ?? 0);
      const to = Math.min(9, from + Number(q.get('limit')));
      return page({ servers: Array.from({ length: to - from }, (_, i) => server(from + i)), metadata: to < 9 ? { nextCursor: String(to) } : {} });
    }) as any });
    const stored: string[] = [];
    let cursor: any;
    const onPage = (p: { drafts: CandidateDraft[]; cursor: unknown }) => {
      stored.push(...p.drafts.map((d) => d.externalId));
      cursor = p.cursor;
    };
    const first = await c.search({ mode: 'full', limit: 4, budget: 4, onPage });
    expect(stored).toHaveLength(4);
    expect(first.stoppedEarly).toMatch(/budget of 4 item/);
    await c.search({ mode: 'full', limit: Infinity, cursor, onPage });
    expect(new Set(stored).size).toBe(9);
  });
});
