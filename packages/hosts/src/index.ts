import fs from 'node:fs';
import path from 'node:path';
import bundled from '../manifests/index';
import evidence from '../evidence/index';
import { type HostEvidence, evidenceSchema } from './evidence';
import { type HostManifest, parseManifest } from './manifest';

export * from './block';
export * from './config';
export * from './connect';
export * from './content';
export * from './detect';
export * from './evidence';
export * from './manifest';

export interface HostCatalog { hosts: HostManifest[]; evidence: HostEvidence[]; problems: { file: string; message: string }[]; custom: Set<string> }

let shipped: { hosts: HostManifest[]; evidence: HostEvidence[] } | null = null;
const loadShipped = () => (shipped ??= { hosts: bundled.map((m: any) => parseManifest(m, `built-in manifest "${m?.id}"`, true)), evidence: (evidence as unknown[]).map((e) => evidenceSchema.parse(e)) });

/** Folder for hosts the person adds themselves: one JSON manifest per host. */
export const customHostsDir = (home: string) => path.join(home, 'hosts');

/** The built-in hosts plus the person's own. A custom manifest adds a host; it cannot replace a built-in one. */
export function loadHosts(home?: string): HostCatalog {
  const base = loadShipped();
  const hosts = [...base.hosts];
  const problems: HostCatalog['problems'] = [];
  const custom = new Set<string>();
  const dir = home && customHostsDir(home);
  for (const f of dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort() : []) {
    const file = path.join(dir as string, f);
    try {
      if (fs.statSync(file).size > 64_000) throw new Error('larger than 64 kB');
      const m = parseManifest(JSON.parse(fs.readFileSync(file, 'utf8')), f);
      if (hosts.some((h) => h.id === m.id)) throw new Error(`the id "${m.id}" is already taken`);
      hosts.push(m);
      custom.add(m.id);
    } catch (e: any) {
      problems.push({ file, message: e.message });
    }
  }
  return { hosts, evidence: base.evidence, problems, custom };
}

/** The host behind an MCP connection, from the name its client states; null when no manifest claims that name. */
export function hostOfClient(name: string | undefined, catalog: HostCatalog): string | null {
  if (!name) return null;
  const n = name.toLowerCase();
  return catalog.hosts.find((h) => h.clientNames.some((c) => c.toLowerCase() === n))?.id ?? null;
}
