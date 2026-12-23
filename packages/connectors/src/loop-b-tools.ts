import path from 'node:path';
import { type DiscoveryConnector, PRODUCT, type Sys } from '@synaptome/core';
import { type ConnectorRegistry, type LoopBTools, type SourceConfig, promotedSources } from '@synaptome/discovery';
import { type RobotsPolicy, createDslConnector, parseConnectorDoc, parseRobots } from './dsl';
import type { FetchLike, GitHubClient } from './github-api';
import { createMarketplaceConnector } from './marketplace';
import { REDIRECTS, RefusedAddress, type Resolve, publicFetch } from './network';

type Answer = Awaited<ReturnType<LoopBTools['httpGet']>>;
type GitHubConnector = DiscoveryConnector & { client: GitHubClient };

export function loopBTools(sys: Sys, rt: { github: GitHubConnector; fetchImpl?: FetchLike; resolve?: Resolve; sleep?: (ms: number) => Promise<void> }): LoopBTools {
  const f = publicFetch(rt.fetchImpl, rt.resolve);
  const sleep = rt.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const robots = new Map<string, RobotsPolicy>();
  const lastAt = new Map<string, number>();
  const polite = async (origin: string) => {
    const wait = (lastAt.get(origin) ?? 0) + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    lastAt.set(origin, Date.now());
  };
  const get = async (url: string, redirect?: 'manual'): Promise<Answer & { location?: string }> => {
    try {
      const res = await f(url, { headers: { 'User-Agent': PRODUCT.userAgent, Accept: 'text/html, application/json, application/xml;q=0.9, */*;q=0.5' }, redirect });
      const next = redirect && res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (next) return { status: res.status, body: '', contentType: '', location: new URL(next, url).href };
      return { status: res.status, body: (await res.text()).slice(0, 2_000_000), contentType: res.headers.get('content-type') ?? '' };
    } catch (e) {
      if (e instanceof RefusedAddress) return { refused: e.message };
      return { status: 599, body: e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e), contentType: '' };
    }
  };
  const connectorFor = (id: string, cfg: SourceConfig): DiscoveryConnector => {
    if (cfg.type === 'marketplace') {
      return createMarketplaceConnector({
        id,
        title: `${cfg.repo} marketplace (found by source discovery)`,
        description: `Claude Code marketplace manifest in github.com/${cfg.repo}, found through references by source discovery (Loop B). Third-party; entries are pinned candidates.`,
        official: false,
        marketplaces: [cfg.repo],
        github: rt.github,
      });
    }
    const r = parseConnectorDoc({ ...(cfg.doc as object), id });
    if (!r.ok) throw new Error(`connector document for ${id} is not valid: ${r.errors.join('; ')}`);
    return createDslConnector(r.doc, { fetch: f, github: rt.github, cacheDir: path.join(sys.paths.cache, 'connectors'), official: false, sleep: rt.sleep });
  };
  return {
    githubGet: (p, accept) => rt.github.client.get(p, accept ? { accept } : {}),
    async httpGet(url) {
      for (let hop = 0; ; hop++) {
        const u = new URL(url);
        let policy = robots.get(u.origin);
        if (!policy) {
          await polite(u.origin);
          const r = await get(`${u.origin}/robots.txt`);
          if ('refused' in r || (r.status !== 200 && !(r.status >= 400 && r.status < 500 && r.status !== 429))) return r;
          policy = r.status === 200 ? parseRobots(r.body) : { source: 'robots.txt missing', allowed: () => true };
          robots.set(u.origin, policy);
        }
        if (!policy.allowed(u.pathname + u.search)) return { refused: `robots.txt disallows ${u.pathname}` };
        await polite(u.origin);
        const { location, ...answer } = await get(url, 'manual');
        if (!location) return answer as Answer;
        if (hop >= REDIRECTS) return { status: 599, body: `more than ${REDIRECTS} redirects`, contentType: '' };
        url = location;
      }
    },
    connectorFor,
  };
}

export function registerPromotedSources(reg: ConnectorRegistry, sys: Sys, rt: { github: GitHubConnector; fetchImpl?: FetchLike }): { problems: string[] } {
  const problems: string[] = [];
  const taken = new Set(reg.list().map((c) => c.id));
  const tools = loopBTools(sys, rt);
  for (const p of promotedSources(sys)) {
    if (taken.has(p.sourceId)) {
      problems.push(`${p.sourceId}: id already used; the found source is not registered`);
      continue;
    }
    try {
      reg.register(tools.connectorFor(p.sourceId, p.config));
      taken.add(p.sourceId);
    } catch (e) {
      problems.push(`${p.sourceId}: ${(e as Error).message}`);
    }
  }
  return { problems };
}
