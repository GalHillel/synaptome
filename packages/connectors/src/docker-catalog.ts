import type { CandidateDraft, DiscoveryConnector, SearchRequest, SearchResult } from '@synaptome/core';
import { type GitHubClient, GitHubRateLimit, githubRepoOf } from './github-api';
import { parse } from 'yaml';

const REPO = 'docker/mcp-registry';
const FILE = /^servers\/([^/]+)\/server\.yaml$/;
const READER = 2;

function readEntry(yaml: string): any {
  try {
    return parse(yaml, { schema: 'failsafe', logLevel: 'silent' });
  } catch {
    return null;
  }
}

export function catalogDraft(name: string, yaml: string, blobSha: string): CandidateDraft | null {
  const y = readEntry(yaml);
  if (!y || typeof y !== 'object' || typeof y.name !== 'string') return null;
  const source = y.source ?? {};
  const repo = githubRepoOf(source.project);
  const secrets = Array.isArray(y.config?.secrets) ? y.config.secrets.length : 0;
  const oauth = Array.isArray(y.oauth) ? y.oauth.length : 0;
  const remote = y.type === 'remote' || !!y.remote;
  return {
    externalId: `docker:${name}`,
    kind: 'mcp-server',
    name: String(y.about?.title ?? y.name),
    description: String(y.about?.description ?? ''),
    url: repo ? `https://github.com/${repo}` : `https://github.com/${REPO}/tree/main/servers/${name}`,
    ref: typeof source.commit === 'string' ? source.commit : undefined,
    path: typeof source.directory === 'string' ? source.directory.replace(/^\.?\/+|\/+$/g, '') : undefined,
    publisher: repo?.split('/')[0],
    upstreamVersion: typeof source.commit === 'string' ? source.commit : blobSha,
    topics: [...new Set(['mcp', 'docker', ...(y.meta?.category ? [String(y.meta.category)] : []), ...(Array.isArray(y.meta?.tags) ? y.meta.tags.map(String) : [])])],
    licenseEvidence: 'not stated in the catalog entry; read from the project repository at evaluation',
    signals: {
      catalogName: name,
      ...(repo ? { statedRepo: repo } : {}),
      dockerType: remote ? 'remote' : 'image',
      ...(y.image ? { image: String(y.image) } : {}),
      ...(remote && y.remote?.url ? { remoteUrl: String(y.remote.url), transport: String(y.remote.transport_type ?? '') } : {}),
      needsSecret: secrets > 0 || oauth > 0,
      secrets,
      oauth: oauth > 0,
      ...(Array.isArray(y.run?.allowHosts) ? { allowHosts: y.run.allowHosts.length } : {}),
    },
    raw: { catalogName: name, blob: blobSha, entry: y },
  };
}

