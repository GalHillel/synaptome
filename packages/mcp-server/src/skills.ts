import { type Sys, getCapability, parseFrontmatter, sha256, slug, isRepositoryLicence } from '@synaptome/core';
import { readCapabilityEntry } from '@synaptome/acquisition';
import { effectiveEligibility } from '@synaptome/router';
import { isExecutable } from '@synaptome/security';

export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills';
export const MAX_SKILLS = 20;
const MAX_FILES = 512;
const MAX_BYTES = 16 * 1024 * 1024;

export interface ServedSkill { uri: string; frontmatter: Record<string, unknown>; resources: { uri: string; digest: string; size: number }[] }
interface Loaded { capabilityId: string; entry: ServedSkill; files: Map<string, string> }
export class SkillUnavailable extends Error {}
const notServed = (e: unknown) => e instanceof SkillUnavailable || /integrity/i.test((e as Error).message);

const root = (capabilityId: string, name: string) => `skill://${slug(capabilityId)}/${name}`;
const mime = (p: string) => (/\.mdx?$/i.test(p) ? 'text/markdown' : /\.json$/i.test(p) ? 'application/json' : 'text/plain');

export function loadSkill(sys: Sys, capabilityId: string): Loaded {
  const cap = getCapability(sys, capabilityId);
  if (!cap || cap.kind !== 'skill' || cap.status !== 'approved') throw new SkillUnavailable(`${capabilityId} is not an approved skill`);
  const ok = effectiveEligibility(sys, cap);
  if (!ok.ok) throw new SkillUnavailable(`${capabilityId}: ${ok.reason}`);
  const pkg = readCapabilityEntry(sys, capabilityId);
  if (!pkg || pkg.path !== 'SKILL.md' || !cap.snapshotPath) throw new SkillUnavailable(`${capabilityId} has no approved snapshot with a SKILL.md`);
  const full = parseFrontmatter(pkg.content);
  const own = full.data as Record<string, unknown>;
  const frontmatter = Object.fromEntries(['name', 'description', 'license', 'compatibility'].filter((k) => typeof own[k] === 'string').map((k) => [k, own[k]])) as Record<string, unknown>;
  const name = frontmatter.name;
  if (typeof name !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) throw new SkillUnavailable(`${capabilityId}: the skill's name breaks the Agent Skills format`);
  if (typeof frontmatter.description !== 'string' || !frontmatter.description.trim()) throw new SkillUnavailable(`${capabilityId}: the skill has no description`);
  const texts = pkg.contents.filter((f) => !isRepositoryLicence(f.path));
  if (texts.some(isExecutable)) throw new SkillUnavailable(`${capabilityId} carries programs; it is served only through get_capability`);
  const base = root(capabilityId, name);
  const files = new Map<string, string>();
  const entryText = `---\n${Object.entries(frontmatter).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\n${full.body}`;
  for (const f of texts) files.set(`${base}/${f.path.split('/').map(encodeURIComponent).join('/')}`, f.path === 'SKILL.md' ? entryText : f.content);
  const resources = [...files].map(([uri, content]) => ({ uri, digest: `sha256:${sha256(content)}`, size: Buffer.byteLength(content) }));
  if (resources.length > MAX_FILES || resources.reduce((n, r) => n + r.size, 0) > MAX_BYTES) throw new SkillUnavailable(`${capabilityId} is larger than a host accepts`);
  return { capabilityId, entry: { uri: `${base}/SKILL.md`, frontmatter, resources }, files };
}

export function offeredSkills(sys: Sys, opts: { max?: number; prefer?: string[] } = {}): Loaded[] {
  const max = Math.min(100, opts.max ?? MAX_SKILLS);
  const rows = sys.db.all<{ id: string }>("SELECT c.id FROM capabilities c WHERE c.kind='skill' AND c.status='approved' ORDER BY (SELECT COUNT(*) FROM activations a WHERE a.capability_id=c.id) DESC, c.quality DESC, c.id LIMIT 500").map((r) => r.id);
  const order = [...new Set([...(opts.prefer ?? []), ...rows])];
  const out: Loaded[] = [];
  const names = new Set<string>();
  for (const id of order) {
    if (out.length >= max) break;
    try {
      const s = loadSkill(sys, id);
      if (names.has(s.entry.frontmatter.name as string)) continue;
      names.add(s.entry.frontmatter.name as string);
      out.push(s);
    } catch (e) {
      if (!notServed(e)) throw e;
    }
  }
  return out;
}

export function skillByUri(sys: Sys, uri: unknown): Loaded | null {
  const m = typeof uri === 'string' ? /^skill:\/\/([a-z0-9-]+)\/([a-z0-9-]+)\/./.exec(uri) : null;
  if (!m) return null;
  for (const { id } of sys.db.all<{ id: string }>("SELECT id FROM capabilities WHERE kind='skill' AND status='approved'")) {
    if (slug(id) !== m[1]) continue;
    try {
      const s = loadSkill(sys, id);
      if (s.files.has(uri as string)) return s;
    } catch (e) {
      if (!notServed(e)) throw e;
    }
  }
  return null;
}
export const resourceContents = (s: Loaded, uri: string) => [{ uri, mimeType: mime(uri), text: s.files.get(uri)! }];
