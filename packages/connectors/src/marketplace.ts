import crypto from 'node:crypto';
import type { CandidateDraft, DiscoveryConnector, SearchRequest, SearchResult } from '@synaptome/core';
import { textOf, textsOf } from './fields';
import { type GitHubClient, GitHubRateLimit, githubRepoOf } from './github-api';

export interface MarketplaceEntry {
  name: string;
  description?: string;
  displayName?: string;
  author?: { name?: string };
  category?: string;
  tags?: string[];
  keywords?: string[];
  homepage?: string;
  version?: string;
  skills?: string[];
  lspServers?: unknown;
  source: string | { source: string; repo?: string; url?: string; path?: string; ref?: string; sha?: string; command?: string };
}

const SHORTHAND = /^[\w.-]+\/[\w.-]+$/;
const clean = (p: string) => p.replace(/^\.\//, '').replace(/\/+$/, '').replace(/^\.$/, '');

export function entryLocation(entry: MarketplaceEntry, marketplace: string, head: string): { repo?: string; path?: string; ref?: string; sourceType: string; command?: string } | null {
  const s: unknown = entry.source;
  if (typeof s === 'string') {
    if (!s.startsWith('./') && s !== '.') return null;
    const p = clean(s);
    return { repo: marketplace, path: p === '' && textsOf(entry.skills).length ? undefined : p, ref: head, sourceType: 'local' };
  }
  if (!s || typeof s !== 'object') return null;
  const at = s as Exclude<MarketplaceEntry['source'], string>;
  if (at.source === 'command') return { sourceType: 'command', command: textOf(at.command) };
  const where = at.repo ?? at.url;
  const repo = githubRepoOf(where) ?? (at.source !== 'url' && typeof where === 'string' && SHORTHAND.test(where) ? where : undefined);
  if (!repo) return null;
  if (at.source === 'git-subdir') return { repo, path: clean(textOf(at.path) ?? ''), ref: at.sha ?? at.ref, sourceType: 'git-subdir' };
  if (at.source === 'url' || at.source === 'github') return { repo, path: '', ref: at.sha ?? at.ref, sourceType: at.source };
  return null;
}

export function createMarketplaceConnector(o: {
  id: string;
  title: string;
  description: string;
  official: boolean;
  marketplaces: string[];
  github: DiscoveryConnector & { client: GitHubClient };
  manifestPath?: string;
}): DiscoveryConnector {
  const gh = o.github.client;
  const manifestPath = o.manifestPath ?? '.claude-plugin/marketplace.json';
  type Market = { head: string; ids: [string, string][] };

  return {
    id: o.id,
    kind: 'marketplace',
    title: o.title,
    description: o.description,
    official: o.official,
    supportsFullSync: true,
    health: () => o.github.health(),

    async search(req: SearchRequest): Promise<SearchResult> {
      const previousMarkets: Record<string, Market> = { ...(req.cursor?.markets ?? {}) };
      const cursor: { markets: Record<string, Market> } = { markets: { ...previousMarkets } };
      const notes: string[] = [];
      let requests = 0;
      const drafts = new Map<string, CandidateDraft>();
      const current = new Set<string>();
      const words = (req.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      let stoppedEarly: string | undefined;
      const readMarket = async (market: string) => {
        const head = String(await gh.get<string>(`/repos/${market}/commits/HEAD`, { accept: 'application/vnd.github.sha' })).trim();
        requests++;
        const prev = cursor.markets[market];
        if (req.mode === 'incremental' && prev?.head === head) {
          for (const [id] of prev.ids) current.add(id);
          notes.push(`${market}: unchanged since the last scan (${head.slice(0, 7)})`);
          return;
        }
        let manifest: { owner?: { name?: string }; plugins?: MarketplaceEntry[]; renames?: Record<string, string> };
        try {
          manifest = JSON.parse(String(await gh.get<string>(`/repos/${market}/contents/${manifestPath}?ref=${head}`, { accept: 'application/vnd.github.raw+json' })));
        } catch (e) {
          if (e instanceof GitHubRateLimit) throw e;
          throw new Error(`${market}: ${manifestPath} could not be read as JSON (${(e as Error).message})`);
        }
        requests++;
        if (!Array.isArray(manifest.plugins)) throw new Error(`${market}: ${manifestPath} has no plugins list (parse yielded nothing from a non-empty response)`);
        let trees = new Map<string, string>();
        if (manifest.plugins.some((p) => typeof p.source === 'string')) {
          const t = await gh.get<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>(`/repos/${market}/git/trees/${head}?recursive=1`);
          requests++;
          trees = new Map(t.tree.filter((x) => x.type === 'tree').map((x) => [x.path, x.sha]));
          if (t.truncated) notes.push(`${market}: tree listing truncated by GitHub; some local plugin versions use the marketplace commit`);
        }
        const formerNames = new Map<string, string[]>();
        for (const [from, to] of Object.entries(manifest.renames ?? {})) formerNames.set(to, [...(formerNames.get(to) ?? []), from]);
        const ids: [string, string][] = [];
        let skipped = 0;
        for (const e of manifest.plugins) {
          if (!textOf(e?.name)) continue;
          const loc = entryLocation(e, market, head);
          if (!loc) {
            skipped++;
            continue;
          }
          const where = loc.path === undefined ? `.@${e.name}` : loc.path || '.';
          const externalId = loc.repo ? `${loc.repo}:${where}#plugin` : `${market}#${e.name}#command`;
          ids.push([externalId, e.name]);
          current.add(externalId);
          if (words.length && !words.every((w) => `${e.name} ${e.description ?? ''} ${e.category ?? ''}`.toLowerCase().includes(w))) continue;
          const existing = drafts.get(externalId);
          if (existing) {
            const add = (key: string, v: string) => {
              const list = String(existing.signals![key] ?? '').split(',').filter(Boolean);
              if (!list.includes(v)) existing.signals![key] = [...list, v].join(',');
            };
            add('marketplaces', market);
            if (e.name !== existing.name) add('aliases', e.name);
            continue;
          }
          const version = loc.sourceType === 'local' ? (loc.path != null ? trees.get(loc.path) : undefined) ?? head : loc.ref ?? crypto.createHash('sha256').update(JSON.stringify(e)).digest('hex').slice(0, 16);
          drafts.set(externalId, {
            externalId,
            kind: 'plugin',
            name: e.name,
            description: e.description ?? '',
            url: e.homepage ?? (loc.repo ? `https://github.com/${loc.repo}${loc.path ? `/tree/${loc.ref ?? 'HEAD'}/${loc.path}` : ''}` : undefined),
            repo: loc.repo,
            ref: loc.ref,
            path: loc.path,
            publisher: loc.repo ? loc.repo.split('/')[0] : market.split('/')[0],
            upstreamVersion: version,
            topics: [...new Set(['plugin', ...textsOf([e.category]), ...textsOf(e.tags), ...textsOf(e.keywords)])],
            licenseEvidence: 'not stated in the marketplace manifest; read from the repository at evaluation',
            signals: {
              marketplaces: market,
              sourceType: loc.sourceType,
              pinned: !!loc.ref && /^[0-9a-f]{40}$/.test(loc.ref),
              ...(e.author?.name ? { author: e.author.name } : {}),
              ...(e.version ? { declaredVersion: e.version } : {}),
              ...(e.lspServers ? { lspServers: true } : {}),
              ...(textsOf(e.skills).length ? { skills: textsOf(e.skills).length } : {}),
              ...(formerNames.has(e.name) ? { formerNames: formerNames.get(e.name)!.join(',') } : {}),
              ...(loc.command ? { installCommand: loc.command } : {}),
            },
            raw: { marketplace: market, entry: e, isDir: true },
          });
        }
        cursor.markets[market] = { head, ids };
        notes.push(`${market}@${head.slice(0, 7)}: ${manifest.plugins.length} entries${skipped ? `, ${skipped} without a GitHub source (not indexed)` : ''}`);
      };
      for (const market of o.marketplaces) {
        try {
          if (!stoppedEarly) await readMarket(market);
        } catch (e) {
          if (!(e instanceof GitHubRateLimit)) throw e;
          stoppedEarly = `${e.message}; ${market} is read on the next scan`;
        }
        if (stoppedEarly) for (const [id] of previousMarkets[market]?.ids ?? []) current.add(id);
      }
      if (!words.length) {
        const previous = new Map<string, string>();
        for (const m of Object.values(previousMarkets)) for (const [id, name] of m.ids) previous.set(id, name);
        for (const [id, name] of previous) {
          if (current.has(id)) continue;
          drafts.set(id, { externalId: id, kind: 'plugin', name, description: '', repo: id.includes('#command') ? undefined : id.split(':')[0], upstreamStatus: 'deleted' });
        }
      }
      notes.push(`${requests} GitHub request(s); ${[...drafts.values()].filter((d) => d.upstreamStatus !== 'deleted').length} plugin(s)`);
      return { drafts: [...drafts.values()], cursor: words.length || req.mode === 'need' ? req.cursor : cursor, notes, requests, stoppedEarly };
    },

    async fetchPackage(c) {
      if (c.raw?.entry && typeof c.raw.entry.source === 'object' && c.raw.entry.source.source === 'command') throw new Error('this plugin is installed by running a local command; nothing is fetched');
      if (!c.repo || !c.ref) throw new Error('marketplace entry has no pinned GitHub location');
      const pkg = await o.github.fetchPackage({ externalId: c.externalId, repo: c.repo, ref: c.ref, path: c.path ?? '', raw: { isDir: true } });
      return { ...pkg, provenance: { ...pkg.provenance, method: `marketplace ${c.raw?.marketplace ?? ''} entry pinned at ${String(c.ref).slice(0, 7)}; ${pkg.provenance.method}` } };
    },
  };
}
