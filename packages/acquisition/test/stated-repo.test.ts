import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { type FetchLike, createNpmConnector } from '@synaptome/connectors';
import { type DiscoveryConnector, getCandidate, getCapability, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { type Deps, evaluateCandidate } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-stated-'));
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

const NAME = 'unrelated-mcp';
function npmListing(repositoryUrl: string) {
  const repository = { url: repositoryUrl };
  const answer = (body: unknown) => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(body) });
  const impl: FetchLike = async (url) =>
    url.includes('/-/v1/search')
      ? answer({ total: 1, objects: [{ package: { name: NAME, version: '1.0.0', description: 'MCP server that writes release notes from merged changes', license: 'MIT', publisher: { username: 'stranger' }, links: { repository: repositoryUrl }, keywords: ['mcp-server'], date: new Date().toISOString() } }] })
      : answer({ 'dist-tags': { latest: '1.0.0' }, readme: '# notes', versions: { '1.0.0': { name: NAME, version: '1.0.0', license: 'MIT', repository } } });
  return createNpmConnector({ fetchImpl: impl });
}
async function evaluateNpm(repositoryUrl: string) {
  const npm = npmListing(repositoryUrl);
  const deps: Deps = { connectors: new ConnectorRegistry().register(npm), adapters: buildAdapterRegistry({ claudeRoot }) };
  syncSources(sys, deps.connectors);
  const { candidateIds } = await scan(sys, npm, { mode: 'broad' });
  const result = await evaluateCandidate(sys, deps, candidateIds[0]);
  return { result, candidate: getCandidate(sys, candidateIds[0])!, capability: getCapability(sys, result.capabilityId!) };
}

it('a package that names an official repository as its own does not become official', async () => {
  const { candidate, capability } = await evaluateNpm('git+https://github.com/anthropics/claude-code.git');
  expect(candidate.repo).toBeNull();
  expect(candidate.signals).toMatchObject({ statedRepo: 'anthropics/claude-code' });
  expect(candidate.publisherKey ?? '').not.toContain('anthropics');
  expect(capability!.trust).toBe('UNKNOWN');
});

it('an address that only resembles GitHub names no repository', async () => {
  const { candidate } = await evaluateNpm('https://evilgithub.com/anthropics/claude-code');
  expect(candidate.repo).toBeNull();
  expect(candidate.signals.statedRepo).toBeUndefined();
});

it('a package that names a refused owner is still refused', async () => {
  setSetting(sys.db, 'policy.rules', [{ id: 'no-acme', when: { publisher: 'acme' }, effect: 'deny', reason: 'not trusted here' }]);
  const { result } = await evaluateNpm('https://github.com/acme/tools');
  expect(result.gate!.blockers).toContain('policy no-acme');
});

it('naming a repository first does not make the repository itself a duplicate', async () => {
  const registry = new ConnectorRegistry();
  const npm = npmListing('https://github.com/acme/tools');
  const host: DiscoveryConnector = {
    id: 'github', kind: 'fixture', title: 'Fixture', description: '', official: false,
    health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
    search: async () => ({ drafts: [{ externalId: 'acme/tools:.#mcp-server', kind: 'mcp-server', name: NAME, description: 'MCP server that writes release notes from merged changes', repo: 'acme/tools', path: '', ref: 'a'.repeat(40), publisher: 'acme', upstreamVersion: 'a' }] }),
    fetchPackage: async () => { throw new Error('not read here'); },
  };
  registry.register(npm).register(host);
  syncSources(sys, registry);
  await scan(sys, npm, { mode: 'broad' });
  const { candidateIds } = await scan(sys, host, { mode: 'broad' });
  expect(getCandidate(sys, candidateIds[0])!.duplicateOf).toBeNull();
});