export function createDockerCatalogConnector(o: { github: DiscoveryConnector & { client: GitHubClient }; maxRequests?: number }): DiscoveryConnector {
  const gh = o.github.client;
  const maxRequests = o.maxRequests ?? 600;
  return {
    id: 'docker-mcp-catalog',
    kind: 'registry',
    title: 'Docker MCP catalog',
    description: 'github.com/docker/mcp-registry (MIT): curated MCP servers with their Docker image or remote endpoint and pinned project commit. Metadata only; images and endpoints are never pulled or called.',
    official: false,
    supportsFullSync: true,
    health: () => o.github.health(),

    async search(req: SearchRequest): Promise<SearchResult> {
      const stored: { head?: string; reader?: number; blobs: Record<string, string>; full?: Record<string, string> } = { blobs: {}, ...(req.cursor ?? {}) };
      const sameReader = stored.reader === READER;
      const prev = { ...stored, head: sameReader ? stored.head : undefined, full: sameReader ? stored.full : undefined };
      const cursor: typeof stored = { ...prev, reader: READER, blobs: sameReader ? { ...prev.blobs } : Object.fromEntries(Object.keys(prev.blobs).map((name) => [name, ''])) };
      const full = req.mode === 'full';
      const done = full ? { ...prev.full } : cursor.blobs;
      const notes: string[] = [];
      let requests = 0;
      const head = String(await gh.get<string>(`/repos/${REPO}/commits/HEAD`, { accept: 'application/vnd.github.sha' })).trim();
      requests++;
      if (req.mode === 'incremental' && prev.head === head) return { drafts: [], cursor: prev, notes: [`unchanged since the last scan (${head.slice(0, 7)})`], requests };
      const tree = await gh.get<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>(`/repos/${REPO}/git/trees/${head}?recursive=1`);
      requests++;
      if (tree.truncated) throw new Error('GitHub truncated the catalog tree; the catalog cannot be read completely');
      const files = tree.tree.filter((t) => t.type === 'blob' && FILE.test(t.path)).map((t) => ({ name: FILE.exec(t.path)![1], sha: t.sha }));
      if (!files.length) throw new Error('the catalog tree has no servers/*/server.yaml (parse yielded nothing from a non-empty response)');
      const words = (req.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const todo = files.filter((f) => words.length ? words.some((w) => f.name.toLowerCase().includes(w)) : done[f.name] !== f.sha);
      const wanted = full ? req.budget ?? Number.POSITIVE_INFINITY : req.limit;
      const drafts: CandidateDraft[] = [];
      const unreadable: string[] = [];
      let stoppedEarly: string | undefined;
      for (const f of todo) {
        if (drafts.length >= wanted) {
          const left = todo.length - drafts.length - unreadable.length;
          stoppedEarly = `${left} changed entr${left === 1 ? 'y' : 'ies'} left for the next scan (item limit)`;
          break;
        }
        if (requests >= maxRequests) {
          stoppedEarly = `request budget of ${maxRequests} reached; the rest is read on the next scan`;
          break;
        }
        let yaml: string;
        try {
          yaml = String(await gh.get<string>(`/repos/${REPO}/git/blobs/${f.sha}`, { accept: 'application/vnd.github.raw+json' }));
        } catch (e) {
          if (!(e instanceof GitHubRateLimit)) throw e;
          stoppedEarly = `${e.message}; the rest is read on the next scan`;
          break;
        }
        requests++;
        const d = catalogDraft(f.name, yaml, f.sha);
        if (!d) unreadable.push(f.name);
        else drafts.push(d);
        if (!words.length) cursor.blobs[f.name] = done[f.name] = f.sha;
      }
      if (!words.length) {
        const present = new Set(files.map((f) => f.name));
        for (const name of Object.keys(prev.blobs)) {
          if (present.has(name)) continue;
          delete cursor.blobs[name];
          drafts.push({ externalId: `docker:${name}`, kind: 'mcp-server', name, description: '', upstreamStatus: 'deleted' });
        }
        if (!stoppedEarly) cursor.head = head;
        if (full && stoppedEarly) cursor.full = done;
        else if (full) delete cursor.full;
      }
      notes.push(`${requests} GitHub request(s); ${files.length} catalog entries at ${head.slice(0, 7)}, ${todo.length} new or changed, ${drafts.filter((d) => d.upstreamStatus !== 'deleted').length} read${unreadable.length ? `, ${unreadable.length} unreadable (${unreadable.slice(0, 10).join(', ')})` : ''}`);
      return { drafts, cursor: words.length ? req.cursor : cursor, notes, requests, stoppedEarly };
    },

    async fetchPackage(c) {
      const entry = c.raw?.entry;
      if (!entry) throw new Error('Docker catalog candidate has no stored entry');
      const content = JSON.stringify(entry, null, 2);
      return {
        files: [{ path: 'server.json', content, size: Buffer.byteLength(content) }],
        skipped: [{ path: '(image or remote endpoint)', reason: 'the catalog lists metadata only; the Docker image was not pulled and no remote endpoint was called' }],
        provenance: { url: `https://github.com/${REPO}/blob/main/servers/${c.raw?.catalogName ?? ''}/server.yaml`, method: 'docker-mcp-catalog: server.yaml through the GitHub API', verified: !!c.ref },
      };
    },
  };
}
