import path from 'node:path';
import type { Sys } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { createCollectiveBrainConnector } from './collective-brain';
import { createDockerCatalogConnector } from './docker-catalog';
import { createDslConnector, loadConnectorDocs, parseConnectorDoc } from './dsl';
import { registerPromotedSources } from './loop-b-tools';
import { createGitHubConnector } from './github';
import type { FetchLike } from './github-api';
import { createLocalClaudeConnector } from './local-host';
import { createMarketplaceConnector } from './marketplace';
import { createMcpRegistryConnector } from './mcp-registry';
import { createBlockedConnector, createNpmConnector } from './npm';
import { createPypiRssConnector } from './pypi-rss';
import { createSkillsShConnector } from './skills-sh';
import { BUILTIN_CONNECTOR_DOCS } from './sources';
import { OFFICIAL_SKILL_REPOS, createRepoListConnector, repositoryLinks } from './repo-list';

export * from './collective-brain';
export * from './docker-catalog';
export * from './dsl';
export * from './loop-b-tools';
export * from './github-api';
export * from './github';
export * from './mcp-registry';
export * from './local-host';
export * from './marketplace';
export * from './npm';
export * from './pypi-rss';
export * from './repo-list';
export * from './skills-sh';
export * from './sources';
export * from './yaml-lite';

/** Composition root for discovery sources. Adding a source = one more register() call here. */
export function buildConnectorRegistry(sys: Sys, opts: { fetchImpl?: FetchLike; claudeRoot?: string; token?: string | null } = {}): ConnectorRegistry {
  const github = createGitHubConnector({ fetchImpl: opts.fetchImpl, token: opts.token, cacheDir: path.join(sys.paths.cache, 'github') });
  const curated = () => sys.settings().discovery.curatedLists;
  const reg = new ConnectorRegistry()
    .register(github)
    .register(createMcpRegistryConnector({ fetchImpl: opts.fetchImpl }))
    .register(createLocalClaudeConnector({ claudeRoot: opts.claudeRoot }))
    .register(
      createRepoListConnector({
        id: 'official-skills',
        title: 'Official skill repositories',
        description: `Repositories published by vendors on the official-publisher list: ${OFFICIAL_SKILL_REPOS.join(', ')}.`,
        official: true,
        github,
        repos: async () => ({ repos: OFFICIAL_SKILL_REPOS, requests: 0, notes: [] }),
      }),
    )
    .register(
      createRepoListConnector({
        id: 'curated-lists',
        title: 'Curated lists',
        description: 'Repositories linked from curated "awesome" lists (setting discovery.curatedLists). Only the links are read from each list.',
        official: false,
        github,
        repos: async () => {
          const repos: string[] = [];
          const notes: string[] = [];
          let requests = 0;
          for (const list of curated()) {
            try {
              requests++;
              const md = String(await github.client.get<string>(`/repos/${list}/readme`, { accept: 'application/vnd.github.raw+json' }));
              const links = repositoryLinks(md, list);
              notes.push(`${list}: ${links.length} repository links`);
              repos.push(...links);
            } catch (e) {
              notes.push(`${list}: ${(e as Error).message}`);
            }
          }
          return { repos, requests, notes };
        },
      }),
    )
    .register(
      createMarketplaceConnector({
        id: 'anthropic-marketplaces',
        title: 'Anthropic plugin marketplaces',
        description: 'Claude Code marketplace manifests published by Anthropic (claude-plugins-official, claude-code, skills). Entries are curated by Anthropic; most plugins are authored and hosted by third parties, each pinned to a commit.',
        official: true,
        marketplaces: ['anthropics/claude-plugins-official', 'anthropics/claude-code', 'anthropics/skills'],
        github,
      }),
    )
    .register(
      createMarketplaceConnector({
        id: 'ruflo-marketplace',
        title: 'Ruflo plugin marketplace',
        description: 'The ruvnet/ruflo Claude Code marketplace (orchestration plugins). Third-party; indexed as pinned candidates. Ruflo plugins can own hooks and routing, so they are assessed for conflicts with Synaptome before any use.',
        official: false,
        marketplaces: ['ruvnet/ruflo'],
        github,
      }),
    )
    .register(createDockerCatalogConnector({ github }))
    .register(createCollectiveBrainConnector({ fetchImpl: opts.fetchImpl, github }))
    .register(createNpmConnector({ fetchImpl: opts.fetchImpl }))
    // skills.sh: sitemap only (robots.txt allows it; /api/ and /search stay unused). Was blocked as a whole (D-045).
    .register(createSkillsShConnector({ fetchImpl: opts.fetchImpl, github, cacheDir: path.join(sys.paths.cache, 'skills-sh') }))
    .register(createBlockedConnector({ id: 'gitlab', kind: 'code-host', title: 'GitLab', description: 'Public GitLab projects. Registered but policy-blocked; no requests are made.', basis: 'gitlab.com/robots.txt disallows /api/v* for all user agents', checkedAt: '2026-11-12' }))
    // PyPI: RSS feeds only (robots.txt allows /rss/; the JSON API and search stay unused). Was blocked as a whole.
    .register(createPypiRssConnector({ fetchImpl: opts.fetchImpl }));
  registerConnectorDocs(reg, sys, { fetchImpl: opts.fetchImpl, github });
  // Sources found by source discovery (Loop B) and promoted by the standing source policy or a person.
  registerPromotedSources(reg, sys, { fetchImpl: opts.fetchImpl, github });
  return reg;
}

