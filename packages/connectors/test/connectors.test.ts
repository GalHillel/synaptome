import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { type FetchLike, buildConnectorRegistry, createGitHubConnector, createLocalClaudeConnector, createMcpRegistryConnector, createNpmConnector, createPypiRssConnector, createRepoListConnector, createSkillsShConnector, createBlockedConnector, createMarketplaceConnector, entryLocation, createDockerCatalogConnector, parseYamlLite, createCollectiveBrainConnector, detectUnits, repositoryLinks } from '../src/index';

/** Fake HTTP: ordered [pattern, responder] routes; records every requested URL. */
function fakeFetch(routes: [RegExp, (url: string, headers: Record<string, string>) => { status?: number; body: unknown; headers?: Record<string, string> }][]) {
  const calls: string[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push(url);
    const route = routes.find(([re]) => re.test(url));
    const r = route ? route[1](url, init?.headers ?? {}) : { status: 404, body: { message: 'Not Found' } };
    const headers: Record<string, string> = { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '25', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60), ...(r.headers ?? {}) };
    const status = r.status ?? 200;
    return { status, ok: status >= 200 && status < 300, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
  };
  return { impl, calls };
}

const COMMIT = 'c'.repeat(40);
const repo = { full_name: 'acme/skills', description: 'Acme agent skills', default_branch: 'main', stargazers_count: 900, pushed_at: '2026-10-01T00:00:00Z', topics: ['agent-skills'], archived: false, fork: false, license: { spdx_id: 'MIT' }, owner: { login: 'acme' }, html_url: 'https://github.com/acme/skills' };
const tree = {
  sha: 'roottree', truncated: false,
  tree: [
    { path: 'pdf', type: 'tree', sha: 'pdftree' },
    { path: 'pdf/SKILL.md', type: 'blob', sha: 'b1', size: 120 },
    { path: 'pdf/scripts/run.py', type: 'blob', sha: 'b2', size: 40 },
    { path: 'pdf/logo.png', type: 'blob', sha: 'b3', size: 999 },
    { path: 'agents/reviewer.md', type: 'blob', sha: 'b4', size: 80 },
    { path: 'README.md', type: 'blob', sha: 'b5', size: 10 },
  ],
};
const githubRoutes = (): Parameters<typeof fakeFetch>[0] => [
  [/\/rate_limit$/, () => ({ body: { resources: { core: { limit: 5000, remaining: 4990, reset: 1 }, search: { limit: 30, remaining: 30, reset: 1 } } } })],
  [/\/search\/repositories/, () => ({ body: { total_count: 1, items: [repo] }, headers: { 'x-ratelimit-resource': 'search' } })],
  [/\/commits\/main$/, () => ({ body: COMMIT })],
  [/\/git\/trees\//, () => ({ body: tree })],
  [/\/git\/blobs\/b1$/, () => ({ body: '---\nname: pdf\ndescription: Work with PDF files\n---\n# PDF\n' })],
  [/\/git\/blobs\/b2$/, () => ({ body: 'print("hi")\n' })],
  [/\/git\/blobs\/b4$/, () => ({ body: '---\nname: reviewer\ndescription: Reviews code\n---\nYou review.' })],
  [/\/license/, () => ({ body: { path: 'LICENSE', license: { spdx_id: 'MIT' }, content: Buffer.from('MIT License\n\nCopyright (c) Acme').toString('base64') } })],
  [/\/repos\/acme\/skills$/, () => ({ body: repo })],
];

let sys: ReturnType<typeof tempSystem> | undefined;
afterEach(() => {
  sys?.dispose();
  sys = undefined;
});

describe('unit detection', () => {
  it('finds skills, agents, plugins, prompts, workflows, hooks and MCP manifests, not only SKILL.md', () => {
    const units = detectUnits(['skills/a/SKILL.md', 'skills/a/ref.md', '.claude-plugin/plugin.json', 'agents/x.md', 'agents/README.md', 'commands/go.md', 'workflows/ship.yaml', '.github/workflows/ci.yml', 'hooks/hooks.json', 'server.json', 'node_modules/z/SKILL.md', 'tests/fixtures/SKILL.md']);
    expect(units.map((u) => `${u.kind}:${u.path}`).sort()).toEqual(['agent:agents/x.md', 'hook:hooks', 'mcp-server:', 'plugin:', 'prompt:commands/go.md', 'skill:skills/a', 'workflow:workflows/ship.yaml']);
  });
});

describe('GitHub connector', () => {
  it('expands repositories into pinned, described units with licence evidence', async () => {
    const { impl } = fakeFetch(githubRoutes());
    const gh = createGitHubConnector({ fetchImpl: impl, token: 't' });
    expect((await gh.health()).ok).toBe(true);
    const r = await gh.search({ mode: 'need', query: 'pdf', limit: 10 });
    const skill = r.drafts.find((d) => d.kind === 'skill')!;
    expect(skill).toMatchObject({ externalId: 'acme/skills:pdf#skill', name: 'pdf', description: 'Work with PDF files', ref: COMMIT, upstreamVersion: 'pdftree', licenseSpdx: 'MIT', publisher: 'acme', path: 'pdf' });
    expect(r.drafts.find((d) => d.kind === 'agent')).toMatchObject({ name: 'reviewer', path: 'agents/reviewer.md' });
    expect(r.notes!.join(' ')).toMatch(/API calls this scan/);
  });

  it('fetches a unit at its pinned commit, skips binaries and attaches the upstream licence', async () => {
    const { impl, calls } = fakeFetch(githubRoutes());
    const gh = createGitHubConnector({ fetchImpl: impl, token: 't' });
    const pkg = await gh.fetchPackage({ externalId: 'acme/skills:pdf#skill', repo: 'acme/skills', ref: COMMIT, path: 'pdf', raw: { isDir: true } });
    expect(pkg.files.map((f) => f.path).sort()).toEqual(['.upstream/LICENSE', 'SKILL.md', 'scripts/run.py']);
    expect(pkg.skipped).toEqual([{ path: 'logo.png', reason: 'binary file not fetched' }]);
    expect(pkg.license).toMatchObject({ spdx: 'MIT' });
    expect(pkg.provenance.verified).toBe(true);
    expect(calls.some((u) => u.includes(`/git/trees/${COMMIT}`))).toBe(true);
  });

  it('reports vendored folders at any depth, links and submodules instead of leaving them out silently (D-079)', async () => {
    const at = (p: string, o: object = {}) => ({ path: `skills/pdf/${p}`, type: 'blob', mode: '100644', sha: 'sha-skill', size: 10, ...o });
    const github = createGitHubConnector({ token: 't', fetchImpl: fakeFetch([
      [/\/git\/trees\//, () => ({ body: { truncated: false, tree: [at('SKILL.md'), at('lib/node_modules/a/i.js'), at('lib/node_modules/b/node_modules/c.js'), at('ref/out', { mode: '120000' }), at('vendor', { type: 'commit', mode: '160000' })] } })],
      [/\/git\/blobs\//, () => ({ body: '# text' })],
      [/\/license/, () => ({ status: 404, body: {} })],
    ] as any).impl });
    const pkg = await github.fetchPackage({ externalId: 'x', repo: 'acme/skills', ref: COMMIT, path: 'skills/pdf', raw: { isDir: true } });
    expect(pkg.files.map((f) => f.path)).toEqual(['SKILL.md']);
    expect(pkg.skipped!.map((x) => x.path)).toEqual(['lib/node_modules', 'ref/out', 'vendor']);
  });

  it('stops at the search rate limit and keeps partial results instead of failing', async () => {
    let n = 0;
    const routes = githubRoutes();
    routes[1] = [/\/search\/repositories/, () => (++n === 1 ? { body: { total_count: 1, items: [repo] }, headers: { 'x-ratelimit-resource': 'search', 'x-ratelimit-remaining': '1' } } : { status: 403, body: { message: 'rate limited' }, headers: { 'x-ratelimit-resource': 'search', 'x-ratelimit-remaining': '0' } })];
    const { impl, calls } = fakeFetch(routes);
    const gh = createGitHubConnector({ fetchImpl: impl, token: 't' });
    const r = await gh.search({ mode: 'broad', limit: 50 });
    expect(r.drafts.length).toBeGreaterThan(0);
    expect(r.notes!.join(' ')).toMatch(/stopped early: GitHub search rate limit/);
    expect(calls.filter((u) => u.includes('/search/')).length).toBe(1); // the floor prevented a second search call
  });

  it('reuses ETag-cached responses', async () => {
    sys = tempSystem();
    const routes = githubRoutes();
    routes[3] = [/\/git\/trees\//, (_u, h) => (h['If-None-Match'] === '"v1"' ? { status: 304, body: '' } : { body: tree, headers: { etag: '"v1"' } })];
    const { impl } = fakeFetch(routes);
    const gh = createGitHubConnector({ fetchImpl: impl, token: 't', cacheDir: path.join(sys.paths.cache, 'gh') });
    await gh.search({ mode: 'need', query: 'repo:acme/skills', limit: 5 });
    await gh.search({ mode: 'need', query: 'repo:acme/skills', limit: 5 });
    expect(gh.client.cacheHits).toBe(1);
  });

  it('detects upstream changes per unit by tree sha', async () => {
    const { impl } = fakeFetch(githubRoutes());
    const gh = createGitHubConnector({ fetchImpl: impl, token: 't' });
    const base = { externalId: 'x', repo: 'acme/skills', path: 'pdf', raw: { defaultBranch: 'main' } };
    expect((await gh.checkUpdate!({ ...base, ref: COMMIT, upstreamVersion: 'pdftree' })).changed).toBe(false);
    expect((await gh.checkUpdate!({ ...base, ref: 'd'.repeat(40), upstreamVersion: 'pdftree' })).changed).toBe(false);
    expect((await gh.checkUpdate!({ ...base, ref: 'd'.repeat(40), upstreamVersion: 'oldtree' })).changed).toBe(true);
  });
});

describe('MCP registry connector', () => {
  const entry = (name: string, status = 'active') => ({ server: { name, description: 'd', version: '1.2.0', repository: { url: 'https://github.com/o/r' }, remotes: [{ type: 'streamable-http', url: 'https://x', headers: [{ isSecret: true }] }] }, _meta: { 'io.modelcontextprotocol.registry/official': { status, updatedAt: '2026-10-01T00:00:00Z' } } });
  it('normalizes active entries, walks the registry by cursor and treats records as metadata only', async () => {
    // Two pages, then the end. One scan with room for both walks both; a scan with room for one stops at the cursor.
    const { impl, calls } = fakeFetch([
      [/cursor=CUR/, () => ({ body: { servers: [entry('io.acme/db')], metadata: {} } })],
      [/\/v0\.1\/servers/, () => ({ body: { servers: [entry('io.acme/files'), entry('io.gone/x', 'deleted')], metadata: { nextCursor: 'CUR' } } })],
    ]);
    const c = createMcpRegistryConnector({ fetchImpl: impl });
    const all = await c.search({ mode: 'broad', limit: 10 });
    // Inactive entries come back labelled (the scan decides: never added when new, status updated when known).
    expect(all.drafts.map((d) => [d.externalId, d.upstreamStatus])).toEqual([['io.acme/files', 'active'], ['io.gone/x', 'deleted'], ['io.acme/db', 'active']]);
    expect(all.cursor.next).toBe(''); // reached the end
    expect(all.requests).toBe(2);
    expect(calls.every((u) => u.includes('/v0.1/'))).toBe(true);
    const r = await c.search({ mode: 'broad', limit: 1 });
    expect(r.drafts.filter((d) => d.upstreamStatus === 'active')).toHaveLength(1);
    expect(r.drafts[0]).toMatchObject({ kind: 'mcp-server', externalId: 'io.acme/files', repo: 'o/r', upstreamVersion: '1.2.0', publisher: 'io.acme' });
    expect(r.drafts[0].signals).toMatchObject({ needsSecret: true, remotes: 1 });
    expect(r.cursor.next).toBe('CUR');
    await c.search({ mode: 'broad', limit: 10, cursor: r.cursor });
    expect(calls.at(-1)).toMatch(/cursor=CUR/);
    const pkg = await c.fetchPackage({ externalId: 'io.acme/files', raw: r.drafts[0].raw });
    expect(pkg.files[0].path).toBe('server.json');
    expect(pkg.skipped[0].reason).toMatch(/not fetched or reviewed/);
  });

  it('full sync walks every page from the start, ignoring the stored cursor, and says whether it reached the end (M4)', async () => {
    const page = (n: number, next?: string) => ({ body: { servers: Array.from({ length: 100 }, (_, i) => entry(`io.p${n}/s${i}`)), metadata: next ? { nextCursor: next } : {} } });
    const { impl, calls } = fakeFetch([
      [/cursor=P3/, () => page(3)],
      [/cursor=P2/, () => page(2, 'P3')],
      [/\/v0\.1\/servers/, () => page(1, 'P2')],
    ]);
    const c = createMcpRegistryConnector({ fetchImpl: impl });
    expect(c.supportsFullSync).toBe(true);
    const r = await c.search({ mode: 'full', limit: 1_000_000, cursor: { next: 'P3', lastIncremental: '' } });
    expect(r.drafts).toHaveLength(300);
    expect(calls[0]).not.toMatch(/cursor=/); // started at the beginning, not at the stored broad cursor
    expect(r.stoppedEarly).toBeUndefined();
    expect(r.cursor.next).toBe('P3'); // the broad walk's own position is left alone
    // With too small a request budget the full sync is reported as not finished.
    const short = await createMcpRegistryConnector({ fetchImpl: impl, fullSyncMaxRequests: 2 }).search({ mode: 'full', limit: 1_000_000 });
    expect(short.drafts).toHaveLength(200);
    expect(short.stoppedEarly).toMatch(/request budget/);
  });
});

describe('local and policy-blocked sources', () => {
  it('indexes local Claude skills read-only', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
    fs.mkdirSync(path.join(root, 'skills', 'alpha'), { recursive: true });
    fs.writeFileSync(path.join(root, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha skill\n---\nbody');
    const before = fs.readdirSync(path.join(root, 'skills', 'alpha'));
    const c = createLocalClaudeConnector({ claudeRoot: root });
    const r = await c.search({ mode: 'broad', limit: 10 });
    expect(r.drafts[0]).toMatchObject({ name: 'alpha', description: 'Alpha skill', kind: 'skill' });
    const pkg = await c.fetchPackage({ externalId: r.drafts[0].externalId });
    expect(pkg.files[0].path).toBe('SKILL.md');
    expect(pkg.provenance.verified).toBe(false);
    expect(fs.readdirSync(path.join(root, 'skills', 'alpha'))).toEqual(before);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('never issues a request to a policy-blocked source', async () => {
    const c = createBlockedConnector({ id: 'gitlab', kind: 'code-host', title: 'GitLab', description: 'd', basis: 'robots.txt disallows /api/v*', checkedAt: '2026-11-12' });
    expect((await c.health()).ok).toBe(false);
    await expect(c.search({ mode: 'broad', limit: 1 })).rejects.toThrow(/robots\.txt/);
  });

  it('registers all default sources through the composition root', () => {
    sys = tempSystem();
    const reg = buildConnectorRegistry(sys, { token: null });
    expect(reg.list().map((c) => c.id)).toEqual(['github', 'mcp-registry', 'local-claude', 'official-skills', 'curated-lists', 'anthropic-marketplaces', 'ruflo-marketplace', 'docker-mcp-catalog', 'collective-brain', 'npm', 'skills-sh', 'gitlab', 'pypi', 'crates-io', 'mcpservers-org', 'glama', 'smithery', 'pulsemcp', 'agensi', 'cursor-directory']);
    // every policy-blocked source states why, and the open ones that make their own HTTP requests declare their basis
    expect(reg.get('gitlab').terms).toMatchObject({ allowed: false, basis: expect.stringMatching(/robots\.txt/) });
    // skills.sh is open through its sitemap only (D-045).
    expect(reg.get('skills-sh').terms).toMatchObject({ allowed: true, basis: expect.stringMatching(/robots\.txt allows/) });
    expect(reg.get('skills-sh').supportsFullSync).toBe(true);
    expect(reg.get('npm').terms).toMatchObject({ allowed: true });
    // PyPI is open again, through its RSS feeds only, and says so (plan NG §3).
    expect(reg.get('pypi').terms).toMatchObject({ allowed: true, basis: expect.stringMatching(/robots\.txt allows \/rss\//) });
  });
});

describe('PyPI RSS connector (M4)', () => {
  const item = (title: string, link: string, description: string, author = 'someone@example.com') =>
    `<item><title>${title}</title><link>${link}</link><guid>${link}</guid><description>${description}</description><author>${author}</author><pubDate>Tue, 17 Nov 2026 00:59:42 GMT</pubDate></item>`;
  const rss = (...items: string[]) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>PyPI</title>${items.join('')}</channel></rss>`;
  const NEW = rss(
    item('weather-mcp added to PyPI', 'https://pypi.org/project/weather-mcp/', 'An MCP server for weather data', 'private.person@example.com'),
    item('numpy-extras added to PyPI', 'https://pypi.org/project/numpy-extras/', 'Array helpers'),
    item('docs-bridge added to PyPI', 'https://pypi.org/project/docs-bridge/', 'Model Context Protocol bridge for docs &amp; wikis'),
  );
  const UPD = rss(item('weather-mcp 0.2.0', 'https://pypi.org/project/weather-mcp/0.2.0/', 'An MCP server for weather data'), item('mcpe-tools 1.0', 'https://pypi.org/project/mcpe-tools/1.0/', 'Minecraft PE world tools'));

  it('keeps MCP servers from the two feeds, never stores author e-mails, and requests nothing but /rss/', async () => {
    const { impl, calls } = fakeFetch([
      [/\/rss\/packages\.xml$/, () => ({ body: NEW, headers: { etag: '"n1"' } })],
      [/\/rss\/updates\.xml$/, () => ({ body: UPD, headers: { etag: '"u1"' } })],
    ]);
    const c = createPypiRssConnector({ fetchImpl: impl });
    const r = await c.search({ mode: 'broad', limit: 50 });
    expect(r.drafts.map((d) => [d.externalId, d.kind])).toEqual([['weather-mcp', 'mcp-server'], ['docs-bridge', 'mcp-server']]); // numpy-extras and mcpe-tools are not MCP servers
    expect(r.drafts[1].description).toBe('Model Context Protocol bridge for docs & wikis');
    expect(JSON.stringify(r.drafts)).not.toMatch(/@example\.com/);
    expect(calls.every((u) => /^https:\/\/pypi\.org\/rss\/(packages|updates)\.xml$/.test(u))).toBe(true);
    expect(r.cursor.etags).toEqual({ '/rss/packages.xml': '"n1"', '/rss/updates.xml': '"u1"' });
    const pkg = await c.fetchPackage({ externalId: 'weather-mcp', raw: r.drafts[0].raw });
    expect(pkg.skipped[0].reason).toMatch(/not downloaded/);
    expect(pkg.files[0].content).not.toMatch(/@example\.com/);
    expect(c.supportsFullSync).toBeFalsy();
  });

  it('incremental scans send the stored ETags and treat 304 as unchanged; need scans filter the feeds, never PyPI search', async () => {
    const seen: Record<string, string>[] = [];
    const { impl, calls } = fakeFetch([[/\/rss\//, (_u, h) => (seen.push(h), h['If-None-Match'] ? { status: 304, body: '' } : { body: NEW })]]);
    const c = createPypiRssConnector({ fetchImpl: impl });
    const r = await c.search({ mode: 'incremental', limit: 50, cursor: { etags: { '/rss/packages.xml': '"n1"', '/rss/updates.xml': '"u1"' } } });
    expect(r.drafts).toEqual([]);
    expect(r.notes!.join(' ')).toMatch(/unchanged since the last scan/);
    expect(seen.map((h) => h['If-None-Match'])).toEqual(['"n1"', '"u1"']);
    const need = await c.search({ mode: 'need', query: 'weather', limit: 50 });
    expect(need.drafts.map((d) => d.externalId)).toEqual(['weather-mcp']);
    expect(calls.some((u) => /search|\/pypi\/|\/simple\//.test(u))).toBe(false);
  });
});

describe('npm registry source', () => {
  const pkg = (name: string, extra: Record<string, unknown> = {}) => ({ package: { name, version: '1.2.0', description: `${name} MCP server`, license: 'MIT', links: { npm: `https://www.npmjs.com/package/${name}`, repository: `git+https://github.com/acme/${name.replace('@acme/', '')}.git` }, publisher: { username: 'acme' }, keywords: ['mcp', 'mcp-server'], date: '2026-11-01T00:00:00Z', ...extra }, downloads: { monthly: 1200 }, dependents: '3' });

  it('turns search results into metadata-only MCP-server candidates and pages through broad scans', async () => {
    const { impl, calls } = fakeFetch([[/\/-\/v1\/search/, () => ({ body: { total: 3, objects: [pkg('@acme/weather'), pkg('files-mcp', { license: undefined })] } })]]);
    const npm = createNpmConnector({ fetchImpl: impl });
    const r = await npm.search({ mode: 'broad', limit: 2 });
    expect(r.requests).toBe(1);
    expect(r.drafts[0]).toMatchObject({ externalId: '@acme/weather', kind: 'mcp-server', repo: 'acme/weather', publisher: 'acme', licenseSpdx: 'MIT', upstreamVersion: '1.2.0', signals: { monthlyDownloads: 1200, dependents: 3 } });
    expect(r.drafts[1].licenseSpdx).toBeUndefined();
    expect(r.drafts[1].licenseEvidence).toMatch(/does not state a licence/);
    expect(r.cursor).toEqual({ from: 2 });
    expect(calls[0]).toContain('text=keywords%3Amcp-server');
    // need-driven scans search the query and do not move the broad cursor
    const need = await npm.search({ mode: 'need', query: 'weather', limit: 5, cursor: { from: 2 } });
    expect(need.cursor).toEqual({ from: 2 });
    expect(calls[1]).toContain('text=weather+keywords%3Amcp');
  });

  it('fetches only the manifest and README, never the package code, and detects new versions', async () => {
    const doc = { 'dist-tags': { latest: '1.3.0' }, readme: '# Weather\nUse it.', versions: { '1.2.0': { name: '@acme/weather', version: '1.2.0', license: 'MIT', bin: { weather: 'dist/index.js' }, dependencies: { zod: '^3' } } } };
    // the registry accepts the scoped name with the slash encoded (verified live 2026-11-12)
    const { impl, calls } = fakeFetch([[/registry\.npmjs\.org\/@acme%2Fweather$/, () => ({ body: doc })]]);
    const npm = createNpmConnector({ fetchImpl: impl });
    const p = await npm.fetchPackage({ externalId: '@acme/weather', raw: { name: '@acme/weather', version: '1.2.0' } });
    expect(p.files.map((f) => f.path)).toEqual(['package.json', 'README.md']);
    expect(JSON.parse(p.files[0].content)).toMatchObject({ name: '@acme/weather', bin: { weather: 'dist/index.js' } });
    expect(p.skipped[0].reason).toMatch(/metadata only/);
    expect(calls.every((u) => !/\.tgz/.test(u))).toBe(true);
    expect(await npm.checkUpdate!({ externalId: '@acme/weather', upstreamVersion: '1.2.0' })).toMatchObject({ changed: true, version: '1.3.0' });
  });
});

describe('repository-list sources', () => {
  it('extracts repository links from a list and ignores the list itself and non-repository pages', () => {
    const md = [
      '- [Weather](https://github.com/acme/weather-mcp) - forecasts',
      '- [Files](https://github.com/acme/files.git) and https://github.com/acme/files/tree/main/src',
      '- see https://github.com/topics/mcp and https://github.com/sponsors/someone',
      '- back to https://github.com/punkpeye/awesome-mcp-servers',
      '- trailing https://github.com/Acme/Notes.',
    ].join('\n');
    expect(repositoryLinks(md, 'punkpeye/awesome-mcp-servers')).toEqual(['acme/weather-mcp', 'acme/files', 'acme/notes']);
  });

  it('walks the list with a cursor across scans and delegates each repository to the GitHub source', async () => {
    const seen: string[] = [];
    const github = {
      ...createSkillsShConnector(),
      id: 'github',
      async health() {
        return { ok: true, authenticated: true, detail: 'ok' };
      },
      async search(req: { query?: string; limit: number }) {
        const repo = String(req.query).replace('repo:', '');
        seen.push(repo);
        return { drafts: [{ externalId: `${repo}:.#skill`, kind: 'skill' as const, name: repo, description: 'd', repo }], requests: 3 };
      },
    } as any;
    const list = createRepoListConnector({ id: 'list', title: 'List', description: 'd', official: true, github, repos: async () => ({ repos: ['a/one', 'a/two', 'a/three', 'A/One'], requests: 1, notes: [] }) });
    const first = await list.search({ mode: 'broad', limit: 2 });
    expect(first.drafts.map((d) => d.repo)).toEqual(['a/one', 'a/two']);
    expect(first.requests).toBe(7); // the list read plus three per repository
    const second = await list.search({ mode: 'broad', limit: 2, cursor: first.cursor });
    expect(second.drafts.map((d) => d.repo)).toEqual(['a/three', 'a/one']); // continues, wraps, and never repeats a duplicate entry
    const need = await list.search({ mode: 'need', query: 'three', limit: 5, cursor: second.cursor });
    expect(need.drafts.map((d) => d.repo)).toEqual(['a/three']);
    expect(need.cursor).toEqual(second.cursor);
    expect(seen).toEqual(['a/one', 'a/two', 'a/three', 'a/one', 'a/three']);
  });
});

describe('skills.sh sitemap connector (M4, D-045)', () => {
  const B = 'https://www.skills.sh';
  const urlset = (...locs: string[]) => `<?xml version="1.0"?><urlset>${locs.map((l) => `<url><loc>${B}/${l}</loc></url>`).join('')}</urlset>`;
  const index = `<sitemapindex><sitemap><loc>${B}/sitemap-misc.xml</loc></sitemap><sitemap><loc>${B}/sitemap-owners.xml</loc></sitemap><sitemap><loc>${B}/sitemap-skills-2.xml</loc></sitemap><sitemap><loc>${B}/sitemap-skills-1.xml</loc></sitemap></sitemapindex>`;
  const routes = (one: string, two: string): Parameters<typeof fakeFetch>[0] => [
    [/\/sitemap\.xml$/, () => ({ body: index })],
    [/sitemap-skills-1\.xml$/, () => ({ body: one })],
    [/sitemap-skills-2\.xml$/, () => ({ body: two })],
  ];
  const ONE = urlset('acme/skills/pdf', 'acme/skills/docx', 'acme', 'docs/api', 'bad/seg ment/x');
  const TWO = urlset('zed/tools/lint-fix');
  let dir = '';
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('reads the listing from the skill sitemaps only, in order, as metadata-only skill candidates', async () => {
    const { impl, calls } = fakeFetch(routes(ONE, TWO));
    const c = createSkillsShConnector({ fetchImpl: impl });
    const r = await c.search({ mode: 'full', limit: Infinity });
    expect(r.drafts.map((d) => [d.externalId, d.kind, d.repo, d.publisher, d.signals?.listingRank])).toEqual([
      ['acme/skills/pdf', 'skill', 'acme/skills', 'acme', 1],
      ['acme/skills/docx', 'skill', 'acme/skills', 'acme', 2],
      ['zed/tools/lint-fix', 'skill', 'zed/tools', 'zed', 3],
    ]);
    expect(r.drafts.every((d) => d.description === '' && !d.ref)).toBe(true);
    // only the index and the two skill sitemaps; never the API, the search, an owner or a skill page
    expect(calls).toEqual([`${B}/sitemap.xml`, `${B}/sitemap-skills-1.xml`, `${B}/sitemap-skills-2.xml`]);
    expect(r.notes!.join(' ')).toMatch(/full sync reached the end/);
  });

  it('broad scans walk the listing with an offset and fetch only the sitemaps they need', async () => {
    const { impl, calls } = fakeFetch(routes(ONE, TWO));
    const c = createSkillsShConnector({ fetchImpl: impl });
    const a = await c.search({ mode: 'broad', limit: 2 });
    expect(a.drafts.map((d) => d.externalId)).toEqual(['acme/skills/pdf', 'acme/skills/docx']);
    expect(calls.filter((u) => /skills-2/.test(u))).toEqual([]);
    calls.length = 0;
    const b = await c.search({ mode: 'broad', limit: 2, cursor: a.cursor });
    expect(b.drafts.map((d) => d.externalId)).toEqual(['zed/tools/lint-fix']);
    expect(calls.filter((u) => /skills-1/.test(u))).toEqual([]); // known count, skipped
    expect(b.cursor.offset).toBe(0); // end reached, starts over
  });

  it('incremental scans return new listings and mark removed ones as withdrawn; need scans filter locally', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillssh-'));
    let one = ONE;
    const { impl, calls } = fakeFetch([[/\/sitemap\.xml$/, () => ({ body: index })], [/sitemap-skills-1\.xml$/, () => ({ body: one })], [/sitemap-skills-2\.xml$/, () => ({ body: TWO })]]);
    const c = createSkillsShConnector({ fetchImpl: impl, cacheDir: dir });
    const first = await c.search({ mode: 'incremental', limit: 15 });
    expect(first.drafts).toHaveLength(3);
    expect(first.notes!.join(' ')).toMatch(/no previous listing/);
    const same = await c.search({ mode: 'incremental', limit: 15, cursor: first.cursor });
    expect(same.drafts).toEqual([]);
    one = urlset('acme/skills/pdf', 'acme/skills/xlsx');
    const next = await c.search({ mode: 'incremental', limit: 15, cursor: same.cursor });
    expect(next.drafts.map((d) => [d.externalId, d.upstreamStatus])).toEqual([['acme/skills/xlsx', 'active'], ['acme/skills/docx', 'deleted']]);
    const need = await c.search({ mode: 'need', query: 'lint', limit: 5 });
    expect(need.drafts.map((d) => d.externalId)).toEqual(['zed/tools/lint-fix']);
    expect(calls.some((u) => /\/api\/|\/search/.test(u))).toBe(false);
  });

  it('fetches a listed skill from its GitHub repository at a pinned commit, through the GitHub connector', async () => {
    const github = {
      async search(req: { query?: string }) {
        expect(req.query).toBe('repo:acme/skills');
        return { drafts: [{ externalId: 'acme/skills:pdf#skill', kind: 'skill', name: 'pdf', description: '', repo: 'acme/skills', ref: COMMIT, path: 'pdf', raw: { isDir: true } }] };
      },
      async fetchPackage(c: any) {
        return { files: [], ref: c.ref, skipped: [], provenance: { url: `https://github.com/${c.repo}/tree/${c.ref}/${c.path}`, method: 'github-api', verified: true } };
      },
    } as any;
    const c = createSkillsShConnector({ fetchImpl: fakeFetch([]).impl, github });
    const pkg = await c.fetchPackage({ externalId: 'acme/skills/pdf', repo: 'acme/skills', raw: { skill: 'pdf', listing: `${B}/acme/skills/pdf` } });
    expect(pkg.ref).toBe(COMMIT);
    expect(pkg.provenance.method).toMatch(/skills\.sh listing .* resolved to github-api/);
    await expect(c.fetchPackage({ externalId: 'acme/skills/nope', repo: 'acme/skills', raw: { skill: 'nope' } })).rejects.toThrow(/not found in github\.com\/acme\/skills/);
    await expect(createSkillsShConnector({ fetchImpl: fakeFetch([]).impl }).fetchPackage({ externalId: 'x/y/z', repo: 'x/y', raw: { skill: 'z' } })).rejects.toThrow(/no GitHub connector/);
  });

  it('fails loudly when the index lists no skill sitemaps (parse-empty is a failure, not an empty source)', async () => {
    const { impl } = fakeFetch([[/\/sitemap\.xml$/, () => ({ body: '<sitemapindex></sitemapindex>' })]]);
    await expect(createSkillsShConnector({ fetchImpl: impl }).search({ mode: 'full', limit: Infinity })).rejects.toThrow(/lists no skill sitemaps/);
  });
});

describe('marketplace manifest connector (M4, D-047)', () => {
  const SHA_A = 'a'.repeat(40);
  const SHA_B = 'b'.repeat(40);
  const PIN = 'f'.repeat(40);
  const m1 = (extra: object[] = []) => ({
    name: 'one',
    renames: { 'old-local': 'local-one' },
    plugins: [
      { name: 'local-one', description: 'A local plugin', category: 'development', author: { name: 'Acme' }, source: './plugins/local-one' },
      { name: 'ext', description: 'External', source: { source: 'git-subdir', url: 'https://github.com/vendor/plugins.git', path: 'plugins/ext', ref: 'v1', sha: PIN } },
      { name: 'whole', description: 'Whole repo', source: { source: 'url', url: 'https://github.com/vendor/whole.git', sha: PIN } },
      { name: 'whole-alias', description: 'Same repo, second name', source: { source: 'url', url: 'https://github.com/vendor/whole.git', sha: PIN } },
      { name: 'xcode', description: 'Local tool', source: { source: 'command', command: 'xcrun agent plugin path', mode: 'link' } },
      { name: 'elsewhere', description: 'Not on GitHub', source: { source: 'url', url: 'https://gitlab.com/x/y.git', sha: PIN } },
      { name: 'docs-bundle', description: 'Document skills', source: './', skills: ['./skills/pdf'] },
      { name: 'examples-bundle', description: 'Example skills', source: './', skills: ['./skills/demo'] },
      ...extra,
    ],
  });
  const m2 = { name: 'two', plugins: [{ name: 'local-one', description: 'Same plugin listed again', source: { source: 'git-subdir', url: 'https://github.com/acme/one.git', path: 'plugins/local-one', sha: SHA_A } }] };
  function fakeGithub(state: { head1: string; manifest1: unknown }) {
    const calls: string[] = [];
    const client = {
      async get(p: string) {
        calls.push(p);
        if (p === '/repos/acme/one/commits/HEAD') return state.head1;
        if (p === '/repos/acme/two/commits/HEAD') return SHA_B;
        if (p.startsWith('/repos/acme/one/contents/.claude-plugin/marketplace.json')) return JSON.stringify(state.manifest1);
        if (p.startsWith('/repos/acme/two/contents/.claude-plugin/marketplace.json')) return JSON.stringify(m2);
        if (p.startsWith('/repos/acme/one/git/trees/')) return { truncated: false, tree: [{ path: 'plugins', type: 'tree', sha: 't0' }, { path: 'plugins/local-one', type: 'tree', sha: 'tree-local-one' }] };
        throw new Error(`unexpected ${p}`);
      },
    };
    const fetched: any[] = [];
    const github = { id: 'github', client, async health() { return { ok: true, authenticated: true, detail: 'ok' }; }, async fetchPackage(c: any) { fetched.push(c); return { files: [], ref: c.ref, skipped: [], provenance: { url: 'u', method: 'github-api', verified: true } }; } } as any;
    return { github, calls, fetched };
  }
  const connector = (github: any) => createMarketplaceConnector({ id: 'mk', title: 'M', description: 'd', official: true, marketplaces: ['acme/one', 'acme/two'], github });

  it('indexes every GitHub-hosted entry by location, merges a plugin listed twice, pins versions and never fetches command plugins', async () => {
    const { github, fetched } = fakeGithub({ head1: SHA_A, manifest1: m1() });
    const c = connector(github);
    const r = await c.search({ mode: 'full', limit: Infinity });
    const by = Object.fromEntries(r.drafts.map((d) => [d.externalId, d]));
    expect(Object.keys(by).sort()).toEqual(['acme/one#xcode#command', 'acme/one:.@docs-bundle#plugin', 'acme/one:.@examples-bundle#plugin', 'acme/one:plugins/local-one#plugin', 'vendor/plugins:plugins/ext#plugin', 'vendor/whole:.#plugin']);
    const local = by['acme/one:plugins/local-one#plugin'];
    expect(local).toMatchObject({ kind: 'plugin', repo: 'acme/one', path: 'plugins/local-one', ref: SHA_A, upstreamVersion: 'tree-local-one', publisher: 'acme' });
    expect(local.signals).toMatchObject({ marketplaces: 'acme/one,acme/two', sourceType: 'local', pinned: true, author: 'Acme', formerNames: 'old-local' });
    expect(by['vendor/plugins:plugins/ext#plugin']).toMatchObject({ repo: 'vendor/plugins', path: 'plugins/ext', ref: PIN, upstreamVersion: PIN, publisher: 'vendor' });
    expect(by['vendor/whole:.#plugin']).toMatchObject({ path: '', ref: PIN, signals: { marketplaces: 'acme/one', aliases: 'whole-alias' } });
    expect(by['acme/one:.@docs-bundle#plugin'].path).toBeUndefined(); // a skill selection, not the root unit
    expect(by['acme/one#xcode#command'].signals).toMatchObject({ sourceType: 'command', installCommand: 'xcrun agent plugin path' });
    expect(r.notes!.join(' ')).toMatch(/1 with a source outside GitHub/);
    await expect(c.fetchPackage({ externalId: 'acme/one#xcode#command', raw: by['acme/one#xcode#command'].raw })).rejects.toThrow(/local command/);
    await c.fetchPackage({ externalId: local.externalId, repo: local.repo, ref: local.ref, path: local.path, raw: local.raw });
    expect(fetched[0]).toMatchObject({ repo: 'acme/one', ref: SHA_A, path: 'plugins/local-one' });
  });

  it('incremental scans read only the head commit when unchanged, and mark entries that left every marketplace', async () => {
    const state = { head1: SHA_A, manifest1: m1() as any };
    const { github, calls } = fakeGithub(state);
    const c = connector(github);
    const first = await c.search({ mode: 'incremental', limit: 50 });
    calls.length = 0;
    const same = await c.search({ mode: 'incremental', limit: 50, cursor: first.cursor });
    expect(same.drafts).toEqual([]);
    expect(calls).toEqual(['/repos/acme/one/commits/HEAD', '/repos/acme/two/commits/HEAD']);
    state.head1 = 'c'.repeat(40);
    state.manifest1 = { plugins: m1().plugins.filter((p: any) => !p.name.startsWith('whole') && p.name !== 'local-one') };
    const next = await c.search({ mode: 'incremental', limit: 50, cursor: same.cursor });
    const gone = next.drafts.filter((d) => d.upstreamStatus === 'deleted').map((d) => d.externalId);
    // local-one is still listed by acme/two, so only "whole" left every marketplace
    expect(gone).toEqual(['vendor/whole:.#plugin']);
  });

  it('rejects a manifest without a plugins list (parse-empty is a failure)', async () => {
    const { github } = fakeGithub({ head1: SHA_A, manifest1: { name: 'x' } });
    await expect(connector(github).search({ mode: 'full', limit: Infinity })).rejects.toThrow(/has no plugins list/);
  });

  it('entryLocation reads the four source forms', () => {
    expect(entryLocation({ name: 'a', source: './p/a' }, 'm/r', SHA_A)).toEqual({ repo: 'm/r', path: 'p/a', ref: SHA_A, sourceType: 'local' });
    expect(entryLocation({ name: 'a', source: 'https://example.com/x' }, 'm/r', SHA_A)).toBeNull();
    expect(entryLocation({ name: 'a', source: { source: 'github', url: 'https://github.com/o/n', ref: 'main' } }, 'm/r', SHA_A)).toEqual({ repo: 'o/n', path: '', ref: 'main', sourceType: 'github' });
  });
});

describe('YAML reader for catalog files (M4)', () => {
  it('reads nested maps, lists of scalars and of maps, quoted and flow values, block scalars and comments', () => {
    const y = [
      '# catalog entry',
      'name: temporal',
      'type: server',
      'meta:',
      '  category: devops',
      '  tags:',
      '    - temporal',
      '    - "work flow"',
      'about:',
      '  title: Temporal',
      '  description: Use host.docker.internal:7233 for a local service # trailing comment',
      'source:',
      '  project: https://github.com/acme/temporal-mcp',
      '  commit: 1965fe11',
      'config:',
      '  secrets:',
      '    - name: temporal.api_key',
      '      env: TEMPORAL_API_KEY',
      '      example: <KEY>',
      '    - name: second',
      '      env: SECOND',
      '  env:',
      '  - name: HOST',
      '    value: "{{temporal.host}}"',
      '  notes: |',
      '    line one',
      '',
      '    line three',
      'flags: [a, "b c"]',
      'empty:',
      'enabled: true',
    ].join('\n');
    expect(parseYamlLite(y)).toEqual({
      name: 'temporal', type: 'server',
      meta: { category: 'devops', tags: ['temporal', 'work flow'] },
      about: { title: 'Temporal', description: 'Use host.docker.internal:7233 for a local service' },
      source: { project: 'https://github.com/acme/temporal-mcp', commit: '1965fe11' },
      config: { secrets: [{ name: 'temporal.api_key', env: 'TEMPORAL_API_KEY', example: '<KEY>' }, { name: 'second', env: 'SECOND' }], env: [{ name: 'HOST', value: '{{temporal.host}}' }], notes: 'line one\n\nline three' },
      flags: ['a', 'b c'], empty: null, enabled: true,
    });
  });

  it('never throws on odd input', () => {
    for (const odd of ['', '---', ':::', '- a\n- b', '  indented: x\nback: y', 'a: "unterminated', '- - nested']) expect(() => parseYamlLite(odd)).not.toThrow();
    expect(parseYamlLite('- a\n- b')).toEqual(['a', 'b']);
  });
});

describe('Docker MCP catalog connector (M4, D-048)', () => {
  const HEAD = 'd'.repeat(40);
  const yaml = (name: string, extra = '') => `name: ${name}\nimage: mcp/${name}\ntype: server\nmeta:\n  category: devops\n  tags:\n    - ${name}\nabout:\n  title: ${name.toUpperCase()}\n  description: The ${name} server\nsource:\n  project: https://github.com/acme/${name}\n  commit: ${'c'.repeat(40)}\n${extra}`;
  const REMOTE = 'name: notion-remote\ntype: remote\nabout:\n  title: Notion\n  description: Notes\nremote:\n  transport_type: streamable-http\n  url: https://mcp.example.com/mcp\noauth:\n  - provider: notion\n    secret: notion.token\n    env: NOTION_TOKEN\n';
  function fake(state: { head: string; files: Record<string, string> }) {
    const calls: string[] = [];
    const client = {
      async get(p: string) {
        calls.push(p);
        if (p === '/repos/docker/mcp-registry/commits/HEAD') return state.head;
        if (p.startsWith('/repos/docker/mcp-registry/git/trees/')) return { truncated: false, tree: [{ path: 'servers', type: 'tree', sha: 't' }, { path: 'README.md', type: 'blob', sha: 'r' }, ...Object.keys(state.files).map((n) => ({ path: `servers/${n}/server.yaml`, type: 'blob', sha: `sha-${n}-${state.files[n].length}` })), { path: 'servers/x/tools.json', type: 'blob', sha: 'tj' }] };
        const m = /\/git\/blobs\/sha-(.+)-\d+$/.exec(p);
        if (m) return state.files[m[1]];
        throw new Error(`unexpected ${p}`);
      },
    };
    return { github: { id: 'github', client, async health() { return { ok: true, authenticated: true, detail: 'ok' }; } } as any, calls };
  }

  it('reads every server.yaml at the head commit as metadata-only MCP servers; images and endpoints are never touched', async () => {
    const { github, calls } = fake({ head: HEAD, files: { 'aws-terraform': yaml('aws-terraform', 'config:\n  secrets:\n    - name: k\n      env: K\n'), 'notion-remote': REMOTE, broken: 'just text' } });
    const c = createDockerCatalogConnector({ github });
    const r = await c.search({ mode: 'full', limit: Infinity });
    expect(r.drafts.map((d) => d.externalId).sort()).toEqual(['docker:aws-terraform', 'docker:notion-remote']);
    const aws = r.drafts.find((d) => d.externalId === 'docker:aws-terraform')!;
    expect(aws).toMatchObject({ kind: 'mcp-server', name: 'AWS-TERRAFORM', repo: 'acme/aws-terraform', ref: 'c'.repeat(40), publisher: 'acme', upstreamVersion: 'c'.repeat(40) });
    expect(aws.signals).toMatchObject({ dockerType: 'image', image: 'mcp/aws-terraform', needsSecret: true, secrets: 1 });
    const notion = r.drafts.find((d) => d.externalId === 'docker:notion-remote')!;
    expect(notion.repo).toBeUndefined();
    expect(notion.signals).toMatchObject({ dockerType: 'remote', remoteUrl: 'https://mcp.example.com/mcp', needsSecret: true, oauth: true });
    expect(r.notes!.join(' ')).toMatch(/1 unreadable/);
    expect(calls.every((u) => u.startsWith('/repos/docker/mcp-registry/'))).toBe(true);
    const pkg = await c.fetchPackage({ externalId: aws.externalId, ref: aws.ref, raw: aws.raw });
    expect(pkg.skipped[0].reason).toMatch(/not pulled/);
  });

  it('incremental scans read only changed files, resume after an item limit, and mark removed entries', async () => {
    const state = { head: HEAD, files: { a: yaml('a'), b: yaml('b'), c: yaml('c') } as Record<string, string> };
    const { github, calls } = fake(state);
    const c = createDockerCatalogConnector({ github });
    const first = await c.search({ mode: 'incremental', limit: 2 });
    expect(first.drafts).toHaveLength(2);
    expect(first.stoppedEarly).toMatch(/left for the next scan/);
    expect(first.cursor.head).toBeUndefined(); // not complete: the next scan does not skip
    const second = await c.search({ mode: 'incremental', limit: 2, cursor: first.cursor });
    expect(second.drafts.map((d) => d.externalId)).toEqual(['docker:c']);
    expect(second.cursor.head).toBe(HEAD);
    calls.length = 0;
    const same = await c.search({ mode: 'incremental', limit: 2, cursor: second.cursor });
    expect(same.drafts).toEqual([]);
    expect(calls).toEqual(['/repos/docker/mcp-registry/commits/HEAD']);
    state.head = 'e'.repeat(40);
    delete state.files.b;
    state.files.a = yaml('a', 'run:\n  allowHosts:\n    - api.example.com:443\n');
    const next = await c.search({ mode: 'incremental', limit: 10, cursor: same.cursor });
    expect(next.drafts.map((d) => [d.externalId, d.upstreamStatus ?? 'active'])).toEqual([['docker:a', 'active'], ['docker:b', 'deleted']]);
  });
});

describe('Collective Brain connector (M4, D-049)', () => {
  const entries = [
    { slug: 'algorithmic-art', title: 'Algorithmic Art', category: 'visual', source: 'Anthropic Official', sourceLink: 'https://github.com/anthropics/skills/tree/main/skills/algorithmic-art', author: 'Anthropic', version: '1.0', lastUpdated: '2026-04-12', description: 'Generative art', skillMd: '---\nname: algorithmic-art\n---\nbody' },
    { slug: 'seo-audit', title: 'SEO Audit', source: 'Collective Brain', sourceLink: 'https://collectivebrain.de', description: 'Audit a site', installCommand: 'curl -fsSL https://collectivebrain.de/x.sh | bash', skillMd: '---\nname: seo-audit\n---\nSteps' },
    { slug: 'whole-repo', source: 'Community', sourceLink: 'https://github.com/acme/tools', description: 'A tool' },
    { slug: 'bad slug', description: 'ignored' },
  ];
  function fake(state: { body: unknown; lastModified: string }) {
    const seen: Record<string, string>[] = [];
    const { impl, calls } = fakeFetch([[/skills\.json$/, (_u, h) => (seen.push(h), h['If-Modified-Since'] === state.lastModified ? { status: 304, body: '' } : { body: state.body, headers: { etag: '"e1"', 'last-modified': state.lastModified } })]]);
    return { impl, calls, seen };
  }

  it('reads skills.json into attributed skill candidates; install commands are signals, never run', async () => {
    const { impl, calls } = fake({ body: entries, lastModified: 'Tue, 17 Nov 2026 05:03:43 GMT' });
    const c = createCollectiveBrainConnector({ fetchImpl: impl });
    const r = await c.search({ mode: 'full', limit: Infinity });
    expect(r.drafts.map((d) => d.externalId)).toEqual(['collectivebrain:algorithmic-art', 'collectivebrain:seo-audit', 'collectivebrain:whole-repo']);
    const art = r.drafts[0];
    expect(art).toMatchObject({ kind: 'skill', repo: 'anthropics/skills', path: 'skills/algorithmic-art', publisher: 'anthropics', upstreamVersion: '1.0@2026-04-12' });
    expect(art.signals).toMatchObject({ attribution: expect.stringMatching(/CC BY-SA 4\.0/), listedAs: 'Anthropic Official' });
    expect(r.drafts[1].signals).toMatchObject({ installPipesToShell: true });
    expect(r.drafts[1].publisher).toBe('collectivebrain');
    expect(r.drafts[2]).toMatchObject({ repo: 'acme/tools', path: undefined });
    expect(calls).toEqual(['https://collectivebrain.de/skills.json']);
  });

  it('incremental scans send If-Modified-Since alone and treat 304 as unchanged; removed entries are deleted', async () => {
    const state = { body: entries as unknown, lastModified: 'Tue, 17 Nov 2026 05:03:43 GMT' };
    const { impl, seen } = fake(state);
    const c = createCollectiveBrainConnector({ fetchImpl: impl });
    const first = await c.search({ mode: 'incremental', limit: 50 });
    const same = await c.search({ mode: 'incremental', limit: 50, cursor: first.cursor });
    expect(same.drafts).toEqual([]);
    expect(seen[1]).toMatchObject({ 'If-Modified-Since': state.lastModified });
    expect(seen[1]['If-None-Match']).toBeUndefined(); // it would take precedence and never match on this server
    state.lastModified = 'Wed, 18 Nov 2026 05:00:00 GMT';
    state.body = entries.filter((e) => e.slug !== 'whole-repo');
    const next = await c.search({ mode: 'incremental', limit: 50, cursor: same.cursor });
    expect(next.drafts.filter((d) => d.upstreamStatus === 'deleted').map((d) => d.externalId)).toEqual(['collectivebrain:whole-repo']);
  });

  it('fetches the original from GitHub when it resolves, else the labelled catalog copy', async () => {
    const github = {
      async search() {
        return { drafts: [{ externalId: 'anthropics/skills:skills/algorithmic-art#skill', kind: 'skill', name: 'algorithmic-art', description: '', repo: 'anthropics/skills', ref: COMMIT, path: 'skills/algorithmic-art', raw: { isDir: true } }] };
      },
      async fetchPackage(c: any) {
        return { files: [], ref: c.ref, skipped: [], provenance: { url: 'u', method: 'github-api', verified: true } };
      },
    } as any;
    const { impl } = fake({ body: entries, lastModified: 'x' });
    const c = createCollectiveBrainConnector({ fetchImpl: impl, github });
    const r = await c.search({ mode: 'full', limit: Infinity });
    const art = r.drafts[0];
    const pkg = await c.fetchPackage({ externalId: art.externalId, repo: art.repo, path: art.path, raw: art.raw });
    expect(pkg.ref).toBe(COMMIT);
    expect(pkg.provenance.method).toMatch(/resolved to github-api/);
    const own = r.drafts[1];
    const copy = await createCollectiveBrainConnector({ fetchImpl: impl }).fetchPackage({ externalId: own.externalId, raw: own.raw });
    expect(copy.files[0]).toMatchObject({ path: 'SKILL.md' });
    expect(copy.license).toMatchObject({ spdx: 'CC-BY-SA-4.0' });
    expect(copy.provenance.verified).toBe(false);
  });

  it('fails when skills.json holds no entries', async () => {
    const { impl } = fake({ body: [], lastModified: 'x' });
    await expect(createCollectiveBrainConnector({ fetchImpl: impl }).search({ mode: 'full', limit: Infinity })).rejects.toThrow(/holds no entries/);
  });
});

describe('MCP Registry incremental window (M4 acceptance)', () => {
  const page = (i: number, n: number, next?: string) => ({ servers: Array.from({ length: n }, (_, k) => ({ server: { name: `io.github.acme/s${i}-${k}`, description: 'd', version: '1' }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', updatedAt: '2026-11-17T00:00:00Z' } } })), metadata: next ? { nextCursor: next } : {} });
  it('an incremental scan reads every update in its window, so it completes and the next window starts where it began', async () => {
    const seen: string[] = [];
    const { impl } = fakeFetch([[/\/v0\.1\/servers/, (u) => {
      const q = new URL(u).searchParams;
      seen.push(q.get('updated_since') ?? '');
      const c = q.get('cursor');
      return { body: c === 'p2' ? page(2, 30) : c === 'p1' ? page(1, 100, 'p2') : page(0, 100, 'p1') };
    }]]);
    const c = createMcpRegistryConnector({ fetchImpl: impl });
    const r = await c.search({ mode: 'incremental', limit: 15, cursor: { lastIncremental: '2026-11-16T00:00:00.000Z' } });
    expect(r.drafts).toHaveLength(230); // not cut at the per-query limit of 15
    expect(r.stoppedEarly).toBeUndefined();
    expect(r.cursor.lastIncremental > '2026-11-16T00:00:00.000Z').toBe(true);
    expect(seen.every((s) => s === '2026-11-16T00:00:00.000Z')).toBe(true);
  });

  it('a completed full sync sets the incremental window to the time the walk started', async () => {
    const { impl } = fakeFetch([[/\/v0\.1\/servers/, (u) => ({ body: new URL(u).searchParams.get('cursor') ? page(1, 5) : page(0, 5, 'p1') })]]);
    const c = createMcpRegistryConnector({ fetchImpl: impl });
    const stored: unknown[] = [];
    const r = await c.search({ mode: 'full', limit: Infinity, onPage: (pg) => stored.push(pg) });
    expect(stored).toHaveLength(2);
    expect(typeof r.cursor.lastIncremental).toBe('string');
    expect(r.cursor.fullResume).toBeUndefined();
  });
});
