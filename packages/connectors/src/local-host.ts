import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type CandidateDraft, type DiscoveryConnector, type FetchedFile, parseFrontmatter, tokenize } from '@synaptome/core';
import { BINARY_EXT } from './github-api';

const MAX_FILES = 60;
const MAX_BYTES = 256 * 1024;

export interface LocalSkill {
  dir: string;
  origin: string;
}

/** Read-only inventory of skills already present for Claude Code on this machine. Nothing is modified. */
export function findLocalClaudeSkills(claudeRoot = path.join(os.homedir(), '.claude')): LocalSkill[] {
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
  try {
    const installed = JSON.parse(fs.readFileSync(path.join(claudeRoot, 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const [name, entries] of Object.entries<any>(installed.plugins ?? {})) {
      for (const ent of Array.isArray(entries) ? entries : []) if (ent?.installPath) collect(path.join(ent.installPath, 'skills'), `plugin:${name}`);
    }
  } catch {
    /* no plugins manifest */
  }
  return out;
}

/** Reads a package folder. Whatever is not read as text, at any depth, is named in `skipped`: a reader of this package
 *  must never take "nothing skipped" for "nothing there" (D-079). Links are reported, never followed. */
export function readDirPackage(dir: string): { files: FetchedFile[]; skipped: { path: string; reason: string }[] } {
  const files: FetchedFile[] = [];
  const skipped: { path: string; reason: string }[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).replace(/\\/g, '/');
      if (e.isDirectory()) {
        if (/^(node_modules|\.git)$/i.test(e.name)) skipped.push({ path: rel, reason: `${e.name} folder not read` });
        else walk(full);
      } else if (!e.isFile()) skipped.push({ path: rel, reason: e.isSymbolicLink() ? 'symbolic link not followed' : 'not a regular file' });
      else {
        if (files.length >= MAX_FILES) skipped.push({ path: rel, reason: `file limit (${MAX_FILES}) reached` });
        else if (BINARY_EXT.test(rel)) skipped.push({ path: rel, reason: 'binary file not read' });
        else if (fs.statSync(full).size > MAX_BYTES) skipped.push({ path: rel, reason: `larger than ${MAX_BYTES} bytes` });
        else {
          const bytes = fs.readFileSync(full);
          const content = bytes.toString('utf8');
          if (bytes.includes(0)) skipped.push({ path: rel, reason: 'binary content' });
          else {
            files.push({ path: rel, content, size: Buffer.byteLength(content) });
            // Audited as far as it can be read, and reported: the bytes are not what the audit saw.
            if (!isUtf8(bytes)) skipped.push({ path: rel, reason: 'not valid UTF-8; read with replacement characters' });
          }
        }
      }
    }
  };
  walk(dir);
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
/**
 * The plugin a skill folder belongs to (<plugin>/skills/<skill>, with <plugin>/.claude-plugin/plugin.json), or null for
 * a personal skill. What the manifest says is a claim of the plugin's author, not a verified identity.
 */
export function pluginOf(skillDir: string): PluginManifest | null {
  const root = path.dirname(path.dirname(skillDir));
  if (path.basename(path.dirname(skillDir)) !== 'skills') return null;
  const file = path.join(root, '.claude-plugin', 'plugin.json');
  if (!fs.existsSync(file)) return null;
  let m: any = {};
  try {
    m = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    /* unreadable manifest: still a plugin, nothing declared */
  }
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
  const repo = typeof m.repository === 'object' && m.repository ? s(m.repository.url) : s(m.repository);
  return { root, name: s(m.name), version: s(m.version), repository: repo, licence: s(m.license), author: typeof m.author === 'object' && m.author ? s(m.author.name) : s(m.author) };
}

/**
 * A host skill's package as Synaptome audits it: its own files, plus, for a plugin skill, the plugin's licence file as
 * repository-level evidence under `.upstream/` (the convention the other connectors use; the auditor reads it there).
 * Reads only.
 */
export function readHostPackage(skillDir: string): { files: FetchedFile[]; skipped: { path: string; reason: string }[]; plugin: PluginManifest | null } {
  const pkg = readDirPackage(skillDir);
  const plugin = pluginOf(skillDir);
  if (plugin) {
    const lic = fs.readdirSync(plugin.root, { withFileTypes: true }).find((e) => e.isFile() && /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(e.name));
    if (lic && fs.statSync(path.join(plugin.root, lic.name)).size <= MAX_BYTES) {
      const content = fs.readFileSync(path.join(plugin.root, lic.name), 'utf8');
      pkg.files.push({ path: `.upstream/${lic.name}`, content, size: Buffer.byteLength(content) });
    }
  }
  return { ...pkg, plugin };
}

export function createLocalClaudeConnector(opts: { claudeRoot?: string } = {}): DiscoveryConnector {
  const root = opts.claudeRoot ?? path.join(os.homedir(), '.claude');
  return {
    id: 'local-claude',
    kind: 'host-inventory',
    title: 'Local Claude Code inventory',
    description: `Read-only index of skills already installed under ${root} (personal skills and enabled plugins).`,
    official: false,
    async health() {
      const ok = fs.existsSync(root);
      return { ok, authenticated: true, detail: ok ? `${findLocalClaudeSkills(root).length} skills found under ${root}` : `${root} does not exist` };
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
        // A plugin skill's licence evidence is the plugin's LICENSE (readHostPackage): a change to it is a new version.
        const plugin = pluginOf(s.dir);
        const licName = plugin ? fs.readdirSync(plugin.root).find((n) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(n)) : undefined;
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
          signals: { origin: s.origin },
          raw: { origin: s.origin },
        });
      }
      return { drafts: req.mode === 'need' ? drafts.slice(0, req.limit) : drafts, notes: [`inventory is read-only; ${drafts.length} skills indexed`] };
    },
    async fetchPackage(c) {
      const { files, skipped, plugin } = readHostPackage(c.externalId);
      return { files, skipped, license: plugin?.licence ? { spdx: plugin.licence, evidence: `plugin.json of ${plugin.name ?? 'the plugin'} declares ${plugin.licence}` } : undefined, provenance: { url: c.externalId, method: 'local-filesystem read (pre-existing host install, origin not verifiable)', verified: false } };
    },
  };
}