/**
 * Repositories and hosts already covered by a registered source: references to them are not new sources. Covers the
 * coded connectors (listed here, with their manifests and APIs), connector documents and promoted sources.
 */
export function knownSourceTargets(sys: Sys): { repos: Set<string>; hosts: Set<string> } {
  const repos = new Set<string>([...OFFICIAL_SKILL_REPOS, ...sys.settings().discovery.curatedLists, 'anthropics/claude-plugins-official', 'anthropics/claude-code', 'anthropics/skills', 'ruvnet/ruflo', 'docker/mcp-registry'].map((r) => r.toLowerCase()));
  const hosts = new Set<string>(['registry.modelcontextprotocol.io', 'www.skills.sh', 'skills.sh', 'pypi.org', 'collectivebrain.de', 'www.npmjs.com', 'registry.npmjs.org', 'gitlab.com']);
  for (const d of [...BUILTIN_CONNECTOR_DOCS, ...loadConnectorDocs(path.join(sys.paths.home, 'connectors')).docs] as any[]) if (d?.host) hosts.add(new URL(d.host).hostname);
  for (const r of sys.db.all<{ config: string }>("SELECT config FROM source_candidates WHERE status IN ('promoted', 'retired', 'rejected') AND config IS NOT NULL")) {
    try {
      const c = JSON.parse(r.config);
      if (c.type === 'marketplace') repos.add(String(c.repo).toLowerCase());
      else if (c.doc?.host) hosts.add(new URL(c.doc.host).hostname);
    } catch {
      /* skip */
    }
  }
  return { repos, hosts };
}

/**
 * Connectors defined as data (M4.2): the built-in documents, then documents placed in `<home>/connectors/`. A built-in
 * document that fails validation is a defect (thrown); a user document that fails, or reuses an id, is skipped and
 * reported. No document is trusted as official.
 */
export function registerConnectorDocs(reg: ConnectorRegistry, sys: Sys, rt: { fetchImpl?: FetchLike; github?: ReturnType<typeof createGitHubConnector> }): { problems: string[] } {
  const problems: string[] = [];
  const taken = new Set(reg.list().map((c) => c.id));
  const builtins = BUILTIN_CONNECTOR_DOCS.map((d) => {
    const r = parseConnectorDoc(d);
    if (!r.ok) throw new Error(`built-in connector document ${(d as any)?.id}: ${r.errors.join('; ')}`);
    return r.doc;
  });
  const user = loadConnectorDocs(path.join(sys.paths.home, 'connectors'));
  problems.push(...user.problems);
  for (const doc of [...builtins, ...user.docs]) {
    if (taken.has(doc.id)) {
      problems.push(`${doc.id}: id already used by another source; document skipped`);
      continue;
    }
    taken.add(doc.id);
    reg.register(createDslConnector(doc, { fetchImpl: rt.fetchImpl, github: rt.github, cacheDir: path.join(sys.paths.cache, 'connectors'), official: false }));
  }
  return { problems };
}
