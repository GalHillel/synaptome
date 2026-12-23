import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { type CandidateDraft, type DiscoveryConnector, type FetchedFile, defaultClaudeRoot, parseFrontmatter, tokenize, LICENCE_FILE } from '@synaptome/core';
import { BINARY_EXT } from './github-api';
import { inReadOrder } from './read-order';

const MAX_FILES = 60;
const MAX_BYTES = 256 * 1024;

export interface LocalSkill {
  dir: string;
  origin: string;
}

export function findLocalClaudeSkills(claudeRoot = defaultClaudeRoot()): LocalSkill[] {
  const out: LocalSkill[] = [];
  const skillsDir = path.join(claudeRoot, 'skills');
  const collect = (root: string, origin: string) => {
    if (!fs.existsSync(root)) return;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (e.isDirectory() || e.isSymbolicLink()) {
        const dir = path.join(root, e.name);
        if (fs.existsSync(path.join(dir, 'SKILL.md'))) out.push({ dir, origin });
      }
    }
  };
  collect(skillsDir, 'personal');
  for (const p of installedPlugins(claudeRoot).plugins) collect(path.join(p.dir, 'skills'), `plugin:${p.name}`);
  return out;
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

export function createLocalClaudeConnector(opts: { claudeRoot?: string } = {}): DiscoveryConnector {
  const root = opts.claudeRoot ?? defaultClaudeRoot();
  return {
    id: 'local-claude',
    kind: 'host-inventory',
    title: 'Local Claude Code inventory',
    description: `Read-only index of skills already installed under ${root} (personal skills and enabled plugins).`,
    official: false,
    root,
    async health() {
      const ok = fs.existsSync(root);
      return { ok, authenticated: true, detail: ok ? [`${findLocalClaudeSkills(root).length} skills found under ${root}`, ...installedPlugins(root).problems].join('; ') : `${root} does not exist` };
    },
    async search(req) {
      const q = req.query ? tokenize(req.query) : [];
      const drafts: CandidateDraft[] = [];
      for (const s of findLocalClaudeSkills(root)) {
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
          signals: { origin: s.origin, root },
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
