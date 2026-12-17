import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type EntryAddress, type HostEnv, type HostEvidence, type HostManifest, type McpTarget, addEntry, configFile, detectHost, featureStatus, fill, hostEnv, loadHosts, parseConfig, readEntry, removeEntry, resolveLocation, stdioEntry } from '@synaptome/hosts';
import { writeAtomic } from '@synaptome/ownership';
import { type CapabilityRecord, type FetchedFile, type HostAdapter, type HostDetection, type Kind, type TargetOps, LEGACY, PRODUCT, hashFiles, parseFrontmatter, readTree, safeRel, slug } from '@synaptome/core';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
/** JSON with object keys sorted, so equal values compare equal whatever their key order. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canon((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** Marker written into every directory Synaptome creates in a host. Removal refuses to touch a directory without it. */
export const MARKER = PRODUCT.markerFile;
/** A directory installed under the previous product name is still recognised as ours, so it can be verified and removed. */
export function markerPath(target: string): string | null {
  for (const name of [PRODUCT.markerFile, LEGACY.markerFile]) if (fs.existsSync(path.join(target, name))) return path.join(target, name);
  return null;
}

export class AdapterRegistry {
  private map = new Map<string, HostAdapter>();
  register(a: HostAdapter): this {
    this.map.set(a.id, a);
    return this;
  }
  get(id: string): HostAdapter {
    const a = this.map.get(id);
    if (!a) throw new Error(`Unknown host "${id}". Known: ${[...this.map.keys()].join(', ')}`);
    return a;
  }
  list(): HostAdapter[] {
    return [...this.map.values()];
  }
}

function detectBinary(bin: string, home: string): HostDetection {
  const where = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8' });
  const present = where.status === 0;
  return { present: present || fs.existsSync(home), detail: present ? `${bin} found at ${where.stdout.split(/\r?\n/)[0].trim()}` : fs.existsSync(home) ? `${home} exists but ${bin} is not on PATH` : `${bin} not installed`, root: home };
}

/** Skill directory name rules shared by hosts that follow the Agent Skills layout. */
export function skillDirName(cap: { name: string; id: string }): string {
  return slug(cap.name).slice(0, 64) || slug(cap.id).slice(0, 64);
}

/* =====================================================================
 * Directory targets (skills): <root>/skills/<name>/ with a marker file inside.
 * ===================================================================== */

/** Fingerprint of a directory: every file's relative path and bytes (marker included). Null when it does not exist. */
export function treeDigest(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  if (fs.statSync(dir).isFile()) return sha(`\0file\0${sha(fs.readFileSync(dir))}`);
  const parts: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).replace(/\\/g, '/');
      if (e.isSymbolicLink()) parts.push(`${rel}\0link:${fs.readlinkSync(full)}`);
      else if (e.isDirectory()) walk(full);
      else parts.push(`${rel}\0${sha(fs.readFileSync(full))}`);
    }
  };
  walk(dir);
  return sha(parts.join('\n'));
}

const readJsonFile = (file: string): any => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export const dirOps: TargetOps = {
  exists: (t) => fs.existsSync(t),
  owner(t) {
    const mp = markerPath(t);
    return (mp && readJsonFile(mp)?.capabilityId) || null;
  },
  fingerprint: (t) => treeDigest(t),
  payloadHash(t) {
    if (!fs.existsSync(t)) return null;
    const mp = path.basename(markerPath(t) ?? '');
    return hashFiles(readTree(t).filter((f) => f.path !== mp));
  },
  backup(t, dir) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    retryTransient(() => fs.cpSync(t, dir, { recursive: true }));
  },
  restore(dir, t) {
    removeTree(t);
    retryTransient(() => fs.cpSync(dir, t, { recursive: true }));
  },
  discard: (t) => removeTree(t),
};

/**
 * Removes a folder and returns only when it is really gone. On Windows a folder whose files another process has open
 * (a reader, an antivirus scan) is left "delete pending" and still appears to exist for a moment; the next install
 * would then see a half-removed folder (found by the six-process stress test under load). Retries busy files, then
 * waits up to 3 s for the folder to disappear.
 */
/**
 * Repeats a file operation that failed with an error Windows raises transiently while another process (often an
 * antivirus scan) holds a just-written file: EIO, EPERM, EBUSY, EACCES. Up to 5 tries over about 0.75 s; any other
 * error, or the last failure, is thrown unchanged. Seen in the six-process stress test under load.
 */
