import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { type CandidateDraft, type DiscoveryConnector, type FetchedFile, LEGACY, PRODUCT, defaultClaudeRoot, hashFiles, parseFrontmatter, realPathOf, samePlace, tokenize, LICENCE_FILE } from '@synaptome/core';
import { BINARY_EXT } from './github-api';
import { inReadOrder } from './read-order';

const MAX_FILES = 60;
const MAX_BYTES = 256 * 1024;

export interface LocalSkill {
  dir: string;
  origin: string;
  root: string;
  hosts: string[];
}

export interface SkillFolder { dir: string; hosts: string[] }

const placedByUs = (dir: string) => path.basename(dir) === PRODUCT.bin || [PRODUCT.markerFile, LEGACY.markerFile].some((name) => fs.existsSync(path.join(dir, name)));

export function findLocalSkills(claudeRoot = defaultClaudeRoot(), folders: SkillFolder[] = []): LocalSkill[] {
  const out: LocalSkill[] = [];
  const collect = (from: string, skill: Omit<LocalSkill, 'dir'>) => {
    if (!fs.existsSync(from)) return;
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const dir = path.join(from, e.name);
      if ((e.isDirectory() || e.isSymbolicLink()) && fs.existsSync(path.join(dir, 'SKILL.md')) && !placedByUs(dir)) out.push({ dir, ...skill });
    }
  };
  const own = path.join(claudeRoot, 'skills');
  const readers = folders.find((f) => samePlace(f.dir, own))?.hosts ?? [];
  collect(own, { origin: 'personal', root: claudeRoot, hosts: [...new Set(['claude-code', ...readers])] });
  for (const p of installedPlugins(claudeRoot).plugins) collect(path.join(p.dir, 'skills'), { origin: `plugin:${p.name}`, root: claudeRoot, hosts: ['claude-code'] });
  const ofClaude = out.length;
  for (const f of folders) if (!samePlace(f.dir, own)) collect(f.dir, { origin: 'personal', root: f.dir, hosts: f.hosts });
  return withoutCopies(out, ofClaude);
}

function withoutCopies(skills: LocalSkill[], keep: number): LocalSkill[] {
  const kept: LocalSkill[] = [];
  const contentOf = (dir: string) => hashFiles(readHostPackage(dir).files);
  for (const [i, skill] of skills.entries()) {
    const same = i < keep ? undefined : kept.find((k) => path.basename(k.dir) === path.basename(skill.dir) && (realPathOf(k.dir) === realPathOf(skill.dir) || contentOf(k.dir) === contentOf(skill.dir)));
    if (same) same.hosts = [...new Set([...same.hosts, ...skill.hosts])];
    else kept.push(skill);
  }
  return kept;
}

export function installedPlugins(claudeRoot = defaultClaudeRoot()): { plugins: { name: string; dir: string }[]; problems: string[]; unreadable?: string } {
  const file = path.join(claudeRoot, 'plugins', 'installed_plugins.json');
  const plugins: { name: string; dir: string }[] = [];
  const problems: string[] = [];
  if (!fs.existsSync(file)) return { plugins, problems };
  try {
    for (const [name, entries] of Object.entries<any>(JSON.parse(fs.readFileSync(file, 'utf8'))?.plugins ?? {})) {
      for (const e of Array.isArray(entries) ? entries : [entries]) {
        if (typeof e?.installPath === 'string' && e.installPath) plugins.push({ name, dir: e.installPath });
        else problems.push(`the entry of plugin "${name}" names no folder`);
      }
    }
  } catch (e: any) {
    const unreadable = `${file} cannot be read: ${e.message}`;
    return { plugins, problems: [...problems, unreadable], unreadable };
  }
  return { plugins, problems };
}

export function readDirPackage(dir: string): { files: FetchedFile[]; skipped: { path: string; reason: string }[] } {
  const files: FetchedFile[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const found: { full: string; rel: string }[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).replace(/\\/g, '/');
      if (e.isDirectory()) {
        if (/^(node_modules|\.git)$/i.test(e.name)) skipped.push({ path: rel, reason: `${e.name} folder not read` });
        else walk(full);
      } else if (!e.isFile()) skipped.push({ path: rel, reason: e.isSymbolicLink() ? 'symbolic link not followed' : 'not a regular file' });
      else found.push({ full, rel });
    }
  };
  walk(dir);
  for (const { full, rel } of inReadOrder(found, (f) => f.rel)) {
    if (BINARY_EXT.test(rel)) skipped.push({ path: rel, reason: 'binary file not read' });
    else if (files.length >= MAX_FILES) skipped.push({ path: rel, reason: `file limit (${MAX_FILES}) reached` });
    else if (fs.statSync(full).size > MAX_BYTES) skipped.push({ path: rel, reason: `larger than ${MAX_BYTES} bytes` });
    else {
      const bytes = fs.readFileSync(full);
      const content = bytes.toString('utf8');
      if (bytes.includes(0)) skipped.push({ path: rel, reason: 'binary content' });
      else {
        files.push({ path: rel, content, size: Buffer.byteLength(content) });
        if (!isUtf8(bytes)) skipped.push({ path: rel, reason: 'not valid UTF-8; read with replacement characters' });
      }
    }
  }
  return { files, skipped };
}

