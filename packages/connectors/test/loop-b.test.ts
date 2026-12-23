import { afterEach, describe, expect, it } from 'vitest';
import { type CandidateDraft, type DiscoveryConnector, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, getSourceCandidate, listSourceCandidates, promoteCandidate, rejectCandidate, retireSource, runLoopB, scan, sourceIdFor, syncSources } from '@synaptome/discovery';
import { type FetchLike, loopBTools, registerPromotedSources } from '../src/index';

let sys: ReturnType<typeof tempSystem> | undefined;
afterEach(() => {
  sys?.dispose();
  sys = undefined;
});

const MARKET = sourceIdFor({ config: { type: 'marketplace', repo: 'newowner/plugins' } });
const REGISTRY = 'found-mcp-newregistry-example-5cb44634';
const HEAD = 'a'.repeat(40);
const MANIFEST = { name: 'new', plugins: [{ name: 'alpha', description: 'Alpha plugin', source: './plugins/alpha' }, { name: 'beta', description: 'Beta plugin', source: './plugins/beta' }] };

function fixture(id: string, drafts: CandidateDraft[], over: Partial<DiscoveryConnector> = {}): DiscoveryConnector {
  return {
    id, kind: 'list', title: id, description: 'fixture', official: false,
    health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
    search: async () => ({ drafts, cursor: {}, notes: [] }),
    fetchPackage: async () => ({ files: [], skipped: [], provenance: { url: 'x', method: 'fixture', verified: false } }),
    ...over,
  };
}
function fakeGithub() {
  const calls: string[] = [];
  const client = {
    async get(p: string) {
      calls.push(p);
      if (p === '/repos/newowner/plugins/contents/.claude-plugin/marketplace.json' || p.startsWith('/repos/newowner/plugins/contents/.claude-plugin/marketplace.json?ref=')) return JSON.stringify(MANIFEST);
      if (p === '/repos/newowner/plugins/commits/HEAD') return HEAD;
      if (p.startsWith('/repos/newowner/plugins/git/trees/')) return { truncated: false, tree: [{ path: 'plugins/alpha', type: 'tree', sha: 't1' }, { path: 'plugins/beta', type: 'tree', sha: 't2' }] };
      throw new Error('GitHub responded 404 Not Found');
    },
  };
  return { github: { id: 'github', client, async health() { return { ok: true, authenticated: true, detail: '' }; }, async search() { return { drafts: [] }; }, async fetchPackage() { throw new Error('x'); } } as any, calls };
}
const fakeWeb: FetchLike = async (url) => {
  const u = new URL(url);
  const json = (b: unknown) => ({ status: 200, ok: true, headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? 'application/json' : null) }, text: async () => JSON.stringify(b) });
  if (u.pathname === '/robots.txt') return { status: 200, ok: true, headers: { get: () => 'text/plain' }, text: async () => 'User-agent: *\nAllow: /\n' };
  if (u.hostname === 'mcp.newregistry.example' && u.pathname === '/v0.1/servers') return json({ servers: [{ server: { name: 'io.example/one', description: 'One', version: '1' } }, { server: { name: 'io.example/two', description: 'Two', version: '1' } }], metadata: {} });
  return { status: 404, ok: false, headers: { get: () => 'text/html' }, text: async () => 'not found' };
};

async function seed(admission: 'ask' | 'allow-listed-shapes') {
  sys = tempSystem();
  setSetting(sys.db, 'discovery.sourceAdmission', admission);
  const { github, calls } = fakeGithub();
  const registry = fixture('mcp-registry', [{ externalId: 'io.github.newowner/tool', kind: 'mcp-server', name: 'tool', description: 'A tool', repo: 'newowner/tool' }], { kind: 'registry' });
  const catalog = fixture('catalog', [
    { externalId: 'cat:1', kind: 'plugin', name: 'their plugins', description: 'Plugins by newowner', repo: 'newowner/plugins', url: 'https://github.com/newowner/plugins' },
    { externalId: 'cat:2', kind: 'mcp-server', name: 'a server', description: 'A server listed on a new registry', url: 'https://mcp.newregistry.example/servers/one' },
    { externalId: 'cat:3', kind: 'skill', name: 'plain', description: 'A plain repository', repo: 'someone/plain' },
  ]);
  const reg = new ConnectorRegistry().register(registry).register(catalog);
  syncSources(sys, reg);
  await scan(sys, reg.get('mcp-registry'), { mode: 'broad', limit: 10 });
  await scan(sys, reg.get('catalog'), { mode: 'broad', limit: 10 });
  const tools = loopBTools(sys, { github, fetchImpl: fakeWeb, sleep: async () => {} });
  return { reg, tools, github, calls };
}