export function retryTransient<T>(fn: () => T): T {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e: any) {
      if (attempt >= 5 || !['EIO', 'EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      Atomics.wait(wait, 0, 0, 50 * attempt);
    }
  }
}

export function removeTree(t: string) {
  fs.rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (const until = Date.now() + 3000; fs.existsSync(t) && Date.now() < until; ) Atomics.wait(wait, 0, 0, 20);
  if (fs.existsSync(t)) throw new Error(`${t} could not be removed completely (a file in it is still open)`);
}

function writeSkillDir(cap: CapabilityRecord, files: FetchedFile[], target: string, host: string) {
  if (fs.existsSync(target)) throw new Error(`Refusing to write into existing directory: ${target}`);
  fs.mkdirSync(target, { recursive: true });
  for (const f of files) {
    const dest = path.join(target, safeRel(f.path));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.content, 'utf8');
  }
  fs.writeFileSync(path.join(target, MARKER), JSON.stringify({ managedBy: PRODUCT.managedBy, host, capabilityId: cap.id, contentHash: hashFiles(files), source: cap.provenance.url, commit: cap.commit, licence: cap.license.spdx, installedAt: new Date().toISOString() }, null, 2));
}

function verifySkillDir(cap: CapabilityRecord, target: string, expectedHash?: string): { ok: boolean; detail: string } {
  const entry = path.join(target, 'SKILL.md');
  if (!fs.existsSync(entry)) return { ok: false, detail: 'SKILL.md missing after install' };
  const fm = parseFrontmatter(fs.readFileSync(entry, 'utf8')).data;
  if (typeof fm.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(fm.name)) return { ok: false, detail: `front-matter name "${fm.name}" is not a valid skill name (lowercase letters, digits, hyphens; max 64)` };
  if (typeof fm.description !== 'string' || !fm.description.trim()) return { ok: false, detail: 'front-matter description missing' };
  if (fm.description.length > 1024) return { ok: false, detail: `description is ${fm.description.length} characters (limit 1024)` };
  const mp = markerPath(target);
  if (!mp) return { ok: false, detail: 'management marker missing' };
  const files = readTree(target).filter((f) => f.path !== path.basename(mp));
  const marker = JSON.parse(fs.readFileSync(mp, 'utf8'));
  const actual = hashFiles(files);
  if (actual !== (expectedHash ?? marker.contentHash)) return { ok: false, detail: 'installed files do not match the canonical snapshot' };
  return { ok: true, detail: `SKILL.md valid (name "${fm.name}"), ${files.length} file(s) match snapshot ${actual.slice(0, 12)}` };
}

function removeManaged(target: string) {
  if (!fs.existsSync(target)) return;
  if (!markerPath(target)) throw new Error(`Refusing to remove ${target}: it has no Synaptome marker, so it was not installed by Synaptome`);
  removeTree(target);
}

/* =====================================================================
 * Single-file targets (agents, commands): <root>/agents/<name>.md plus a
 * sidecar "<name>.md.synaptome.json". Hosts read only *.md there, so the sidecar is inert.
 * ===================================================================== */

export const sidecarOf = (file: string) => `${file}.${PRODUCT.markerFile.replace(/^\./, '')}`;
const LICENCE_FILE = /^(licen[cs]e|copying|notice)(\.[a-z0-9]+)?$/i;

export const fileOps: TargetOps = {
  exists: (t) => fs.existsSync(t) || fs.existsSync(sidecarOf(t)),
  owner: (t) => readJsonFile(sidecarOf(t))?.capabilityId ?? null,
  fingerprint(t) {
    if (!fileOps.exists(t)) return null;
    const part = (p: string) => (fs.existsSync(p) ? sha(fs.readFileSync(p)) : '-');
    return sha(`file\0${part(t)}\nmarker\0${part(sidecarOf(t))}`);
  },
  payloadHash: () => null,
  backup(t, dir) {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(t)) fs.copyFileSync(t, path.join(dir, 'file'));
    if (fs.existsSync(sidecarOf(t))) fs.copyFileSync(sidecarOf(t), path.join(dir, 'marker'));
  },
  restore(dir, t) {
    fs.mkdirSync(path.dirname(t), { recursive: true });
    for (const [saved, dest] of [[path.join(dir, 'file'), t], [path.join(dir, 'marker'), sidecarOf(t)]]) {
      if (fs.existsSync(saved)) fs.copyFileSync(saved, dest);
      else fs.rmSync(dest, { force: true });
    }
  },
  discard(t) {
    fs.rmSync(t, { force: true });
    fs.rmSync(sidecarOf(t), { force: true });
  },
};

