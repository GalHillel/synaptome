import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { changedByShell, comparablePath, isInside, processAlive, samePlace } from '@synaptome/core';
import { OwnershipError, Transaction, jsonText, readText, removeEmptyDirs, renameRetry, sha256, stableJson, valueSha, withUnrestored, writeAtomic } from '@synaptome/ownership';
import { addBlock, readBlock, removeBlock } from './block';
import { type ConfigFormat, type ListAddress, type TextEdit, addEntry, addItem, editBetween, existingLevels, hasItem, listItems, parseConfig, readEntry, removeEntry, removeItem, undoEdit, undoEntry, undoItem } from './config';
import { bridgeSkill, instructionBlock } from './content';
import { BUDGET, NAMES_ONLY_HOST, descriptionsGuard } from './names-only';
import { type HostEnv, type HostManifest, type HookTarget, type HostScope, type ServerLaunch, configFile, fill, resolveLocation, stdioEntry } from './manifest';

export const SERVER_NAME = 'synaptome';
export type PartKind = 'mcp' | 'skill' | 'hook' | 'instructions' | 'plugin' | 'line' | 'names';
type Address = { kind: 'mcp'; format: ConfigFormat; key: string[] } | { kind: 'entry'; format: ConfigFormat; key: string[]; name: string } | { kind: 'hook'; format: ListAddress['format']; key: string[]; create?: Record<string, unknown> } | { kind: 'skill' } | { kind: 'plugin' } | { kind: 'instructions' };
export interface Artifact { part: PartKind; file: string; address: Address; value: unknown; sha: string; created: boolean; keep?: number; edit?: TextEdit; foreign?: boolean; leftover?: boolean }
export interface ConnectionRecord {
  format: 1; id: string; host: string; scope: HostScope; project: string | null; status: 'applying' | 'connected' | 'left'; at: string; home: string; launcher: string | null;
  artifacts: Artifact[]; dirs: string[]; options?: Pick<ConnectOptions, 'parts' | 'observe'>;
  journal?: { file: string; before: string | null; afterSha: string }[];
}
export interface PlannedChange { parts: PartKind[]; file: string; action: 'create' | 'add' | 'shared'; added: { line: number; text: string }[]; unchangedLines: number }
export interface ConnectionPlan { id: string; host: string; title: string; scope: HostScope; project: string | null; changes: PlannedChange[]; notes: string[]; fingerprint: string }
export interface ConnectOptions { scope: HostScope; parts?: Partial<Record<PartKind, boolean>>; server: ServerLaunch; cli: string; hookCli?: string; plugins?: string; lineCli?: string; launch?: string; launcher?: string | null; observe?: boolean }
export interface ConnectContext { home: string; env: HostEnv; lock?: <T>(target: string, fn: () => T) => T }

export class HostError extends Error {
  constructor(readonly code: 'unsupported' | 'conflict' | 'changed' | 'not-connected' | 'already-connected' | 'invalid', message: string, readonly hint?: string) {
    super(message);
  }
}

