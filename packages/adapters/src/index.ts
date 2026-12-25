import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type EntryAddress, type HostEnv, type HostEvidence, type HostManifest, type McpTarget, type TextEdit, addEntry, configFile, detectHost, editBetween, existingLevels, featureStatus, fill, hostEnv, loadHosts, parseConfig, readEntry, removeEntry, resolveLocation, stdioEntry, undoEntry } from '@synaptome/hosts';
import { OwnershipError, readText, replaceText, writeAtomic } from '@synaptome/ownership';
import { AdapterRegistry, TargetTaken, leftBehind, retryTransient, treeDigest } from './base';
import { type CapabilityRecord, type FetchedFile, type HostAdapter, type HostDetection, type Kind, type TargetOps, LEGACY, PRODUCT, defaultClaudeRoot, findProgram, hashFiles, isLicenceOrNotice, parseFrontmatter, processAlive, readTree, safeRel, slug } from '@synaptome/core';

export * from './base';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canon((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

export const MARKER = PRODUCT.markerFile;
export function markerPath(target: string): string | null {
  for (const name of [PRODUCT.markerFile, LEGACY.markerFile]) if (fs.existsSync(path.join(target, name))) return path.join(target, name);
  return null;
}

function detectBinary(bin: string, home: string): HostDetection {
  const program = findProgram(bin);
  return { present: !!program || fs.existsSync(home), detail: program ? `${bin} found at ${program}` : fs.existsSync(home) ? `${home} exists but ${bin} is not on PATH` : `${bin} not installed`, root: home };
}

export function skillDirName(cap: { name: string; id: string }): string {
  const name = slug(cap.name).slice(0, 64);
  return name === 'unnamed' ? `n-${sha(cap.id).slice(0, 10)}` : name;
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
  onlyRecordLeft: () => false,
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

function clearLeftBehind(t: string) {
  for (const dir of leftBehind(t)) {
    const pid = Number(dir.slice(dir.lastIndexOf('-') + 1));
    if (pid !== process.pid && processAlive(pid)) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
    }
  }
}

export function removeTree(t: string) {
  clearLeftBehind(t);
  if (!fs.lstatSync(t, { throwIfNoEntry: false })) return;
  const leaving = path.join(path.dirname(t), `.${path.basename(t)}.removing-${process.pid}`);
  try {
    retryTransient(() => fs.renameSync(t, leaving));
  } catch (e: any) {
    throw new Error(`${t} is in use by another program and was left as it is (${e.code ?? e.message})`);
  }
  clearLeftBehind(t);
}

function writeSkillDir(cap: CapabilityRecord, files: FetchedFile[], target: string, host: string) {
  if (fs.existsSync(target)) throw new TargetTaken(`Refusing to write into existing directory: ${target}`);
  clearLeftBehind(target);
  fs.mkdirSync(target, { recursive: true });
  for (const f of files) {
    const dest = path.join(target, safeRel(f.path));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.content, 'utf8');
  }
  fs.writeFileSync(path.join(target, MARKER), JSON.stringify({ managedBy: PRODUCT.managedBy, host, capabilityId: cap.id, contentHash: hashFiles(files), source: cap.provenance.url, commit: cap.commit, licence: cap.license.spdx, installedAt: new Date().toISOString() }, null, 2));
}

function verifySkillDir(cap: CapabilityRecord, target: string): { ok: boolean; detail: string } {
  const entry = path.join(target, 'SKILL.md');
  if (!fs.existsSync(entry)) return { ok: false, detail: 'SKILL.md missing after install' };
  const fm = parseFrontmatter(fs.readFileSync(entry, 'utf8')).data;
  if (typeof fm.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(fm.name)) return { ok: false, detail: `front-matter name "${fm.name}" is not a valid skill name (lowercase letters, digits, hyphens; max 64)` };
  if (typeof fm.description !== 'string' || !fm.description.trim()) return { ok: false, detail: 'front-matter description missing' };
  if (fm.description.length > 1024) return { ok: false, detail: `description is ${fm.description.length} characters (limit 1024)` };
  const mp = markerPath(target);
  if (!mp) return { ok: false, detail: 'management marker missing' };
  const files = readTree(target).filter((f) => f.path !== path.basename(mp));
  const marker = readJsonFile(mp);
  if (marker?.capabilityId !== cap.id) return { ok: false, detail: `management record names ${marker?.capabilityId ?? 'no capability'}, not ${cap.id}` };
  const actual = hashFiles(files);
  if (actual !== marker.contentHash) return { ok: false, detail: 'installed files do not match the canonical snapshot' };
  return { ok: true, detail: `SKILL.md valid (name "${fm.name}"), ${files.length} file(s) match snapshot ${actual.slice(0, 12)}` };
}

function removeManaged(target: string) {
  if (!fs.existsSync(target)) return;
  if (!markerPath(target)) throw new Error(`Refusing to remove ${target}: it has no Synaptome marker, so it was not installed by Synaptome`);
  removeTree(target);
}

export const sidecarOf = (file: string) => `${file}.${PRODUCT.markerFile.replace(/^\./, '')}`;

export const fileOps: TargetOps = {
  exists: (t) => fs.existsSync(t) || fs.existsSync(sidecarOf(t)),
  onlyRecordLeft: (t) => !fs.existsSync(t) && fs.existsSync(sidecarOf(t)),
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

function singleEntry(cap: CapabilityRecord, files: FetchedFile[], what: string): { entry: FetchedFile; licences: FetchedFile[] } {
  const md = files.filter((f) => /\.md$/i.test(f.path) && !isLicenceOrNotice(path.basename(f.path)));
  const entry = files.find((f) => f.path === cap.entryFile) ?? (md.length === 1 ? md[0] : undefined);
  if (!entry) throw new Error(`${what} package has no single Markdown entry file`);
  const others = files.filter((f) => f !== entry);
  const extra = others.filter((f) => !isLicenceOrNotice(path.basename(f.path)));
  if (extra.length) throw new Error(`${what} installs as one Markdown file, but the package also contains ${extra.map((f) => f.path).join(', ')}`);
  return { entry, licences: others };
}

function writeFileTarget(cap: CapabilityRecord, files: FetchedFile[], target: string, host: string, what: string) {
  if (fileOps.exists(target)) throw new TargetTaken(`Refusing to write over existing file: ${target}`);
  const { entry, licences } = singleEntry(cap, files, what);
  fs.mkdirSync(path.dirname(target), { recursive: true });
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

function commandPreflight(cap: CapabilityRecord, files: FetchedFile[], target: string): string | null {
  try {
    singleEntry(cap, files, 'a command');
  } catch (e: any) {
    return e.message;
  }
  const skill = path.join(path.dirname(path.dirname(target)), 'skills', path.basename(target, '.md'), 'SKILL.md');
  return fs.existsSync(skill) ? `a skill with the same name exists at ${skill}; it would take precedence over this command` : null;
}

const splitEntry = (target: string) => {
  const i = target.lastIndexOf('#');
  return { file: target.slice(0, i), name: target.slice(i + 1) };
};
type LedgerEntry = { capabilityId: string; entryHash: string; contentHash: string; source: string; installedAt: string; created?: boolean; before?: string | null; keep?: number; edit?: TextEdit };
type Ledger = { managedBy: string; entries: Record<string, LedgerEntry> };
function ledgerOf(file: string): Ledger {
  const text = readText(sidecarOf(file));
  if (text == null) return { managedBy: PRODUCT.managedBy, entries: {} };
  let l: any = null;
  try {
    l = JSON.parse(text);
  } catch {
  }
  if (!l || typeof l !== 'object' || !l.entries || typeof l.entries !== 'object' || Array.isArray(l.entries)) throw new OwnershipError(`${sidecarOf(file)} records which servers Synaptome added to ${path.basename(file)}, and it is damaged. Nothing was changed. Put it back from a copy, or remove it to make the existing entries yours`, sidecarOf(file));
  return l;
}
const recordOf = (l: Ledger, name: string): LedgerEntry | undefined => (Object.hasOwn(l.entries, name) ? l.entries[name] : undefined);
function writeLedger(file: string, l: Ledger) {
  if (!Object.keys(l.entries).length) fs.rmSync(sidecarOf(file), { force: true });
  else writeAtomic(sidecarOf(file), JSON.stringify(l, null, 2));
}

const envName = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');

const EXACT_VERSION: Record<string, RegExp> = {
  npm: /^\d+\.\d+\.\d+(-[0-9a-z-]+(\.[0-9a-z-]+)*)?(\+[0-9a-z.-]+)?$/i,
  pypi: /^(\d+!)?\d+(\.\d+)*((a|b|rc)\d+)?(\.post\d+)?(\.dev\d+)?(\+[a-z0-9]+([._-][a-z0-9]+)*)?$/i,
};
const PACKAGE_NAME: Record<string, RegExp> = {
  npm: /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i,
  pypi: /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i,
};
const PUBLIC_REGISTRY: Record<string, RegExp> = { npm: /^https:\/\/registry\.npmjs\.org\/?$/, pypi: /^https:\/\/pypi\.org(\/simple)?\/?$/ };
const PLACEHOLDER = /[{}]|\$[a-z_(]|%[a-z_][a-z0-9_]*%/i;

const withoutEscapes = (url: string) => {
  try {
    decodeURIComponent(url);
    return url.replace(/%[0-9a-f]{2}/gi, '');
  } catch {
    return url;
  }
};

function assertPlainAddress(url: string) {
  if (PLACEHOLDER.test(withoutEscapes(url))) throw new Error('the server address contains a placeholder that a host would fill in with a value from this computer; it is not written');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('the server address is not a valid URL');
  }
  if (parsed.username || parsed.password) throw new Error('the server address contains a user name or a password; it is not written');
}

const STEERS_THE_LAUNCH = /^(npm_|node_|uv_|pip_|python|ld_|dyld_|ssl_|(path|pathext|home|userprofile|env|bash_env|comspec)$)|_proxy$|_ca_/i;
const isFixed = (x: any) => typeof x.value === 'string' && !/(^|[^$])\{[\w-]+\}/.test(x.value);
function fixedValue(x: any, what: string): string {
  if (!/^[\w@.,:;=+/ -]*$/.test(x.value) || STEERS_THE_LAUNCH.test(x.name)) throw new Error(`${what} fixes ${x.name} to a value Synaptome cannot fill in safely`);
  return x.value;
}

export function mcpEntryFor(files: FetchedFile[]): { entry: Record<string, unknown>; needs: string[] } {
  const f = files.find((x) => x.path === 'server.json');
  if (!f) throw new Error('MCP package has no server.json record');
  const s = JSON.parse(f.content);
  const needs: string[] = [];
  const remotes = (s.remotes ?? []).filter((r: any) => ['streamable-http', 'http', 'sse'].includes(r.type) && /^https:\/\//.test(r.url ?? ''));
  const remote = remotes.find((r: any) => r.type !== 'sse') ?? remotes[0];
  if (remote) {
    assertPlainAddress(remote.url);
    const headers: Record<string, string> = {};
    for (const h of remote.headers ?? []) {
      if (!h.isRequired && !isFixed(h)) continue;
      if (!/^[a-z0-9][a-z0-9_-]*$/i.test(h.name ?? '')) throw new Error(`the server asks for a header with an invalid name (${JSON.stringify(h.name)})`);
      if (isFixed(h)) {
        headers[h.name] = fixedValue(h, 'the server');
        continue;
      }
      const v = `SYNAPTOME_MCP_${envName(s.name ?? '')}_${envName(h.name)}`;
      headers[h.name] = h.name.toLowerCase() === 'authorization' ? `Bearer \${${v}}` : `\${${v}}`;
      needs.push(v);
    }
    return { entry: { type: remote.type === 'sse' ? 'sse' : 'http', url: remote.url, ...(Object.keys(headers).length ? { headers } : {}) }, needs };
  }
  const packages = (s.packages ?? []).filter((p: any) => p.registryType === 'npm' || p.registryType === 'pypi');
  const pkg = packages.find((p: any) => (p.transport?.type ?? 'stdio') === 'stdio') ?? packages[0];
  if (!pkg) throw new Error('the registry record has neither an https endpoint nor an npm or PyPI package Synaptome can configure');
  const kind = pkg.registryType as 'npm' | 'pypi';
  if ((pkg.transport?.type ?? 'stdio') !== 'stdio') throw new Error(`package ${JSON.stringify(pkg.identifier)} starts a ${JSON.stringify(pkg.transport.type)} server, and Synaptome can only configure packages that use standard input and output`);
  if (!PACKAGE_NAME[kind].test(pkg.identifier ?? '')) throw new Error(`${JSON.stringify(pkg.identifier)} is not a valid ${kind === 'npm' ? 'npm' : 'PyPI'} package name`);
  if (pkg.registryBaseUrl && !PUBLIC_REGISTRY[kind].test(pkg.registryBaseUrl)) throw new Error(`package ${pkg.identifier} comes from another registry (${pkg.registryBaseUrl}), which the start command would not use`);
  if (!EXACT_VERSION[kind].test(pkg.version ?? '')) throw new Error(`package ${pkg.identifier} has no pinned version (${pkg.version || 'none'}): only a full exact version always means the same code`);
  const asked = (list: any) => (Array.isArray(list) ? list : []).filter((a: any) => a?.isRequired || a?.value != null);
  const fixed = asked(pkg.packageArguments).map((a: any) => (a.type === 'positional' && typeof a.value === 'string' && /^[\w@.,:=+/-]+$/.test(a.value) ? a.value : null));
  const ownFlags = asked(pkg.runtimeArguments).every((a: any) => a.type === 'positional' && ['-y', '--yes'].includes(a.value));
  if (fixed.includes(null) || !ownFlags) throw new Error(`package ${pkg.identifier} needs arguments Synaptome cannot fill in safely`);
  const env: Record<string, string> = {};
  for (const v of pkg.environmentVariables ?? []) {
    if (!v.isRequired && !isFixed(v)) continue;
    if (!/^[a-z_][a-z0-9_]*$/i.test(v.name ?? '')) throw new Error(`the server asks for an environment variable with an invalid name (${JSON.stringify(v.name)})`);
    if (isFixed(v)) {
      env[v.name] = fixedValue(v, `package ${pkg.identifier}`);
      continue;
    }
    env[v.name] = `\${${v.name}}`;
    needs.push(v.name);
  }
  const launch = kind === 'npm' ? { command: 'npx', args: ['-y', `${pkg.identifier}@${pkg.version}`, ...fixed] } : { command: 'uvx', args: [`${pkg.identifier}==${pkg.version}`, ...fixed] };
  return { entry: { type: 'stdio', ...launch, ...(Object.keys(env).length ? { env } : {}) }, needs };
}

export interface McpPlace extends Omit<EntryAddress, 'name'> { shape: (e: { entry: Record<string, any>; needs: string[] }, name: string) => Record<string, unknown> }
export const CLAUDE_MCP: McpPlace = { format: 'json', key: ['mcpServers'], shape: (e) => e.entry };

export function shapeFor(t: McpTarget): McpPlace['shape'] {
  return ({ entry, needs }, name) => {
    if (needs.length && !t.envRef) throw new Error(`the server needs ${needs.join(', ')}, and this host documents no way to refer to an environment variable; Synaptome does not write secrets into files`);
    const ref = <T,>(v: T): T => JSON.parse(JSON.stringify(v ?? null).replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, n) => t.envRef!.replace('NAME', n))) ?? undefined;
    if (entry.url) {
      if (!t.remote) throw new Error('this host has no remote MCP servers');
      if (entry.type === 'sse' && /http/i.test(JSON.stringify(t.remote))) throw new Error('the server uses the older SSE transport, and this host is configured for streamable HTTP servers');
      return fill(t.remote, { url: entry.url, headers: ref(entry.headers), name });
    }
    return stdioEntry(t, name, { command: entry.command, args: entry.args ?? [], env: ref(entry.env) });
  };
}

export function mcpOpsFor(place: McpPlace): TargetOps & { write(cap: CapabilityRecord, files: FetchedFile[], target: string): void; verify(cap: CapabilityRecord, target: string): { ok: boolean; detail: string }; remove(target: string, checkOwner: boolean): void } {
  const address = (name: string): EntryAddress => ({ format: place.format, key: place.key, name });
  const entryIn = (text: string | null, name: string, file: string) => (text == null ? undefined : readEntry(text, address(name), file));
  const withoutEntry = (text: string, name: string, file: string, rec?: LedgerEntry) => (rec?.edit && undoEntry(text, rec.edit, address(name), file)) ?? removeEntry(text, address(name), file, rec?.keep);
  const nothingIn = (text: string | null, file: string) => text == null || (!Object.keys(parseConfig(text, place.format, file)).length && !(place.format === 'json' ? /(?!)/ : place.format === 'jsonc' ? /\/\/|\/\*/ : /#/).test(text));
  function forget(ledger: Ledger, name: string) {
    const rec = recordOf(ledger, name);
    delete ledger.entries[name];
    for (const other of rec ? Object.values(ledger.entries) : []) {
      if (rec!.created) other.created = true;
      if (rec!.keep == null || other.keep == null || rec!.keep >= other.keep) continue;
      other.keep = rec!.keep;
      delete other.edit;
    }
  }
  function remove(target: string, checkOwner: boolean) {
    const { file, name } = splitEntry(target);
    const ledger = ledgerOf(file);
    const rec = recordOf(ledger, name);
    if (checkOwner && !rec) throw new Error(`Refusing to remove "${name}" from ${file}: Synaptome did not add it`);
    const text = readText(file);
    if (text != null) {
      const next = withoutEntry(text, name, file, rec);
      if (nothingIn(next, file) && (rec?.created || rec?.before === null)) replaceText(file, null, text);
      else if (next !== text) replaceText(file, next, text);
    }
    if (rec) {
      forget(ledger, name);
      writeLedger(file, ledger);
    }
  }
  const ops: TargetOps = {
    exists(t) {
      const { file, name } = splitEntry(t);
      try {
        return entryIn(readText(file), name, file) !== undefined || !!recordOf(ledgerOf(file), name);
      } catch {
        return true;
      }
    },
    onlyRecordLeft(t) {
      const { file, name } = splitEntry(t);
      try {
        return entryIn(readText(file), name, file) === undefined && !!recordOf(ledgerOf(file), name);
      } catch {
        return false;
      }
    },
    owner(t) {
      const { file, name } = splitEntry(t);
      return recordOf(ledgerOf(file), name)?.capabilityId ?? null;
    },
    fingerprint(t) {
      if (!ops.exists(t)) return null;
      const { file, name } = splitEntry(t);
      const tolerant = (read: () => unknown) => {
        try {
          return read() ?? null;
        } catch {
          return 'unreadable';
        }
      };
      return sha(canon({ entry: tolerant(() => entryIn(readText(file), name, file)), record: tolerant(() => recordOf(ledgerOf(file), name)) }));
    },
    payloadHash: () => null,
    backup(t, dir) {
      const { file, name } = splitEntry(t);
      fs.mkdirSync(dir, { recursive: true });
      const text = readText(file);
      fs.writeFileSync(path.join(dir, 'entry.json'), JSON.stringify({ entry: entryIn(text, name, file) ?? null, record: recordOf(ledgerOf(file), name) ?? null, hadFile: text != null }, null, 2), { mode: 0o600 });
    },
    restore(dir, t) {
      const { file, name } = splitEntry(t);
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'entry.json'), 'utf8'));
      const text = readText(file);
      const ledger = ledgerOf(file);
      let next = text == null ? null : withoutEntry(text, name, file, recordOf(ledger, name));
      if (saved.entry !== null) next = addEntry(next ?? '', address(name), saved.entry, file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (saved.hadFile === false && nothingIn(next, file)) replaceText(file, null, text);
      else if (next != null && next !== text) replaceText(file, next, text);
      if (saved.record) ledger.entries[name] = saved.record;
      else forget(ledger, name);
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
      if (entryIn(text, name, file) !== undefined) throw new TargetTaken(`Refusing to replace the existing "${name}" entry in ${file}`);
      if (recordOf(ledger, name)) throw new TargetTaken(`A record for "${name}" already exists in ${sidecarOf(file)}`);
      const next = addEntry(text ?? '', address(name), entry, file);
      const { removed, inserted, atEnd } = editBetween(text ?? '', next);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      ledger.entries[name] = { capabilityId: cap.id, entryHash: sha(canon(entry)), contentHash: hashFiles(files), source: cap.provenance.url, installedAt: new Date().toISOString(), keep: existingLevels(text ?? '', place.format, place.key, file), edit: { removed, inserted, atEnd }, ...(text == null ? { created: true } : {}) };
      writeLedger(file, ledger);
      replaceText(file, next, text);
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
      const rec = recordOf(ledgerOf(file), name);
      if (!rec || rec.capabilityId !== cap.id) return { ok: false, detail: 'management record missing or names another capability' };
      if (sha(canon(entry)) !== rec.entryHash) return { ok: false, detail: 'entry differs from what Synaptome wrote' };
      const url = entry.url ?? entry.httpUrl ?? entry.serverUrl ?? entry.uri;
      if (url && !/^https:\/\//.test(url)) return { ok: false, detail: 'remote entry without an https url' };
      const what = url ?? [entry.command ?? entry.cmd, ...(entry.args ?? [])].flat().join(' ');
      return { ok: true, detail: `"${name}" in ${path.basename(file)}: ${what}; the host asks the user before it first starts a project server` };
    },
  };
}
export const mcpOps = /* @__PURE__ */ mcpOpsFor(CLAUDE_MCP);

function mcpPreflight(place: McpPlace, files: FetchedFile[], target: string): string | null {
  try {
    const { file, name } = splitEntry(target);
    place.shape(mcpEntryFor(files), name);
    const text = readText(file);
    if (text != null) parseConfig(text, place.format, file);
    ledgerOf(file);
    return null;
  } catch (e: any) {
    return e.message;
  }
}

type Shape = 'dir' | 'file' | 'mcp';
const shapeOf = (t: string): Shape => (path.basename(t).includes('#') ? 'mcp' : /\.md$/i.test(t) ? 'file' : 'dir');
export function targetOpsFor(mcp: TargetOps): TargetOps {
  const ops: Record<Shape, TargetOps> = { dir: dirOps, file: fileOps, mcp };
  return {
    exists: (t) => ops[shapeOf(t)].exists(t),
    owner: (t) => ops[shapeOf(t)].owner(t),
    fingerprint: (t) => ops[shapeOf(t)].fingerprint(t),
    onlyRecordLeft: (t) => ops[shapeOf(t)].onlyRecordLeft(t),
    payloadHash: (t) => ops[shapeOf(t)].payloadHash(t),
    backup: (t, d) => ops[shapeOf(t)].backup(t, d),
    restore: (d, t) => ops[shapeOf(t)].restore(d, t),
    discard: (t) => ops[shapeOf(t)].discard(t),
  };
}
export const targetOps: TargetOps = /* @__PURE__ */ targetOpsFor(mcpOps);
const fileKind = (k: string): 'agent' | 'command' => (k === 'prompt' ? 'command' : 'agent');

export function claudeCodeAdapter(opts: { claudeRoot?: string; projectRoot?: string } = {}): HostAdapter {
  const root = opts.claudeRoot ?? defaultClaudeRoot();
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

export function manifestAdapter(m: HostManifest, records: HostEvidence[], opts: { projectRoot?: string; env?: HostEnv; allowUnproven?: boolean } = {}): HostAdapter {
  const env = opts.env ?? hostEnv(opts.projectRoot);
  const level = (f: 'skills' | 'mcp') => featureStatus(m, f, records);
  const proven = (f: 'skills' | 'mcp' | 'agents', scope?: 'user' | 'project') => ['end-to-end verified', 'native verified'].includes(featureStatus(m, f, records, scope).level);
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
    status: proven('skills') || proven('mcp') ? 'PARTIALLY_VERIFIED' : 'EXPERIMENTAL',
    statusEvidence: `skills: ${level('skills').level}${level('skills').version ? ` (${level('skills').version})` : ''}; MCP: ${level('mcp').level}${level('mcp').version ? ` (${level('mcp').version})` : ''}`,
    supportedKinds: kinds,
    detect: () => {
      const d = detectHost(m, env);
      return { present: d.present, detail: d.program ? `found at ${d.program}` : d.folder ? `${d.folder} exists, but its program is not on PATH` : 'not installed', root: d.folder ?? undefined };
    },
    targetFor(cap, scope, sandboxRoot) {
      const n = skillDirName(cap);
      const staged = scope === 'sandbox';
      const feature = cap.kind === 'mcp-server' ? 'mcp' : cap.kind === 'skill' ? 'skills' : 'agents';
      const written = feature === 'mcp' ? (m.mcp?.project ? 'project' : 'user') : m[feature]?.user ? 'user' : 'project';
      if (!staged && !proven(feature, written) && !opts.allowUnproven) throw new Error(`${m.title} adapter is EXPERIMENTAL: real installs stay disabled until a real ${m.title} has been seen loading from its folder (${PRODUCT.bin} hosts show ${m.id})`);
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
      for (const a of m.skills?.user?.alsoReads ?? []) {
        const p = resolveLocation(m, a, env);
        if (p && !target.startsWith(p) && path.dirname(target) === resolveLocation(m, m.skills!.user!.dir, env) && fs.existsSync(path.join(p, path.basename(target), 'SKILL.md'))) return `${m.title} also reads ${p}, which already has a skill "${path.basename(target)}"`;
      }
      return null;
    },
  };
}

export function unsupportedHosts(home?: string) {
  return loadHosts(home).hosts.filter((m) => m.lifecycle === 'discontinued' || (!m.skills && !m.mcp)).map((m) => ({ id: m.id, title: m.title, status: 'UNSUPPORTED' as const, reason: m.note ?? 'no skills and no MCP servers' }));
}

export function buildAdapterRegistry(opts: { claudeRoot?: string; projectRoot?: string; home?: string } = {}): AdapterRegistry {
  const r = new AdapterRegistry().register(claudeCodeAdapter(opts));
  const c = loadHosts(opts.home);
  for (const m of c.hosts) if (m.id !== 'claude-code' && m.lifecycle !== 'discontinued' && (m.skills || m.mcp)) r.register(manifestAdapter(m, c.evidence, { projectRoot: opts.projectRoot }));
  return r;
}