/** The one Markdown file a single-file capability installs as; licence files ride along in the sidecar record. */
function singleEntry(cap: CapabilityRecord, files: FetchedFile[], what: string): { entry: FetchedFile; licences: FetchedFile[] } {
  const md = files.filter((f) => /\.md$/i.test(f.path) && !LICENCE_FILE.test(path.basename(f.path)));
  const entry = files.find((f) => f.path === cap.entryFile) ?? (md.length === 1 ? md[0] : undefined);
  if (!entry) throw new Error(`${what} package has no single Markdown entry file`);
  const others = files.filter((f) => f !== entry);
  const extra = others.filter((f) => !LICENCE_FILE.test(path.basename(f.path)));
  if (extra.length) throw new Error(`${what} installs as one Markdown file, but the package also contains ${extra.map((f) => f.path).join(', ')}`);
  return { entry, licences: others };
}

function writeFileTarget(cap: CapabilityRecord, files: FetchedFile[], target: string, host: string, what: string) {
  if (fileOps.exists(target)) throw new Error(`Refusing to write over existing file: ${target}`);
  const { entry, licences } = singleEntry(cap, files, what);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // The record first: if writing the file fails, the leftover sidecar still says whose it was.
  fs.writeFileSync(sidecarOf(target), JSON.stringify({ managedBy: PRODUCT.managedBy, host, kind: what, capabilityId: cap.id, contentHash: hashFiles(files), entry: entry.path, entrySha256: sha(entry.content), licenceFiles: licences.map((l) => ({ path: l.path, sha256: sha(l.content) })), source: cap.provenance.url, commit: cap.commit, licence: cap.license.spdx, installedAt: new Date().toISOString() }, null, 2));
  fs.writeFileSync(target, entry.content, 'utf8');
}

function verifyFileTarget(cap: CapabilityRecord, target: string, what: 'agent' | 'command'): { ok: boolean; detail: string } {
  if (!fs.existsSync(target)) return { ok: false, detail: `${path.basename(target)} missing after install` };
  const marker = readJsonFile(sidecarOf(target));
  if (!marker) return { ok: false, detail: 'management record missing' };
  if (marker.capabilityId !== cap.id) return { ok: false, detail: `management record names ${marker.capabilityId}, not ${cap.id}` };
  const text = fs.readFileSync(target, 'utf8');
  if (sha(text) !== marker.entrySha256) return { ok: false, detail: 'installed file does not match the canonical snapshot' };
  const fm = parseFrontmatter(text).data;
  if (what === 'agent') {
    // Claude Code skips agent files whose name is missing or invalid, or that have no description.
    if (typeof fm.name !== 'string' || !fm.name.trim()) return { ok: false, detail: 'agent front matter has no name' };
    if (fm.name.length > 256 || fm.name.startsWith('-') || fm.name.includes(':')) return { ok: false, detail: `agent name "${fm.name}" breaks the host's rules (max 256, no leading "-", no ":")` };
    if (typeof fm.description !== 'string' || !fm.description.trim()) return { ok: false, detail: 'agent front matter has no description' };
    return { ok: true, detail: `agent "${fm.name}" valid; file matches snapshot entry ${marker.entrySha256.slice(0, 12)}` };
  }
  return { ok: true, detail: `command /${path.basename(target, '.md')} valid; file matches snapshot entry ${marker.entrySha256.slice(0, 12)}` };
}

function removeFileTarget(target: string) {
  if (!fileOps.exists(target)) return;
  if (!fileOps.owner(target)) throw new Error(`Refusing to remove ${target}: it has no Synaptome record, so it was not installed by Synaptome`);
  fileOps.discard(target);
}

function mdFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mdFiles(full));
    else if (e.isFile() && /\.md$/i.test(e.name)) out.push(full);
  }
  return out;
}

