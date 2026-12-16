import type { CandidateDraft, DiscoveryConnector, SearchRequest, SearchResult } from '@synaptome/core';
import type { GitHubClient } from './github-api';
import { parseYamlLite } from './yaml-lite';

const REPO = 'docker/mcp-registry';
const FILE = /^servers\/([^/]+)\/server\.yaml$/;
const GH = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

/** A catalog entry read from `servers/<name>/server.yaml` (only the fields Synaptome uses). */
export function catalogDraft(name: string, yaml: string, blobSha: string): CandidateDraft | null {
  const y = parseYamlLite(yaml) as any;
  if (!y || typeof y !== 'object' || typeof y.name !== 'string') return null;
  const source = y.source ?? {};
  const gh = GH.exec(String(source.project ?? ''));
  const secrets = Array.isArray(y.config?.secrets) ? y.config.secrets.length : 0;
  const oauth = Array.isArray(y.oauth) ? y.oauth.length : 0;
  const remote = y.type === 'remote' || !!y.remote;
  return {
    externalId: `docker:${name}`,
    kind: 'mcp-server',
    name: String(y.about?.title ?? y.name),
    description: String(y.about?.description ?? ''),
    url: gh ? `https://github.com/${gh[1]}` : `https://github.com/${REPO}/tree/main/servers/${name}`,
    repo: gh?.[1],
    ref: typeof source.commit === 'string' ? source.commit : undefined,
    path: typeof source.directory === 'string' ? source.directory.replace(/^\.?\/+|\/+$/g, '') : undefined,
    publisher: gh ? gh[1].split('/')[0] : undefined,
    upstreamVersion: typeof source.commit === 'string' ? source.commit : blobSha,
    topics: [...new Set(['mcp', 'docker', ...(y.meta?.category ? [String(y.meta.category)] : []), ...(Array.isArray(y.meta?.tags) ? y.meta.tags.map(String) : [])])],
    licenseEvidence: 'not stated in the catalog entry; read from the project repository at evaluation',
    signals: {
      catalogName: name,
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

/**
 * Docker's MCP catalog (github.com/docker/mcp-registry, MIT): one `server.yaml` per server, read through the GitHub
 * API at the repository's head commit (plan NG §4, strategy "GitHub tree of files"). The tree is one request; only
 * entries whose file changed since the last scan are read again (blob hashes in the cursor). Each entry becomes a
 * metadata-only MCP server candidate pointing at its project repository and pinned commit; Docker images and remote
 * endpoints are recorded, never pulled or called. Entries removed from the catalog are returned as deleted.
 */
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
      const prev: { head?: string; blobs: Record<string, string> } = { blobs: {}, ...(req.cursor ?? {}) };
      const cursor = { head: prev.head, blobs: { ...prev.blobs } };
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
      const todo = files.filter((f) => words.length ? words.some((w) => f.name.toLowerCase().includes(w)) : prev.blobs[f.name] !== f.sha || req.mode === 'full');
      const wanted = req.mode === 'full' ? Number.POSITIVE_INFINITY : req.limit;
      const drafts: CandidateDraft[] = [];
      let unreadable = 0;
      let stoppedEarly: string | undefined;
      for (const f of todo) {
        if (drafts.length >= wanted) {
          stoppedEarly = `${todo.length - drafts.length - unreadable} changed entr${todo.length - drafts.length - unreadable === 1 ? 'y' : 'ies'} left for the next scan (item limit)`;
          break;
        }
        if (requests >= maxRequests) {
          stoppedEarly = `request budget of ${maxRequests} reached; the rest is read on the next scan`;
          break;
        }
        const yaml = String(await gh.get<string>(`/repos/${REPO}/git/blobs/${f.sha}`, { accept: 'application/vnd.github.raw+json' }));
        requests++;
        const d = catalogDraft(f.name, yaml, f.sha);
        if (!d) unreadable++;
        else drafts.push(d);
        if (!words.length) cursor.blobs[f.name] = f.sha; // read (even if unreadable: re-read only when it changes)
      }
      if (!words.length) {
        const present = new Set(files.map((f) => f.name));
        for (const name of Object.keys(prev.blobs)) {
          if (present.has(name)) continue;
          delete cursor.blobs[name];
          drafts.push({ externalId: `docker:${name}`, kind: 'mcp-server', name, description: '', upstreamStatus: 'deleted' });
        }
        // The head is recorded only when every changed entry was read, so an interrupted scan resumes.
        if (!stoppedEarly) cursor.head = head;
      }
      notes.push(`${requests} GitHub request(s); ${files.length} catalog entries at ${head.slice(0, 7)}, ${todo.length} new or changed, ${drafts.filter((d) => d.upstreamStatus !== 'deleted').length} read${unreadable ? `, ${unreadable} unreadable` : ''}`);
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