export interface PluginManifest {
  root: string;
  name: string | null;
  version: string | null;
  repository: string | null;
  licence: string | null;
  author: string | null;
}
export function pluginOf(skillDir: string): PluginManifest | null {
  const root = path.dirname(path.dirname(skillDir));
  if (path.basename(path.dirname(skillDir)) !== 'skills') return null;
  const file = path.join(root, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(file)) return null;
  let m: any = {};
  try {
    m = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
  }
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
  const repo = typeof m.repository === 'object' && m.repository ? s(m.repository.url) : s(m.repository);
  return { root, name: s(m.name), version: s(m.version), repository: repo, licence: s(m.license), author: typeof m.author === 'object' && m.author ? s(m.author.name) : s(m.author) };
}

export function readHostPackage(skillDir: string): { files: FetchedFile[]; skipped: { path: string; reason: string }[]; plugin: PluginManifest | null } {
  const pkg = readDirPackage(skillDir);
  const plugin = pluginOf(skillDir);
  if (plugin) {
    const lic = fs.readdirSync(plugin.root, { withFileTypes: true }).find((e) => e.isFile() && LICENCE_FILE.test(e.name));
    if (lic && fs.statSync(path.join(plugin.root, lic.name)).size > MAX_BYTES) pkg.skipped.push({ path: `.upstream/${lic.name}`, reason: `larger than ${MAX_BYTES} bytes` });
    else if (lic) {
      const content = fs.readFileSync(path.join(plugin.root, lic.name), 'utf8');
      const at = `.upstream/${lic.name}`;
      pkg.files = [...pkg.files.filter((f) => f.path.toLowerCase() !== at.toLowerCase()), { path: at, content, size: Buffer.byteLength(content) }];
    }
  }
  return { ...pkg, plugin };
}

export function createLocalClaudeConnector(opts: { claudeRoot?: string; folders?: () => SkillFolder[] } = {}): DiscoveryConnector {
  const root = opts.claudeRoot ?? defaultClaudeRoot();
  const folders = () => opts.folders?.() ?? [];
  const rootsOf = (others: SkillFolder[]) => [root, ...others.map((f) => f.dir).filter((dir) => !samePlace(dir, path.join(root, 'skills')))];
  return {
    id: 'local-claude',
    kind: 'host-inventory',
    title: 'Skills already on this computer',
    description: `Read-only index of the skills under ${root} (personal skills and enabled plugins) and in the skill folders of the other agents.`,
    official: false,
    roots: () => rootsOf(folders()),
    async health() {
      const others = folders();
      const there = rootsOf(others).filter((dir) => fs.existsSync(dir));
      const ok = there.length > 0;
      return { ok, authenticated: true, detail: ok ? [`${findLocalSkills(root, others).length} skills found under ${there.join(', ')}`, ...installedPlugins(root).problems].join('; ') : `${root} does not exist` };
    },
    async search(req) {
      const q = req.query ? tokenize(req.query) : [];
      const drafts: CandidateDraft[] = [];
      for (const s of findLocalSkills(root, folders())) {
        let fm: Record<string, any> = {};
        try {
          fm = parseFrontmatter(fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8')).data;
        } catch {
          continue;
        }
        const name = typeof fm.name === 'string' && fm.name ? fm.name : path.basename(s.dir);
        const description = typeof fm.description === 'string' ? fm.description : '';
        if (q.length && !q.some((t) => `${name} ${description}`.toLowerCase().includes(t))) continue;
        const st = fs.statSync(path.join(s.dir, 'SKILL.md'));
        const plugin = pluginOf(s.dir);
        const licName = plugin ? fs.readdirSync(plugin.root).find((n) => LICENCE_FILE.test(n)) : undefined;
        const lic = plugin && licName ? fs.statSync(path.join(plugin.root, licName)) : null;
        drafts.push({
          externalId: s.dir,
          kind: 'skill',
          name,
          description,
          url: s.dir,
          path: s.dir,
          publisher: s.origin.startsWith('plugin:') ? s.origin.slice(7).split('@')[0] : 'local',
          pushedAt: st.mtime.toISOString(),
          upstreamVersion: `${st.size}-${Math.round(st.mtimeMs)}${lic ? `-L${lic.size}-${Math.round(lic.mtimeMs)}` : ''}`,
          topics: [s.origin.startsWith('plugin:') ? 'plugin-skill' : 'personal-skill'],
          signals: { origin: s.origin, root: s.root, hosts: s.hosts.join(',') },
          raw: { origin: s.origin },
        });
      }
      return { drafts: req.mode === 'need' ? drafts.slice(0, req.limit) : drafts, notes: [`inventory is read-only; ${drafts.length} skills indexed`], stoppedEarly: installedPlugins(root).unreadable };
    },
    async fetchPackage(c) {
      const { files, skipped, plugin } = readHostPackage(c.externalId);
      return { files, skipped, license: plugin?.licence ? { spdx: plugin.licence, evidence: `plugin.json of ${plugin.name ?? 'the plugin'} declares ${plugin.licence}` } : undefined, provenance: { url: c.externalId, method: 'local-filesystem read (pre-existing host install, origin not verifiable)', verified: false } };
    },
  };
}