describe('Loop B: a source that was never hardcoded (M5 acceptance test)', () => {
  it('a repository linked by a known catalog becomes a source through Loop B, and its capabilities arrive, with the full trail', async () => {
    const { reg, tools, github } = await seed('allow-listed-shapes');
    expect(JSON.stringify(reg.list().map((c) => c.id))).not.toMatch(/newowner/);
    const r = await runLoopB(sys!, tools, { budget: 10, known: { repos: new Set(), hosts: new Set() } });
    expect(r.promoted.sort()).toEqual([REGISTRY, MARKET]);
    expect(r.unrelated).toBeGreaterThanOrEqual(2);
    const cand = getSourceCandidate(sys!, 'github:newowner/plugins')!;
    expect(cand).toMatchObject({ status: 'promoted', shape: 'marketplace-manifest', sourceId: MARKET, decidedBy: 'standing-source-policy', configVersion: 1 });
    expect(cand.reason).toMatch(/registry-verified publisher \(newowner\)/);
    expect(cand.refs).toEqual([{ fromSource: 'catalog', kind: 'repository', count: 1, example: expect.stringMatching(/^c-/) }]);
    expect(cand.dryRun).toMatchObject({ entries: 2, novel: 2 });
    const reg2 = new ConnectorRegistry().register(reg.get('mcp-registry')).register(reg.get('catalog'));
    registerPromotedSources(reg2, sys!, { github, fetchImpl: fakeWeb });
    syncSources(sys!, reg2);
    const s = await scan(sys!, reg2.get(MARKET), { mode: 'full' });
    expect(s.status).toBe('completed');
    expect(sys!.db.all<any>("SELECT name FROM candidates WHERE source_id=? ORDER BY name", MARKET).map((x) => x.name)).toEqual(['alpha', 'beta']);
    expect(reg2.get(MARKET).official).toBe(false);
    const s2 = await scan(sys!, reg2.get(REGISTRY), { mode: 'full' });
    expect(s2.status).toBe('completed');
    expect(s2.added).toBe(2);
  }, 30_000);

  it('under the default policy found sources wait for a person; promote, reject and retire are recorded', async () => {
    const { reg, tools, github } = await seed('ask');
    const r = await runLoopB(sys!, tools, { budget: 10, known: { repos: new Set(), hosts: new Set() } });
    expect(r.promoted).toEqual([]);
    expect(r.awaiting.sort()).toEqual(['github:newowner/plugins', 'host:mcp.newregistry.example']);
    expect(listSourceCandidates(sys!, { status: 'awaiting-decision' }).map((c) => c.reason)).toEqual([expect.stringMatching(/a person decides/), expect.stringMatching(/a person decides/)]);
    expect(sys!.db.get<any>("SELECT COUNT(*) n FROM notifications WHERE kind='source-candidate'").n).toBe(1);
    promoteCandidate(sys!, 'github:newowner/plugins', 'owner-cli', 'reviewed the manifest');
    rejectCandidate(sys!, 'host:mcp.newregistry.example', 'cli', 'not wanted');
    const reg2 = new ConnectorRegistry();
    registerPromotedSources(reg2, sys!, { github, fetchImpl: fakeWeb });
    expect(reg2.list().map((c) => c.id)).toEqual([MARKET]);
    syncSources(sys!, reg2);
    retireSource(sys!, MARKET, 'cli', 'stopped publishing');
    const reg3 = new ConnectorRegistry();
    registerPromotedSources(reg3, sys!, { github, fetchImpl: fakeWeb });
    expect(reg3.list()).toEqual([]);
    expect(() => retireSource(sys!, 'catalog', 'cli', 'x')).toThrow(/not a source found by source discovery/);
    expect((await runLoopB(sys!, tools, { budget: 10, known: { repos: new Set(), hosts: new Set() } })).proposed).toBe(0);
  }, 30_000);
});
