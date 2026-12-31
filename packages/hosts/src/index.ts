import fs from 'node:fs';
import path from 'node:path';
import bundled from '../manifests/index';
import evidence from '../evidence/index';
import { type HostEvidence, evidenceSchema } from './evidence';
import { detectHost } from './detect';
import { type HostEnv, type HostManifest, hostEnv, parseManifest, resolveLocation } from './manifest';

export * from './block';
export * from './config';
export * from './connect';
export * from './content';
export * from './detect';
export * from './evidence';
export * from './manifest';
export * from './names-only';

export interface HostCatalog { hosts: HostManifest[]; evidence: HostEvidence[]; problems: { file: string; message: string }[]; custom: Set<string> }

let shipped: { hosts: HostManifest[]; evidence: HostEvidence[] } | null = null;
const loadShipped = () => (shipped ??= { hosts: bundled.map((m: any) => parseManifest(m, `built-in manifest "${m?.id}"`, true)), evidence: (evidence as unknown[]).map((e) => evidenceSchema.parse(e)) });

export const customHostsDir = (home: string) => path.join(home, 'hosts');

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
      const m = parseManifest(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')), f);
      if (hosts.some((h) => h.id === m.id)) throw new Error(`the id "${m.id}" is already taken`);
      hosts.push(m);
      custom.add(m.id);
    } catch (e: any) {
      problems.push({ file, message: e.message });
    }
  }
  return { hosts, evidence: base.evidence, problems, custom };
}

export function hostOfClient(name: string | undefined, catalog: HostCatalog): string | null {
  if (!name) return null;
  const n = name.toLowerCase();
  return catalog.hosts.find((h) => h.clientNames.some((c) => c.toLowerCase() === n))?.id ?? null;
}

export function skillFolders(env: HostEnv = hostEnv(), home?: string): { dir: string; hosts: string[] }[] {
  const readers = loadHosts(home).hosts.flatMap((m) => {
    const user = m.lifecycle === 'discontinued' ? undefined : m.skills?.user;
    const dirs = user ? [user.dir, ...(user.alsoReads ?? [])].map((dir) => resolveLocation(m, dir, env)).filter((dir) => dir !== null) : [];
    const present = dirs.length > 0 && detectHost(m, env).present;
    return dirs.map((dir) => ({ dir: path.normalize(dir), host: m.id, present }));
  });
  return [...Map.groupBy(readers, (r) => r.dir)].map(([dir, all]) => ({ dir, hosts: [...new Set([...all.filter((r) => r.present), ...all].map((r) => r.host))] }));
}