/** Agents are identified by their front-matter name, not their file name: two files with one name means one is ignored. */
function agentPreflight(cap: CapabilityRecord, files: FetchedFile[], target: string): string | null {
  let entry: FetchedFile;
  try {
    entry = singleEntry(cap, files, 'an agent').entry;
  } catch (e: any) {
    return e.message;
  }
  const name = parseFrontmatter(entry.content).data.name;
  if (typeof name !== 'string' || !name.trim()) return 'the agent file has no name in its front matter, so the host would skip it';
  for (const f of mdFiles(path.dirname(target))) {
    if (path.resolve(f) === path.resolve(target)) continue;
    let other: unknown;
    try {
      other = parseFrontmatter(fs.readFileSync(f, 'utf8')).data.name;
    } catch {
      continue;
    }
    if (other === name) return `an agent named "${name}" already exists at ${f}; the host would load only one of them`;
  }
  return null;
}

/** A skill with the same name takes precedence over a command, so the command would never run. */
function commandPreflight(cap: CapabilityRecord, files: FetchedFile[], target: string): string | null {
  try {
    singleEntry(cap, files, 'a command');
  } catch (e: any) {
    return e.message;
  }
  const skill = path.join(path.dirname(path.dirname(target)), 'skills', path.basename(target, '.md'), 'SKILL.md');
  return fs.existsSync(skill) ? `a skill with the same name exists at ${skill}; it would take precedence over this command` : null;
}

/* =====================================================================
 * MCP entries: one entry in the host's own configuration file, in that file's format (target "<file>#<name>"),
 * recorded in the sidecar ledger "<file>.synaptome.json". The text editing, and the check that nothing but the entry
 * changes, are in @synaptome/hosts (config.ts).
 * ===================================================================== */

const splitEntry = (target: string) => {
  const i = target.lastIndexOf('#');
  return { file: target.slice(0, i), name: target.slice(i + 1) };
};
type LedgerEntry = { capabilityId: string; entryHash: string; contentHash: string; source: string; installedAt: string; created?: boolean; /** Written by versions before 0.4; no longer needed. */ before?: string | null };
type Ledger = { managedBy: string; entries: Record<string, LedgerEntry> };
const ledgerOf = (file: string): Ledger => readJsonFile(sidecarOf(file)) ?? { managedBy: PRODUCT.managedBy, entries: {} };
function writeLedger(file: string, l: Ledger) {
  if (!Object.keys(l.entries).length) fs.rmSync(sidecarOf(file), { force: true });
  else writeAtomic(sidecarOf(file), JSON.stringify(l, null, 2));
}
const readText = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

const envName = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * The .mcp.json entry for an MCP registry record. A remote https endpoint is preferred (nothing runs locally);
 * otherwise a pinned npm or PyPI package. Required secrets become ${VARIABLE} references, never values.
 */
export function mcpEntryFor(files: FetchedFile[]): { entry: Record<string, unknown>; needs: string[] } {
  const f = files.find((x) => x.path === 'server.json');
  if (!f) throw new Error('MCP package has no server.json record');
  const s = JSON.parse(f.content);
  const needs: string[] = [];
  const remote = (s.remotes ?? []).find((r: any) => ['streamable-http', 'http', 'sse'].includes(r.type) && /^https:\/\//.test(r.url ?? ''));
  if (remote) {
    const headers: Record<string, string> = {};
    for (const h of remote.headers ?? []) {
      if (!h.isRequired) continue;
      const v = `SYNAPTOME_MCP_${envName(s.name ?? '')}_${envName(h.name)}`;
      headers[h.name] = h.name.toLowerCase() === 'authorization' ? `Bearer \${${v}}` : `\${${v}}`;
      needs.push(v);
    }
    return { entry: { type: remote.type === 'sse' ? 'sse' : 'http', url: remote.url, ...(needs.length ? { headers } : {}) }, needs };
  }
  const pkg = (s.packages ?? []).find((p: any) => p.registryType === 'npm' || p.registryType === 'pypi');
  if (!pkg) throw new Error('the registry record has neither an https endpoint nor an npm or PyPI package Synaptome can configure');
  if (!pkg.version || pkg.version === 'latest' || /[\^~*<>| ]|^x$/i.test(pkg.version)) throw new Error(`package ${pkg.identifier} has no pinned version`);
  if ((pkg.packageArguments ?? []).some((a: any) => a.isRequired)) throw new Error(`package ${pkg.identifier} needs arguments Synaptome cannot fill in safely`);
  const env: Record<string, string> = {};
  for (const v of pkg.environmentVariables ?? []) {
    if (!v.isRequired) continue;
    env[v.name] = `\${${v.name}}`;
    needs.push(v.name);
  }
  const launch = pkg.registryType === 'npm' ? { command: 'npx', args: ['-y', `${pkg.identifier}@${pkg.version}`] } : { command: 'uvx', args: [`${pkg.identifier}==${pkg.version}`] };
  return { entry: { type: 'stdio', ...launch, ...(needs.length ? { env } : {}) }, needs };
}

/** Where a host keeps its MCP entries, and how one is written there. */
export interface McpPlace extends Omit<EntryAddress, 'name'> { shape: (e: { entry: Record<string, any>; needs: string[] }, name: string) => Record<string, unknown> }
export const CLAUDE_MCP: McpPlace = { format: 'json', key: ['mcpServers'], shape: (e) => e.entry };

/** The entry in another host's shape. Secrets stay references; a host without a way to refer to one is refused. */
export function shapeFor(t: McpTarget): McpPlace['shape'] {
  return ({ entry, needs }, name) => {
    if (needs.length && !t.envRef) throw new Error(`the server needs ${needs.join(', ')}, and this host documents no way to refer to an environment variable; Synaptome does not write secrets into files`);
    const ref = <T,>(v: T): T => JSON.parse(JSON.stringify(v ?? null).replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, n) => t.envRef!.replace('NAME', n))) ?? undefined;
    if (entry.url) {
      if (!t.remote) throw new Error('this host has no remote MCP servers');
      return fill(t.remote, { url: entry.url, headers: ref(entry.headers), name });
    }
    return stdioEntry(t, name, { command: entry.command, args: entry.args ?? [], env: ref(entry.env) });
  };
}