const recordsDir = (home: string) => path.join(home, 'connections');
export const connectionId = (host: string, scope: HostScope, project: string | null) => `${host}--${scope}${project ? `--${sha256(comparablePath(path.resolve(project))).slice(0, 12)}` : ''}`;
const recordFile = (home: string, id: string) => path.join(recordsDir(home), `${id}.json`);
function writeRecord(home: string, r: ConnectionRecord) {
  fs.mkdirSync(recordsDir(home), { recursive: true, mode: 0o700 });
  const file = recordFile(home, r.id);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, jsonText(r));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    renameRetry(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
const RENEWING = '.renewing';
const renewingFile = (home: string, id: string) => path.join(recordsDir(home), `${id}${RENEWING}`);
function renewalCutOff(home: string, id: string): ConnectionRecord | null {
  try {
    const { pid, record } = JSON.parse(fs.readFileSync(renewingFile(home, id), 'utf8'));
    return processAlive(pid) ? null : record;
  } catch {
    return null;
  }
}
function dropRecord(home: string, id: string) {
  const cutOff = renewalCutOff(home, id);
  fs.rmSync(recordFile(home, id), { force: true });
  if (cutOff) fs.rmSync(renewingFile(home, id), { force: true });
}
function readRecords(home: string): { id: string; file: string; record: ConnectionRecord | null }[] {
  if (!fs.existsSync(recordsDir(home))) return [];
  const names = fs.readdirSync(recordsDir(home));
  const lost = names.filter((f) => f.endsWith(RENEWING) && !names.includes(`${f.slice(0, -RENEWING.length)}.json`)).flatMap((f) => {
    const id = f.slice(0, -RENEWING.length);
    const record = renewalCutOff(home, id);
    return record ? [{ id, file: path.join(recordsDir(home), f), record }] : [];
  });
  return names.filter((f) => f.endsWith('.json')).sort().map((f) => {
    const file = path.join(recordsDir(home), f);
    let record: ConnectionRecord | null = null;
    try {
      const r = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (r?.format === 1 && Array.isArray(r.artifacts)) record = r;
    } catch {
      record = null;
    }
    return { id: f.slice(0, -5), file, record };
  }).concat(lost);
}
export const listConnections = (home: string): ConnectionRecord[] => readRecords(home).flatMap((r) => r.record ?? []);
export const damagedConnections = (home: string): { id: string; file: string }[] => readRecords(home).filter((r) => !r.record).map(({ id, file }) => ({ id, file }));
export const connectionAt = (home: string, host: string, scope: HostScope, project: string | null) =>
  listConnections(home).find((r) => r.host === host && r.scope === scope && (project ? !!r.project && samePlace(r.project, project) : !r.project))?.id ?? connectionId(host, scope, project);
const missing = (home: string, id: string) =>
  damagedConnections(home).some((d) => d.id === id)
    ? new HostError('invalid', `the record of the connection "${id}" is damaged, so what it wrote is not known`, 'connect the host again: entries that are still as Synaptome writes them are taken over, and can then be disconnected')
    : new HostError('not-connected', `there is no connection "${id}"`, 'see "hosts status"');

const placeOf = (a: Pick<Artifact, 'file'>) => comparablePath(path.resolve(a.file));
const OUR_LINE = /launch\.mjs"? .* line$/;
const HANDLER = /^(.*?) hook (user-prompt --host [\w-]+|observe)\b/;
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
const observes = (a: Pick<Artifact, 'part' | 'value'>) => a.part === 'hook' && strings(a.value).some((s) => HANDLER.exec(s)?.[2] === 'observe');
const eventOf = (item: unknown) => (item as { event?: string } | null)?.event ?? null;
const artifactKey = (a: Pick<Artifact, 'file' | 'address' | 'part' | 'value'>) => stableJson([placeOf(a), a.part, 'key' in a.address ? a.address.key : null, observes(a), eventOf(a.value)]);
const sameEntry = (a: Artifact, b: Artifact) => artifactKey(a) === artifactKey(b) && (a.address.kind !== 'hook' || a.sha === b.sha);
function editedHandler(items: unknown[], ours: unknown): unknown {
  const mine = strings(ours).flatMap((s) => HANDLER.exec(s) ?? []);
  return items.find((x) => eventOf(x) === eventOf(ours) && strings(x).some((s) => {
    const m = HANDLER.exec(s);
    return m && m[2] === mine[2] && (m[1] === mine[1] || /synaptome/i.test(m[1]));
  }));
}
const entryOf = (a: Extract<Address, { kind: 'mcp' | 'entry' }>) => ({ format: a.format, key: a.key, name: a.kind === 'entry' ? a.name : SERVER_NAME });
const isEntry = (a: Address): a is Extract<Address, { kind: 'mcp' | 'entry' }> => a.kind === 'mcp' || a.kind === 'entry';
function current(a: Pick<Artifact, 'file' | 'address' | 'value'>, text: string | null): unknown {
  if (text == null) return undefined;
  if (isEntry(a.address)) return readEntry(text, entryOf(a.address), a.file);
  if (a.address.kind === 'hook') return hasItem(text, a.address, a.value, a.file) ? a.value : editedHandler(listItems(text, a.address, a.file), a.value);
  if (a.address.kind === 'instructions') return readBlock(text, a.file)?.replace(/\r\n/g, '\n') ?? undefined;
  return text.replace(/\r\n/g, '\n');
}
const read = readText;
const shaOf = (v: unknown) => (typeof v === 'string' ? sha256(v) : valueSha(v));
function changedByPerson(a: Artifact): boolean {
  try {
    const v = current(a, read(a.file));
    return v !== undefined && shaOf(v) !== a.sha;
  } catch {
    return false;
  }
}
function withPart(a: Pick<Artifact, 'file' | 'address' | 'value'>, text: string | null): string {
  if (isEntry(a.address)) return addEntry(text ?? '', entryOf(a.address), a.value, a.file);
  if (a.address.kind === 'hook') return addItem(text ?? (a.address.create ? jsonText(a.address.create) : ''), a.address, a.value as Record<string, unknown>, a.file);
  if (a.address.kind === 'instructions') return addBlock(text ?? '', (a.value as string).split('\n').slice(1, -1).join('\n'), a.file);
  return a.value as string;
}
function withoutPart(a: Artifact, text: string): string | null {
  if (a.address.kind === 'skill' || a.address.kind === 'plugin') return null;
  const next =
    isEntry(a.address) ? ((a.edit && undoEntry(text, a.edit, entryOf(a.address), a.file)) ?? removeEntry(text, entryOf(a.address), a.file, a.keep))
    : a.address.kind === 'hook' ? ((a.edit && undoItem(text, a.edit, a.address, a.value, a.file)) ?? removeItem(text, a.address, a.value, a.file, a.keep))
    : ((a.edit && undoEdit(text, a.edit)) ?? removeBlock(text, a.file));
  const empty = a.address.kind === 'instructions' ? !next.trim() : stableJson(parseConfig(next, a.address.format, a.file)) === stableJson((a.address.kind === 'hook' && a.address.create) || {}) && !/\/\/|\/\*|#/.test(next);
  return a.created && empty ? null : next;
}

function addedLines(before: string | null, after: string): { added: PlannedChange['added']; unchangedLines: number } {
  const a = before ?? '';
  const e = editBetween(a, after);
  const end = e.at + e.removed.length;
  const between = (!e.at || a[e.at - 1] === '\n' || /^\r?\n/.test(e.inserted)) && !e.removed.trim() && (end === a.length || a[end - 1] === '\n' || /^\r?\n/.test(a.slice(end)) || /\n$/.test(e.inserted));
  const touched = between ? 0 : a.slice(e.at, end).split('\n').length;
  const lead = /^\r?\n/.exec(e.inserted)?.[0] ?? '';
  const first = after.slice(0, e.at + lead.length).split('\n').length;
  return { added: e.inserted.slice(lead.length).trimEnd().split(/\r?\n/).map((text, i) => ({ line: first + i, text })), unchangedLines: before == null ? 0 : a.split('\n').length - touched };
}

export function landsAt(file: string): string {
  const missing: string[] = [];
  let p = file;
  while (!fs.lstatSync(p, { throwIfNoEntry: false })) {
    missing.unshift(path.basename(p));
    p = path.dirname(p);
  }
  return path.join(fs.realpathSync(p), ...missing);
}
function assertInside(project: string | null, file: string) {
  if (!project) return;
  let real: string;
  try {
    real = landsAt(file);
  } catch {
    throw new HostError('invalid', `${file} is or passes through a link to something that does not exist; nothing was changed`);
  }
  const rel = path.relative(fs.realpathSync(project), real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new HostError('invalid', `${file} leads outside the project through a link; nothing was changed`);
}
function textEdit(before: string, after: string): TextEdit {
  const { at: _, ...edit } = editBetween(before, after);
  return edit;
}
export const connectionsLock = (home: string) => path.join(home, 'connections');
type LockContext = Pick<ConnectContext, 'home' | 'lock'>;
function whileLocked<T>(ctx: LockContext, files: () => string[], fn: () => T): T {
  const lock = ctx.lock ?? ((_t, run) => run());
  return lock(connectionsLock(ctx.home), () => {
    const targets = new Map(files().map((f) => [path.resolve(f).toLowerCase(), f]));
    return [...targets.keys()].sort().reduceRight<() => T>((run, key) => () => lock(targets.get(key)!, run), fn)();
  });
}
const filesOf = (records: ConnectionRecord[]) => records.flatMap((r) => r.artifacts.map((a) => a.file));
const unfinished = (home: string) => listConnections(home).filter((r) => r.status === 'applying');

const startOf = (server: any): unknown[] => [server?.command ?? server?.cmd ?? [], server?.args ?? []].flat();
const envOf = (server: any) => server?.env ?? server?.environment ?? server?.envs ?? {};
const sameServer = (a: any, b: any) => a?.enabled !== false && startOf(a).length > 0 && stableJson(startOf(a)) === stableJson(startOf(b)) && stableJson(envOf(a)) === stableJson(envOf(b));

type Wanted = Pick<Artifact, 'part' | 'file' | 'address' | 'value'>;
const HOOK_FLAG = { 'additional-context': '', 'plain-stdout': ' --plain', 'inject-steps': ' --steps', 'after-tool': ' --later', 'plugin-folder': '' };
function statusLinePart(status: NonNullable<HookTarget['status']>, format: ConfigFormat, file: string, command: string): Wanted | null {
  const part: Wanted = { part: 'line', file, address: { kind: 'entry', format, key: status.key, name: status.name }, value: fill(status.value, { line: command }) };
  try {
    const there = current(part, read(file));
    return there === undefined || strings(there).some((s) => OUR_LINE.test(s)) ? part : null;
  } catch {
    return part;
  }
}
function wantedParts(m: HostManifest, o: ConnectOptions, env: HostEnv): { parts: Wanted[]; notes: string[] } {
  const { scope } = o;
  const notes: string[] = [];
  const wanted = (p: PartKind, byDefault: boolean) => o.parts?.[p] ?? byDefault;
  const parts: Wanted[] = [];
  const hook = m.hooks?.[scope];
  const hooked = !!hook && (hook.contract !== 'plugin-folder' || !!o.plugins) && wanted('hook', hook.contract !== 'after-tool');
  const plugin = m.plugin?.[scope];
  const pluginDir = plugin ? resolveLocation(m, plugin.dir, env) : null;
  const mcp = m.mcp?.[scope];
  if (mcp && wanted('mcp', !hooked)) {
    const file = pluginDir ? path.join(pluginDir, plugin!.mcp) : configFile(m, mcp, env);
    if (file) parts.push({ part: 'mcp', file, address: { kind: 'mcp', format: mcp.format, key: mcp.key }, value: stdioEntry(mcp, SERVER_NAME, o.server) });
    if (mcp.trust) notes.push(mcp.trust);
  }
  const skillDir = wanted('skill', !hooked) ? (pluginDir ? path.join(pluginDir, 'skills') : resolveLocation(m, m.skills?.[scope]?.dir, env)) : null;
  if (skillDir) parts.push({ part: 'skill', file: path.join(skillDir, SERVER_NAME, 'SKILL.md'), address: { kind: 'skill' }, value: bridgeSkill(o.cli) });
  if (hook && hooked) {
    if (o.parts?.mcp === undefined && o.parts?.skill === undefined) notes.push('The prompt hook gives the agent what each request needs, so no MCP server or skill is added: they take room in every turn. --mcp and --skill add them.');
    const file = configFile(m, hook, env);
    const command = `${o.hookCli ?? o.cli} hook user-prompt --host ${m.id}${HOOK_FLAG[hook.contract]}`;
    if (file) parts.push({ part: 'hook', file, address: { kind: 'hook', format: hook.format, key: hook.key, ...(hook.create ? { create: hook.create } : {}) }, value: fill(hook.item, { hook: command, plugin: o.plugins && pathToFileURL(path.join(o.plugins, m.id)).href, pluginFile: o.plugins && path.join(o.plugins, m.id, 'index.js') }) });
    if (file && hook.helpers) parts.push({ part: 'hook', file, address: { kind: 'hook', format: hook.format, key: hook.helpers.key, ...(hook.create ? { create: hook.create } : {}) }, value: fill(hook.helpers.item, { hook: command }) });
    if (file && o.observe !== false) for (const ob of hook.observe ?? []) parts.push({ part: 'hook', file, address: { kind: 'hook', format: hook.format, key: ob.key }, value: fill(ob.item, { observe: `${o.hookCli ?? o.cli} hook observe` }) });
    if (file && o.launch && m.id === NAMES_ONLY_HOST && o.parts?.names) {
      parts.push({ part: 'names', file, address: { kind: 'entry', format: hook.format, key: [], name: BUDGET.name }, value: BUDGET.value });
      parts.push({ part: 'names', file, address: { kind: 'hook', format: hook.format, key: ['hooks', 'SessionStart'] }, value: descriptionsGuard(file, o.launch, env.platform) });
    }
    const lineFile = hook.status?.file ? resolveLocation(m, hook.status.file, env) : file;
    const status = lineFile && hook.status && o.lineCli ? statusLinePart(hook.status, hook.format, lineFile, o.lineCli) : undefined;
    if (status) parts.push(status);
    if (status === null) notes.push(hook.status!.taken);
    if (hook.trust) notes.push(hook.trust);
  }
  if (pluginDir && parts.length) parts.unshift({ part: 'plugin', file: path.join(pluginDir, plugin!.file), address: { kind: 'plugin' }, value: jsonText(plugin!.value) });
  const instructions = m.instructions?.[scope];
  if (instructions && wanted('instructions', !hooked && scope === 'project')) {
    const file = configFile(m, instructions, env);
    if (file) parts.push({ part: 'instructions', file, address: { kind: 'instructions' }, value: readBlock(addBlock('', instructionBlock(o.cli)))! });
    if (instructions.note) notes.push(instructions.note);
  }
  return { parts, notes };
}

interface Built { plan: ConnectionPlan; artifacts: Artifact[]; writes: Map<string, { before: string | null; after: string }> }

function build(ctx: ConnectContext, m: HostManifest, o: ConnectOptions): Built {
  const { scope } = o;
  const project = scope === 'project' ? (ctx.env.project ?? null) : null;
  if (m.lifecycle === 'discontinued') throw new HostError('unsupported', `${m.title} is discontinued${m.note ? `: ${m.note}` : ''}`);
  const unsafe = o.launcher ? [o.launcher, ctx.home].find(changedByShell) : undefined;
  if (unsafe) throw new HostError('invalid', `${unsafe} has a character that a shell replaces, so the commands written for ${m.title} would not start`, 'move it to a path without $, `, ", % and \\');
  if (scope === 'project' && !project) throw new HostError('invalid', 'a project connection needs a project folder');
  if (project && !fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new HostError('invalid', `${project} is not a folder`);
  const id = connectionAt(ctx.home, m.id, scope, project);
  const records = readRecords(ctx.home);
  const others = records.flatMap((r) => (r.record && r.id !== id && r.record.status === 'connected' ? r.record : []));
  const lost = records.some((r) => r.id === id && !r.record);
  const behind = records.find((r) => r.id === id)?.record?.artifacts.filter((a) => !a.foreign) ?? [];
  const { parts, notes } = wantedParts(m, o, ctx.env);
  if (!parts.length) throw new HostError('unsupported', `${m.title} has no ${scope}-level place Synaptome can connect to`, m.mcp || m.skills ? `try --scope ${scope === 'project' ? 'user' : 'project'}` : undefined);
  const has = (k: PartKind) => parts.some((p) => p.part === k);
  if (!has('mcp') && !has('hook') && o.parts?.mcp !== false) notes.push(`No MCP entry is written ${scope === 'project' ? 'in a project' : 'for the account'} for ${m.title}; there the agent runs the command instead.${m.mcp?.[scope === 'project' ? 'user' : 'project'] ? ` For MCP, also connect ${scope === 'project' ? 'with --user' : 'a project'}.` : ''}`);
  if (scope === 'user' && !has('hook') && !has('instructions') && m.instructions?.user && o.parts?.instructions === undefined) notes.push('Nothing reminds the agent of Synaptome when a task starts; --instructions adds a block for that to your account-wide instruction file.');
  if (m.afterConnect) notes.push(m.afterConnect);

  const writes: Built['writes'] = new Map();
  const artifacts: Artifact[] = [];
  const changes: PlannedChange[] = [];
  for (const p of parts) {
    assertInside(project, p.file);
    if (!project && fs.existsSync(p.file) && path.resolve(landsAt(p.file)) !== path.resolve(p.file)) notes.push(`${p.file} is a link: the change goes into ${landsAt(p.file)}`);
    const pending = writes.get(p.file);
    const text = pending ? pending.after : read(p.file);
    const found = current(p, text);
    const twin = others.flatMap((r) => r.artifacts).find((a) => artifactKey(a) === artifactKey(p) && (p.address.kind !== 'hook' || found === undefined || a.sha === shaOf(found)));
    const mine = behind.find((a) => artifactKey(a) === artifactKey(p));
    if (found !== undefined) {
      const same = shaOf(found) === shaOf(p.value) || (p.part === 'mcp' && sameServer(found, p.value));
      const prose = p.part === 'skill' || p.part === 'instructions';
      if (twin ? (same || prose) && shaOf(found) === twin.sha : same) {
        artifacts.push({ ...p, value: twin?.value ?? found, sha: shaOf(found), created: false, ...(twin ? (twin.foreign ? { foreign: true } : { keep: twin.keep }) : mine ? { created: mine.created, keep: mine.keep, edit: mine.edit } : lost ? {} : { foreign: true }) });
        if (!same) notes.push(`${p.file} holds the text of an earlier version, written for another host; disconnect and connect that host to renew it`);
        if (!changes.some((c) => c.file === p.file)) changes.push({ parts: [p.part], file: p.file, action: 'shared', added: [], unchangedLines: text!.split('\n').length });
        continue;
      }
      throw new HostError('conflict', `${p.file} already has a ${p.part === 'mcp' ? `"${SERVER_NAME}" server` : p.part === 'skill' ? `"${SERVER_NAME}" skill` : `Synaptome ${p.part}`} that ${twin ? 'another connection wrote with different settings' : 'this connection did not write'}; it was left as it is`, 'remove or rename it, then connect again');
    }
    const after = withPart(p, text);
    const art: Artifact = { ...p, sha: shaOf(p.value), created: text == null && !pending, ...(p.address.kind === 'skill' || p.address.kind === 'plugin' ? {} : { edit: textEdit(text ?? '', after) }), ...('key' in p.address ? { keep: existingLevels(text ?? '', p.address.format, p.address.key, p.file) } : {}) };
    artifacts.push(art);
    const before = pending ? pending.before : text;
    writes.set(p.file, { before, after });
    const same = changes.find((c) => c.file === p.file);
    const lines = { action: before == null ? ('create' as const) : ('add' as const), ...addedLines(before, after) };
    if (same) Object.assign(same, lines, { parts: [...new Set([...same.parts, p.part])] });
    else changes.push({ parts: [p.part], file: p.file, ...lines });
  }
  const fingerprint = sha256(stableJson([...writes].map(([f, w]) => [f, w.before == null ? null : sha256(w.before), sha256(w.after)]).concat(artifacts.map((a) => [artifactKey(a), a.sha] as any)))).slice(0, 16);
  return { plan: { id, host: m.id, title: m.title, scope, project, changes, notes: [...new Set(notes)], fingerprint }, artifacts, writes };
}

export const planConnection = (ctx: ConnectContext, m: HostManifest, o: ConnectOptions): ConnectionPlan => build(ctx, m, o).plan;

export function connect(ctx: ConnectContext, m: HostManifest, o: ConnectOptions & { expect?: string; failAt?: number }): { plan: ConnectionPlan; record: ConnectionRecord } {
  const id = connectionAt(ctx.home, m.id, o.scope, o.scope === 'project' ? (ctx.env.project ?? null) : null);
  const files = () => [...wantedParts(m, o, ctx.env).parts.map((p) => p.file), ...filesOf([...unfinished(ctx.home), ...listConnections(ctx.home).filter((r) => r.id === id)])];
  return whileLocked(ctx, files, () => {
    const existing = listConnections(ctx.home).find((r) => r.id === id);
    if (existing?.status === 'connected') throw new HostError('already-connected', `${m.title} is already connected here`, 'disconnect it first, or check it with "hosts status"');
    if (existing?.status === 'applying') recover(ctx, existing);
    recoverConnections({ ...ctx, lock: undefined }, id);
    const behind = listConnections(ctx.home).find((r) => r.id === id);
    const { plan, artifacts, writes } = build(ctx, m, o);
    if (o.expect && o.expect !== plan.fingerprint) throw new HostError('changed', 'a file changed since the preview, so nothing was written', 'look at the new preview and confirm again');
    const left = (behind?.artifacts ?? []).filter((a) => !artifacts.some((b) => artifactKey(a) === artifactKey(b)) && changedByPerson(a)).map((a) => ({ ...a, leftover: true }));
    const record: ConnectionRecord = { format: 1, id, host: m.id, scope: o.scope, project: plan.project, status: 'applying', at: new Date().toISOString(), home: ctx.home, launcher: o.launcher ?? null, artifacts: [...artifacts, ...left], dirs: [], options: { parts: o.parts, observe: o.observe }, journal: [...writes].map(([file, w]) => ({ file, before: w.before == null ? null : Buffer.from(w.before).toString('base64'), afterSha: sha256(w.after) })) };
    writeRecord(ctx.home, record);
    const txn = new Transaction();
    try {
      let n = 0;
      for (const [file, w] of writes) {
        if (o.failAt === n++) process.kill(process.pid, 'SIGKILL');
        if (read(file) !== w.before) throw new HostError('changed', `${file} changed while it was being updated; nothing was written`);
        assertInside(plan.project, file);
        txn.write(file, w.after, w.before);
      }
      for (const a of artifacts) if (shaOf(current(a, read(a.file))) !== a.sha) throw new OwnershipError(`${a.file} does not read back as written`, a.file);
      writeRecord(ctx.home, { ...record, dirs: txn.createdDirs().filter((d) => d !== plan.project), status: 'connected', journal: undefined });
    } catch (e) {
      const unrestored = txn.rollback();
      if (!unrestored.length && behind) writeRecord(ctx.home, behind);
      else if (!unrestored.length) dropRecord(ctx.home, id);
      throw withUnrestored(e, unrestored);
    }
    record.dirs = txn.createdDirs().filter((d) => d !== plan.project);
    record.status = 'connected';
    delete record.journal;
    return { plan, record };
  });
}

const VOLUMES = ['/Volumes', '/mnt', '/media', '/run/media'];
export function volumeAway(project: string, places = VOLUMES): boolean {
  let at = path.resolve(project);
  while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  if (!fs.existsSync(at) || places.includes(at)) return true;
  const place = path.dirname(at);
  return places.includes(place) && (path.basename(place) === 'media' || !fs.readdirSync(at).length);
}

function projectGone(r: ConnectionRecord): boolean {
  if (!r.project || fs.existsSync(r.project)) return false;
  if (volumeAway(r.project)) throw new HostError('invalid', `${r.project} is on a drive that is not here now`, 'attach the drive and run this again');
  return true;
}

function recover(ctx: ConnectContext, r: ConnectionRecord): { file: string; result: 'restored' | 'untouched' | 'part-removed' | 'kept' }[] {
  const out: ReturnType<typeof recover> = [];
  if (projectGone(r)) {
    dropRecord(ctx.home, r.id);
    return out;
  }
  for (const j of r.journal ?? []) {
    assertInside(r.project, j.file);
    const now = read(j.file);
    const before = j.before == null ? null : Buffer.from(j.before, 'base64').toString('utf8');
    const txn = new Transaction();
    if (now === before) out.push({ file: j.file, result: 'untouched' });
    else if (now != null && sha256(now) === j.afterSha) {
      if (before == null) txn.remove(j.file, now);
      else txn.write(j.file, before, now);
      out.push({ file: j.file, result: 'restored' });
    } else if (now != null) {
      let next: string | null = now;
      for (const a of r.artifacts.filter((x) => x.file === j.file && !x.foreign).reverse()) {
        const part = next == null ? undefined : current(a, next);
        if (part !== undefined && shaOf(part) === a.sha) next = withoutPart(a, next!);
      }
      if (next === now) out.push({ file: j.file, result: 'kept' });
      else {
        if (next == null) txn.remove(j.file, now);
        else txn.write(j.file, next, now);
        out.push({ file: j.file, result: 'part-removed' });
      }
    }
  }
  const dirs = new Set<string>();
  for (const j of r.journal ?? []) if (j.before == null) for (let d = path.dirname(j.file), i = 0; i < 4 && d !== r.project && d !== ctx.env.home; d = path.dirname(d), i++) dirs.add(d);
  removeEmptyDirs([...dirs]);
  const left = r.artifacts.filter((a) => !a.foreign && changedByPerson(a));
  if (left.length) writeRecord(ctx.home, { ...r, status: 'left', artifacts: left, journal: undefined });
  else dropRecord(ctx.home, r.id);
  return out;
}
export function recoverConnections(ctx: ConnectContext, except?: string) {
  return unfinished(ctx.home).filter((r) => r.id !== except).map((r) => {
    try {
      return { id: r.id, host: r.host, files: whileLocked(ctx, () => filesOf([r]), () => (listConnections(ctx.home).find((x) => x.id === r.id)?.status === 'applying' ? recover(ctx, r) : [])), error: null };
    } catch (e: any) {
      return { id: r.id, host: r.host, files: [], error: String(e.message) };
    }
  });
}

type Launch = Pick<ConnectOptions, 'server' | 'cli' | 'hookCli' | 'plugins' | 'lineCli' | 'launch' | 'launcher'>;
function choicesOf(r: ConnectionRecord): Pick<ConnectOptions, 'scope' | 'parts' | 'observe'> {
  if (r.options) return { scope: r.scope, ...r.options };
  const has = (k: PartKind) => r.artifacts.some((a) => a.part === k);
  return { scope: r.scope, parts: { mcp: has('mcp'), skill: has('skill'), hook: has('hook'), instructions: has('instructions') }, observe: r.artifacts.some(observes) };
}
export function isOutdated(m: HostManifest, r: ConnectionRecord, launch: Launch, env: HostEnv): boolean {
  if (r.status !== 'connected' || (r.project && !fs.existsSync(r.project))) return false;
  const theirs = new Set(r.artifacts.filter((a) => a.foreign).map(artifactKey));
  const mine = r.artifacts.filter((a) => !a.foreign && !a.leftover && !(a.part === 'line' && changedByPerson(a)));
  const wanted = wantedParts(m, { ...choicesOf(r), ...launch }, env).parts.filter((p) => !theirs.has(artifactKey(p)));
  const same = (a: Artifact, w: Wanted) => artifactKey(a) === artifactKey(w) && (a.sha === shaOf(w.value) || (a.part === 'mcp' && sameServer(a.value, w.value)));
  return mine.length !== wanted.length || !wanted.every((w) => mine.some((a) => same(a, w)));
}

export interface Renewal { id: string; manifest: HostManifest; env: HostEnv; launch: Launch }
export function renewConnections(ctx: ConnectContext, renewals: Renewal[]): void {
  const files = () => renewals.flatMap((x) => {
    const record = listConnections(ctx.home).find((r) => r.id === x.id);
    return record ? [...filesOf([record]), ...wantedParts(x.manifest, { ...choicesOf(record), ...x.launch }, x.env).parts.map((p) => p.file)] : [];
  });
  whileLocked(ctx, () => [...files(), ...filesOf(unfinished(ctx.home))], () => {
    const records = listConnections(ctx.home);
    const todo = renewals.map((x) => ({ ...x, record: records.find((r) => r.id === x.id) })).flatMap((x) => (x.record?.status === 'connected' ? [{ ...x, record: x.record }] : []));
    const edited = todo.flatMap((x) => x.record.artifacts.filter((a) => !a.foreign && !a.leftover && a.part !== 'line' && changedByPerson(a)));
    if (edited.length) throw new HostError('conflict', `${edited[0].file} was changed since Synaptome wrote it, so it was left as it is`, 'disconnect that host and connect it again');
    const listedAgain = new Set(todo.filter((x) => x.record.artifacts.some((a) => a.part === 'names' && current(a, read(a.file)) === undefined)).map((x) => x.id));
    const within = (x: (typeof todo)[number]): ConnectContext => ({ home: ctx.home, env: x.env });
    const before = new Map<string, Buffer | null>();
    const recordFiles = () => (fs.existsSync(recordsDir(ctx.home)) ? fs.readdirSync(recordsDir(ctx.home)).filter((f) => f.endsWith('.json')).map((f) => path.join(recordsDir(ctx.home), f)) : []);
    const touched = todo.flatMap((x) => [...x.record.artifacts, ...wantedParts(x.manifest, { ...choicesOf(x.record), ...x.launch }, x.env).parts].map((a) => a.file));
    for (const file of [...touched, ...recordFiles()]) before.set(file, fs.existsSync(file) ? fs.readFileSync(file) : null);
    const lost = new Set<string>();
    const putBack = (file: string, was: Buffer | null) => {
      try {
        if (was === null) fs.rmSync(file, { force: true });
        else if (!fs.existsSync(file) || !fs.readFileSync(file).equals(was)) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, was);
        }
      } catch {
        lost.add(file);
      }
    };
    try {
      for (const x of todo) {
        writeRecord(ctx.home, x.record);
        writeAtomic(renewingFile(ctx.home, x.id), jsonText({ pid: process.pid, record: x.record }), 0o600);
      }
      for (const x of todo) disconnect(within(x), x.id);
      for (const x of todo) {
        const chosen = choicesOf(x.record);
        const choices = listedAgain.has(x.id) ? { ...chosen, parts: { ...chosen.parts, names: false } } : chosen;
        const theirs = x.record.artifacts.filter((a) => a.foreign && !x.record.artifacts.some((b) => b.part === a.part && !b.foreign));
        const parts = { ...choices.parts, ...Object.fromEntries(theirs.map((a) => [a.part, false])) };
        const { record } = connect(within(x), x.manifest, { ...choices, ...x.launch, parts });
        writeRecord(ctx.home, { ...record, artifacts: [...theirs, ...record.artifacts], options: listedAgain.has(x.id) ? choices : x.record.options });
      }
    } catch (e) {
      for (const file of recordFiles()) if (!before.has(file)) putBack(file, null);
      for (const [file, was] of [...before].sort(([a], [b]) => Number(path.dirname(b) === recordsDir(ctx.home)) - Number(path.dirname(a) === recordsDir(ctx.home)))) putBack(file, was);
      if (lost.size) throw new HostError('conflict', `${(e as Error).message}; ${[...lost].join(', ')} could not be put back`, 'close the program that holds the file, then run: synaptome repair --fix');
      throw e;
    } finally {
      for (const x of todo) if (!lost.has(recordFile(ctx.home, x.id))) fs.rmSync(renewingFile(ctx.home, x.id), { force: true });
    }
  });
}

export interface NamesOnly { file: string; on: boolean; changed: boolean; kept: boolean }
export function setNamesOnly(ctx: ConnectContext, m: HostManifest, id: string, launch: Launch, on: boolean): NamesOnly {
  const wanted = (r: ConnectionRecord) => wantedParts(m, { ...choicesOf(r), ...launch, parts: { ...choicesOf(r).parts, names: true } }, ctx.env).parts.filter((p) => p.part === 'names');
  return whileLocked(ctx, () => filesOf(listConnections(ctx.home).filter((r) => r.id === id)), () => {
    const r = listConnections(ctx.home).find((x) => x.id === id);
    if (r?.status !== 'connected') throw missing(ctx.home, id);
    const parts = wanted(r);
    if (!parts.length || !r.artifacts.some((a) => a.part === 'hook')) throw new HostError('unsupported', `${m.title} cannot list skills by name only through this connection`, `it needs ${NAMES_ONLY_HOST}, connected to a project with its prompt hook and without --portable`);
    const file = parts[0].file;
    assertInside(r.project, file);
    const before = read(file);
    if (before == null) throw new HostError('changed', `${file} is gone, so nothing was changed`, 'disconnect the host and connect it again');
    const mine = r.artifacts.filter((a) => a.part === 'names');
    const stays: Artifact[] = [];
    let text = before;
    for (const a of [...mine].reverse()) {
      const found = current(a, text);
      if (found === undefined) continue;
      if (shaOf(found) === a.sha) text = withoutPart(a, text) ?? text;
      else stays.unshift(a);
    }
    const added: Artifact[] = [];
    for (const p of on ? parts : []) {
      if (current(p, text) !== undefined) throw new HostError('conflict', `${file} already has a value of its own for "${BUDGET.name}"; it was left as it is`, 'remove it, then run this again');
      const next = withPart(p, text);
      added.push({ ...p, sha: shaOf(p.value), created: false, edit: textEdit(text, next), ...('key' in p.address ? { keep: existingLevels(text, p.address.format, p.address.key, file) } : {}) });
      text = next;
    }
    const record: ConnectionRecord = { ...r, artifacts: [...r.artifacts.filter((a) => a.part !== 'names'), ...added], options: { ...choicesOf(r), parts: { ...choicesOf(r).parts, names: on } } };
    const txn = new Transaction();
    try {
      if (on) writeRecord(ctx.home, record);
      if (text !== before) txn.write(file, text, before);
      if (!on) writeRecord(ctx.home, record);
    } catch (e) {
      const unrestored = txn.rollback();
      writeRecord(ctx.home, r);
      throw withUnrestored(e, unrestored);
    }
    return { file, on, changed: text !== before, kept: stays.length > 0 };
  });
}

export interface PartState { part: PartKind; file: string; state: 'ok' | 'changed' | 'missing' | 'unreadable'; shared: boolean; count: number }
export function connectionState(home: string, r: ConnectionRecord): PartState[] {
  const others = listConnections(home).filter((x) => x.id !== r.id);
  const each = r.artifacts.map((a) => {
    const shared = others.some((x) => x.artifacts.some((y) => sameEntry(y, a)));
    try {
      const v = current(a, read(a.file));
      return { part: a.part, file: a.file, shared, count: 1, state: v === undefined ? 'missing' as const : shaOf(v) === a.sha ? 'ok' as const : 'changed' as const };
    } catch {
      return { part: a.part, file: a.file, shared, count: 1, state: 'unreadable' as const };
    }
  });
  const rank = { ok: 0, changed: 1, missing: 2, unreadable: 3 };
  const out: PartState[] = [];
  for (const p of each) {
    const have = out.find((x) => x.part === p.part && x.file === p.file);
    if (!have) out.push(p);
    else Object.assign(have, { count: have.count + 1, state: rank[p.state] > rank[have.state] ? p.state : have.state });
  }
  return out;
}

export function disconnect(ctx: ConnectContext, id: string, m?: HostManifest): { id: string; removed: string[]; kept: string[]; stillUsed: string[]; before: string[]; gone: string | null } {
  const first = listConnections(ctx.home).find((r) => r.id === id);
  if (!first) throw missing(ctx.home, id);
  return whileLocked(ctx, () => filesOf([...unfinished(ctx.home), ...listConnections(ctx.home)]), () => {
    recoverConnections({ ...ctx, lock: undefined }, id);
    const all = listConnections(ctx.home);
    const r = all.find((x) => x.id === id);
    if (!r) throw missing(ctx.home, id);
    if (projectGone(r)) {
      dropRecord(ctx.home, id);
      return { id, removed: [], kept: [], stillUsed: [], before: [], gone: r.project };
    }
    if (r.status === 'applying') {
      const files = recover(ctx, r);
      return { id, removed: files.filter((f) => ['restored', 'part-removed'].includes(f.result)).map((f) => f.file), kept: files.filter((f) => f.result === 'kept').map((f) => `${f.file} (changed since it was added)`), stillUsed: [], before: [], gone: null };
    }
    const removed: string[] = [];
    const kept: string[] = [];
    const stillUsed: string[] = [];
    const before: string[] = [];
    const left: Artifact[] = [];
    const txn = new Transaction();
    const heirs: ConnectionRecord[] = [];
    try {
      const texts = new Map<string, string | null>();
      const was = new Map<string, string | null>();
      const remove = new Set<string>();
      for (const a of [...r.artifacts].reverse()) {
        if (a.foreign) {
          before.push(a.file);
          continue;
        }
        const heir = all.find((x) => x.id !== id && x.status !== 'left' && x.artifacts.some((y) => sameEntry(y, a)));
        if (heir) {
          const b = heir.artifacts.find((y) => sameEntry(y, a))!;
          b.created ||= a.created;
          b.edit ??= a.edit;
          b.keep = a.keep;
          heirs.push(heir);
          stillUsed.push(a.file);
          continue;
        }
        assertInside(r.project, a.file);
        const text = texts.has(a.file) ? texts.get(a.file)! : read(a.file);
        if (!was.has(a.file)) was.set(a.file, text);
        const v = current(a, text);
        if (v === undefined || text == null) continue;
        if (shaOf(v) !== a.sha) {
          kept.push(`${a.file} (${a.part} changed since it was added)`);
          left.unshift(a);
          continue;
        }
        const next = withoutPart(a, text);
        texts.set(a.file, next);
        if (next == null) remove.add(a.file);
        for (const x of all) {
          for (const b of x.id === id || x.status === 'left' ? [] : x.artifacts.filter((y) => placeOf(y) === placeOf(a))) {
            b.created ||= a.created;
            if ('key' in a.address && 'key' in b.address && a.keep! < b.keep! && stableJson(a.address.key.slice(0, a.keep! + 1)) === stableJson(b.address.key.slice(0, a.keep! + 1))) {
              b.keep = a.keep;
              delete b.edit;
            }
            heirs.push(x);
          }
        }
        removed.push(a.address.kind === 'skill' ? a.file : `${a.file} (${a.part})`);
      }
      for (const x of all) {
        const shared = x.id === id || x.status === 'left' ? [] : r.dirs.filter((d) => !x.dirs.includes(d) && x.artifacts.some((b) => isInside(b.file, d)));
        if (!shared.length) continue;
        x.dirs = [...x.dirs, ...shared];
        heirs.push(x);
      }
      const ours = r.artifacts.find((a) => a.part === 'mcp');
      const leaving = ours && !ours.foreign && !stillUsed.includes(ours.file) && !kept.some((k) => k.startsWith(`${ours.file} (mcp`));
      for (const ap of leaving ? (m?.approvals ?? []) : []) {
        const file = resolveLocation(m!, ap.file, { ...ctx.env, project: r.project ?? undefined });
        const text = file && (texts.has(file) ? texts.get(file)! : read(file));
        if (!file || !text) continue;
        assertInside(r.project, file);
        if (!was.has(file)) was.set(file, text);
        const at = { format: 'json' as const, key: ap.key };
        let next: string;
        try {
          if (!hasItem(text, at, SERVER_NAME, file)) continue;
          next = removeItem(text, at, SERVER_NAME, file);
        } catch (e: any) {
          kept.push(`${file} (the host's approval of "${SERVER_NAME}", if it has one: ${e.message})`);
          continue;
        }
        const mine = r.artifacts.some((a) => a.file === file && a.created) && !Object.keys(parseConfig(next, 'json', file)).length;
        texts.set(file, mine ? null : next);
        if (mine) remove.add(file);
        removed.push(`${file} (the host's approval of "${SERVER_NAME}")`);
      }
      for (const [file, text] of was) if (read(file) !== text) throw new HostError('changed', `${file} changed while it was being updated; nothing was removed`, 'run the command again');
      for (const [file, text] of texts) if (text == null && remove.has(file)) txn.remove(file, was.get(file)); else if (text != null && text !== was.get(file)) txn.write(file, text, was.get(file));
      for (const h of heirs) writeRecord(ctx.home, h);
    } catch (e) {
      throw withUnrestored(e, txn.rollback());
    }
    removeEmptyDirs([...r.dirs, ...r.artifacts.filter((a) => a.part === 'skill' && removed.includes(a.file)).map((a) => path.dirname(a.file))]);
    if (left.length) writeRecord(ctx.home, { ...r, status: 'left', artifacts: left });
    else dropRecord(ctx.home, id);
    return { id, removed: [...new Set(removed)], kept: [...new Set(kept)], stillUsed: [...new Set(stillUsed)], before: [...new Set(before)], gone: null };
  });
}

