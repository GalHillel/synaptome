import path from 'node:path';
import { type DiscoveryConnector, PRODUCT, type Sys } from '@synaptome/core';
import { type ConnectorRegistry, type LoopBTools, type SourceConfig, promotedSources } from '@synaptome/discovery';
import { type RobotsPolicy, createDslConnector, parseConnectorDoc, parseRobots } from './dsl';
import type { FetchLike, GitHubClient } from './github-api';
import { createMarketplaceConnector } from './marketplace';

type GitHubConnector = DiscoveryConnector & { client: GitHubClient };

/**
 * What Loop B may do to the outside world (plan NG M5): read GitHub through the authenticated client, and GET https
 * pages only after the host's robots.txt allows the path (one robots read per host, at least one second between
 * requests to a host, 2 MB per response). It builds connectors for configurations it found, never trusted as official.
 */
export function loopBTools(sys: Sys, rt: { github: GitHubConnector; fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void> }): LoopBTools {
  const f = rt.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const sleep = rt.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const robots = new Map<string, RobotsPolicy | 'unreadable'>();
  const lastAt = new Map<string, number>();
  const polite = async (origin: string) => {
    const wait = (lastAt.get(origin) ?? 0) + 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    lastAt.set(origin, Date.now());
  };
  const get = async (url: string) => {
    const res = await f(url, { headers: { 'User-Agent': PRODUCT.userAgent, Accept: 'text/html, application/json, application/xml;q=0.9, */*;q=0.5' } });
    const body = (await res.text()).slice(0, 2_000_000);
    return { status: res.status, body, contentType: res.headers.get('content-type') ?? '' };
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
    return createDslConnector(r.doc, { fetchImpl: f, github: rt.github, cacheDir: path.join(sys.paths.cache, 'connectors'), official: false, sleep: rt.sleep });
  };
  return {
    githubGet: (p, accept) => rt.github.client.get(p, accept ? { accept } : {}),
    async httpGet(url) {
      const u = new URL(url);
      if (u.protocol !== 'https:') return null;
      let policy = robots.get(u.origin);
      if (!policy) {
        await polite(u.origin);
        const r = await get(`${u.origin}/robots.txt`).catch(() => ({ status: 599, body: '', contentType: '' }));
        // RFC 9309: a missing robots.txt allows everything; an unreadable one (5xx, network) means nothing is requested.
        policy = r.status >= 400 && r.status < 500 ? { source: 'robots.txt missing', allowed: () => true } : r.status === 200 ? parseRobots(r.body) : 'unreadable';
        robots.set(u.origin, policy);
      }
      if (policy === 'unreadable' || !policy.allowed(u.pathname + u.search)) return null;
      await polite(u.origin);
      return get(url).catch((e) => ({ status: 599, body: String(e?.message ?? e), contentType: '' }));
    },
    connectorFor,
  };
}

/** Sources found by Loop B and promoted (by the standing source policy or a person), at their current version. */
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