export function mcpOpsFor(place: McpPlace): TargetOps & { write(cap: CapabilityRecord, files: FetchedFile[], target: string): void; verify(cap: CapabilityRecord, target: string): { ok: boolean; detail: string }; remove(target: string, checkOwner: boolean): void } {
  const address = (name: string): EntryAddress => ({ format: place.format, key: place.key, name });
  const entryIn = (text: string | null, name: string, file: string) => (text == null ? undefined : readEntry(text, address(name), file));
  function remove(target: string, checkOwner: boolean) {
    const { file, name } = splitEntry(target);
    const ledger = ledgerOf(file);
    const rec = ledger.entries[name];
    if (checkOwner && !rec) throw new Error(`Refusing to remove "${name}" from ${file}: Synaptome did not add it`);
    const text = readText(file);
    if (text != null) {
      const next = removeEntry(text, address(name), file);
      const empty = !Object.keys(parseConfig(next, place.format, file)).length;
      if (empty && (rec?.created || rec?.before === null)) fs.rmSync(file, { force: true });
      else if (next !== text) writeAtomic(file, next);
    }
    if (rec) {
      delete ledger.entries[name];
      writeLedger(file, ledger);
    }
  }
  const ops: TargetOps = {
    exists(t) {
      const { file, name } = splitEntry(t);
      try {
        return entryIn(readText(file), name, file) !== undefined || !!ledgerOf(file).entries[name];
      } catch {
        return true; // an unreadable file is not free to write into
      }
    },
    owner(t) {
      const { file, name } = splitEntry(t);
      return ledgerOf(file).entries[name]?.capabilityId ?? null;
    },
    fingerprint(t) {
      if (!ops.exists(t)) return null;
      const { file, name } = splitEntry(t);
      let entry: unknown = null;
      try {
        entry = entryIn(readText(file), name, file) ?? null;
      } catch {
        entry = 'unreadable';
      }
      return sha(canon({ entry, record: ledgerOf(file).entries[name] ?? null }));
    },
    payloadHash: () => null,
    backup(t, dir) {
      const { file, name } = splitEntry(t);
      fs.mkdirSync(dir, { recursive: true });
      const text = readText(file);
      fs.writeFileSync(path.join(dir, 'entry.json'), JSON.stringify({ entry: entryIn(text, name, file) ?? null, record: ledgerOf(file).entries[name] ?? null }, null, 2));
      if (text != null) fs.writeFileSync(path.join(dir, 'config'), text, { mode: 0o600 });
    },
    restore(dir, t) {
      const { file, name } = splitEntry(t);
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'entry.json'), 'utf8'));
      const savedText = readText(path.join(dir, 'config'));
      const text = readText(file);
      // Only this entry goes back; whatever else changed in the file since stays. If nothing did, the bytes are the same.
      let next = text == null ? null : removeEntry(text, address(name), file);
      if (saved.entry !== null) next = addEntry(next ?? '', address(name), saved.entry, file);
      const same = canon(next == null ? {} : parseConfig(next, place.format, file)) === canon(savedText == null ? {} : parseConfig(savedText, place.format, file));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (same && savedText == null) fs.rmSync(file, { force: true });
      else if (same || next != null) writeAtomic(file, same ? savedText! : next!);
      const ledger = ledgerOf(file);
      if (saved.record) ledger.entries[name] = saved.record;
      else delete ledger.entries[name];
      writeLedger(file, ledger);
    },
    discard: (t) => remove(t, false),
  };
  return {
    ...ops,
    remove,
    write(cap, files, target) {
      const { file, name } = splitEntry(target);
      const entry = place.shape(mcpEntryFor(files), name);
      const text = readText(file);
      const ledger = ledgerOf(file);
      if (entryIn(text, name, file) !== undefined) throw new Error(`Refusing to replace the existing "${name}" entry in ${file}`);
      if (ledger.entries[name]) throw new Error(`A record for "${name}" already exists in ${sidecarOf(file)}`);
      const next = addEntry(text ?? '', address(name), entry, file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // The record first: a failure halfway then still says whose the entry is.
      ledger.entries[name] = { capabilityId: cap.id, entryHash: sha(canon(entry)), contentHash: hashFiles(files), source: cap.provenance.url, installedAt: new Date().toISOString(), ...(text == null ? { created: true } : {}) };
      writeLedger(file, ledger);
      writeAtomic(file, next);
    },
    verify(cap, target) {
      const { file, name } = splitEntry(target);
      let entry: any;
      try {
        entry = entryIn(readText(file), name, file);
      } catch (e: any) {
        return { ok: false, detail: e.message };
      }
      if (!entry) return { ok: false, detail: `no "${name}" entry under ${place.key.join('.')} in ${file}` };
      const rec = ledgerOf(file).entries[name];
      if (!rec || rec.capabilityId !== cap.id) return { ok: false, detail: 'management record missing or names another capability' };
      if (sha(canon(entry)) !== rec.entryHash) return { ok: false, detail: 'entry differs from what Synaptome wrote' };
      const url = entry.url ?? entry.httpUrl ?? entry.serverUrl ?? entry.uri;
      if (url && !/^https:\/\//.test(url)) return { ok: false, detail: 'remote entry without an https url' };
      const what = url ?? [entry.command ?? entry.cmd, ...(entry.args ?? [])].flat().join(' ');
      return { ok: true, detail: `"${name}" in ${path.basename(file)}: ${what}; the host asks the user before it first starts a project server` };
    },
  };
}
export const mcpOps = mcpOpsFor(CLAUDE_MCP);

function mcpPreflight(place: McpPlace, files: FetchedFile[], target: string): string | null {
  try {
    const { file, name } = splitEntry(target);
    place.shape(mcpEntryFor(files), name);
    const text = readText(file);
    if (text != null) parseConfig(text, place.format, file);
    return null;
  } catch (e: any) {
    return e.message;
  }
}

/* =====================================================================
 * Dispatch by target shape.
 * ===================================================================== */

type Shape = 'dir' | 'file' | 'mcp';
const shapeOf = (t: string): Shape => (path.basename(t).includes('#') ? 'mcp' : /\.md$/i.test(t) ? 'file' : 'dir');
/** Target operations chosen by the shape of the target path. */
export function targetOpsFor(mcp: TargetOps): TargetOps {
  const ops: Record<Shape, TargetOps> = { dir: dirOps, file: fileOps, mcp };
  return {
    exists: (t) => ops[shapeOf(t)].exists(t),
    owner: (t) => ops[shapeOf(t)].owner(t),
    fingerprint: (t) => ops[shapeOf(t)].fingerprint(t),
    payloadHash: (t) => ops[shapeOf(t)].payloadHash(t),
    backup: (t, d) => ops[shapeOf(t)].backup(t, d),
    restore: (d, t) => ops[shapeOf(t)].restore(d, t),
    discard: (t) => ops[shapeOf(t)].discard(t),
  };
}
export const targetOps: TargetOps = targetOpsFor(mcpOps);
const fileKind = (k: string): 'agent' | 'command' => (k === 'prompt' ? 'command' : 'agent');

/**
 * Claude Code. Documented locations (checked 2026-11-12 against code.claude.com/docs):
 * skills ~/.claude/skills/<name>/SKILL.md; subagents ~/.claude/agents/*.md (identity = front-matter name);
 * commands ~/.claude/commands/<name>.md (older format; a skill of the same name wins);
 * MCP servers: project scope <project>/.mcp.json "mcpServers" (user scope lives in ~/.claude.json, which Synaptome never edits).
 */
export function claudeCodeAdapter(opts: { claudeRoot?: string; projectRoot?: string } = {}): HostAdapter {
  const root = opts.claudeRoot ?? path.join(os.homedir(), '.claude');
  return {
    id: 'claude-code',
    title: 'Claude Code',
    status: 'PARTIALLY_VERIFIED',
    statusEvidence: 'skills: install, verification, removal and rollback exercised once against the real ~/.claude/skills, then the full install matrix in sandbox hosts; agents, commands and project MCP entries: install matrix in sandbox hosts only, layouts checked against the documentation, not yet loaded by a running host',
    supportedKinds: ['skill', 'agent', 'subagent', 'prompt', 'mcp-server'],
    detect: () => detectBinary('claude', root),
    targetFor(cap, scope, sandboxRoot) {
      const base = scope === 'real' ? root : path.join(sandboxRoot, 'claude-code');
      const n = skillDirName(cap);
      if (cap.kind === 'skill') return path.join(base, 'skills', n);
      if (cap.kind === 'agent' || cap.kind === 'subagent') return path.join(base, 'agents', `${n}.md`);
      if (cap.kind === 'prompt') return path.join(base, 'commands', `${n}.md`);
      if (cap.kind === 'mcp-server') {
        if (scope === 'real' && !opts.projectRoot) throw new Error('MCP servers are installed only into a project (.mcp.json); name the project with hosts.claudeProject or --project');
        return `${path.join(scope === 'real' ? opts.projectRoot! : path.join(base, 'project'), '.mcp.json')}#${n}`;
      }
      throw new Error(`Claude Code adapter cannot place kind "${cap.kind}"`);
    },
    materialize(cap, files, target) {
      const shape = shapeOf(target);
      if (shape === 'dir') writeSkillDir(cap, files, target, 'claude-code');
      else if (shape === 'file') writeFileTarget(cap, files, target, 'claude-code', fileKind(cap.kind));
      else mcpOps.write(cap, files, target);
    },
    verify(cap, target) {
      const shape = shapeOf(target);
      return shape === 'dir' ? verifySkillDir(cap, target) : shape === 'file' ? verifyFileTarget(cap, target, fileKind(cap.kind)) : mcpOps.verify(cap, target);
    },
    remove(target) {
      const shape = shapeOf(target);
      if (shape === 'dir') removeManaged(target);
      else if (shape === 'file') removeFileTarget(target);
      else mcpOps.remove(target, true);
    },
    ops: targetOps,
    preflight(cap, files, target) {
      const shape = shapeOf(target);
      if (shape === 'mcp') return mcpPreflight(CLAUDE_MCP, files, target);
      if (shape === 'file') return fileKind(cap.kind) === 'agent' ? agentPreflight(cap, files, target) : commandPreflight(cap, files, target);
      return null;
    },
  };
}

/**
 * Any other host, from its manifest (@synaptome/hosts): skills as folders, agents as single Markdown files where the
 * host uses that format, MCP servers as entries in its own file and shape. A real install goes to the user's own
 * folders, except MCP servers, which go into a project where the host has a project file.
 */
export function manifestAdapter(m: HostManifest, records: HostEvidence[], opts: { projectRoot?: string; env?: HostEnv } = {}): HostAdapter {
  const env = opts.env ?? hostEnv(opts.projectRoot);
  const level = (f: 'skills' | 'mcp') => featureStatus(m, f, records);
  const proven = ['end-to-end verified', 'native verified'].includes(level('skills').level) || ['end-to-end verified', 'native verified'].includes(level('mcp').level);
  const agents = m.agents?.user?.format === 'markdown' || m.agents?.project?.format === 'markdown';
  const mcpTarget = m.mcp?.project ?? m.mcp?.user;
  const place: McpPlace | null = mcpTarget ? { format: mcpTarget.format, key: mcpTarget.key, shape: shapeFor(mcpTarget) } : null;
  const mcp = place ? mcpOpsFor(place) : null;
  const ops = targetOpsFor(mcp ?? mcpOps);
  const kinds: Kind[] = [...(m.skills ? (['skill'] as Kind[]) : []), ...(agents ? (['agent', 'subagent'] as Kind[]) : []), ...(mcp ? (['mcp-server'] as Kind[]) : [])];
  const need = (p: string | null, what: string) => {
    if (!p) throw new Error(`${m.title} has no ${what} on this system`);
    return p;
  };
  return {
    id: m.id,
    title: m.title,
    status: proven ? 'PARTIALLY_VERIFIED' : 'EXPERIMENTAL',
    statusEvidence: `skills: ${level('skills').level}${level('skills').version ? ` (${level('skills').version})` : ''}; MCP: ${level('mcp').level}${level('mcp').version ? ` (${level('mcp').version})` : ''}`,
    supportedKinds: kinds,
    detect: () => {
      const d = detectHost(m, env);
      return { present: d.present, detail: d.program ? `found at ${d.program}` : d.folder ? `${d.folder} exists, but its program is not on PATH` : 'not installed', root: d.folder ?? undefined };
    },
    targetFor(cap, scope, sandboxRoot) {
      const n = skillDirName(cap);
      const staged = scope === 'sandbox';
      const base = path.join(sandboxRoot, m.id);
      if (cap.kind === 'skill' && m.skills) return path.join(staged ? path.join(base, 'skills') : need(resolveLocation(m, (m.skills.user ?? m.skills.project)!.dir, env), 'skills folder'), n);
      if ((cap.kind === 'agent' || cap.kind === 'subagent') && agents) return path.join(staged ? path.join(base, 'agents') : need(resolveLocation(m, (m.agents!.user ?? m.agents!.project)!.dir, env), 'agents folder'), `${n}.md`);
      if (cap.kind === 'mcp-server' && mcpTarget) {
        if (!staged && m.mcp?.project && !opts.projectRoot) throw new Error(`MCP servers for ${m.title} are installed into a project; name it with --project`);
        return `${staged ? path.join(base, `mcp.${mcpTarget.format}`) : need(configFile(m, mcpTarget, env), 'MCP configuration file')}#${n}`;
      }
      throw new Error(`Synaptome cannot place a ${cap.kind} in ${m.title}`);
    },
    materialize(cap, files, target) {
      const shape = shapeOf(target);
      if (shape === 'dir') writeSkillDir(cap, files, target, m.id);
      else if (shape === 'file') writeFileTarget(cap, files, target, m.id, fileKind(cap.kind));
      else mcp!.write(cap, files, target);
    },
    verify(cap, target) {
      const shape = shapeOf(target);
      return shape === 'dir' ? verifySkillDir(cap, target) : shape === 'file' ? verifyFileTarget(cap, target, fileKind(cap.kind)) : mcp!.verify(cap, target);
    },
    remove(target) {
      const shape = shapeOf(target);
      if (shape === 'dir') removeManaged(target);
      else if (shape === 'file') removeFileTarget(target);
      else mcp!.remove(target, true);
    },
    ops,
    preflight(cap, files, target) {
      const shape = shapeOf(target);
      if (shape === 'mcp') return mcpPreflight(place!, files, target);
      if (shape === 'file') return agentPreflight(cap, files, target);
      // The same skill in two folders the host reads is listed twice, or one hides the other.
      for (const a of m.skills?.user?.alsoReads ?? []) {
        const p = resolveLocation(m, a, env);
        if (p && !target.startsWith(p) && path.dirname(target) === resolveLocation(m, m.skills!.user!.dir, env) && fs.existsSync(path.join(p, path.basename(target), 'SKILL.md'))) return `${m.title} also reads ${p}, which already has a skill "${path.basename(target)}"`;
      }
      return null;
    },
  };
}

/** Hosts that cannot be installed into: discontinued, or without a place for any capability Synaptome manages. */
export function unsupportedHosts(home?: string) {
  return loadHosts(home).hosts.filter((m) => m.lifecycle === 'discontinued' || (!m.skills && !m.mcp)).map((m) => ({ id: m.id, title: m.title, status: 'UNSUPPORTED' as const, reason: m.note ?? 'no skills and no MCP servers' }));
}

export function buildAdapterRegistry(opts: { claudeRoot?: string; projectRoot?: string; home?: string } = {}): AdapterRegistry {
  const r = new AdapterRegistry().register(claudeCodeAdapter(opts));
  const c = loadHosts(opts.home);
  for (const m of c.hosts) if (m.id !== 'claude-code' && m.lifecycle !== 'discontinued' && (m.skills || m.mcp)) r.register(manifestAdapter(m, c.evidence, { projectRoot: opts.projectRoot }));
  return r;
}
