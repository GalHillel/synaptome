import fs from 'node:fs';
import path from 'node:path';
import { OwnershipError, Transaction, jsonText, readText, removeEmptyDirs, renameRetry, sha256, stableJson, valueSha } from '@synaptome/ownership';
import { addBlock, readBlock, removeBlock } from './block';
import { type ConfigFormat, addEntry, addItem, hasItem, parseConfig, readEntry, removeEntry, removeItem } from './config';
import { INSTRUCTION_BLOCK, bridgeSkill } from './content';
import { type HostEnv, type HostManifest, type HostScope, type ServerLaunch, configFile, fill, resolveLocation, stdioEntry } from './manifest';

/**
 * Connecting a host: Synaptome's MCP server, its one bridge skill and, where the host supports them, a prompt hook and
 * an instruction block. The same four steps for every host, whatever its manifest says:
 *
 *   plan     read-only; every file it would touch, with the exact added lines and a fingerprint of the result
 *   apply    only a plan whose files have not changed since; journalled, all or nothing, read back afterwards
 *   inspect  what is in place now: ok, changed by the person, or missing
 *   remove   takes out what still is as written; keeps and reports what the person changed
 *
 * Several hosts read the same files (.agents/skills, AGENTS.md, .mcp.json). What one connection wrote is shared by the
 * next, and leaves with the last connection that uses it.
 */

export const SERVER_NAME = 'synaptome';
export type PartKind = 'mcp' | 'skill' | 'hook' | 'instructions';
type Address = { kind: 'mcp'; format: ConfigFormat; key: string[] } | { kind: 'hook'; format: 'json' | 'jsonc'; key: string[]; /** What a file made for this hook alone starts with. */ create?: Record<string, unknown> } | { kind: 'skill' } | { kind: 'instructions' };
export interface Artifact { part: PartKind; file: string; address: Address; value: unknown; sha: string; created: boolean }
export interface ConnectionRecord {
  format: 1; id: string; host: string; scope: HostScope; project: string | null; status: 'applying' | 'connected'; at: string; home: string; launcher: string | null;
  artifacts: Artifact[]; dirs: string[];
  /** Only while status is "applying": what every file held before, so an interrupted run can be undone. */
  journal?: { file: string; before: string | null; afterSha: string }[];
}
/** One file of a plan: which parts go into it, and exactly which lines that adds. */
export interface PlannedChange { parts: PartKind[]; file: string; action: 'create' | 'add' | 'shared'; added: { line: number; text: string }[]; unchangedLines: number }
export interface ConnectionPlan { id: string; host: string; title: string; scope: HostScope; project: string | null; changes: PlannedChange[]; notes: string[]; fingerprint: string }
export interface ConnectOptions { scope: HostScope; parts?: Partial<Record<PartKind, boolean>>; server: ServerLaunch; cli: string; launcher?: string | null; /** Session observation where the host supports it (default yes). */ observe?: boolean }
export interface ConnectContext { home: string; env: HostEnv; /** Serialises changes to one host across processes. */ lock?: <T>(target: string, fn: () => T) => T }

export class HostError extends Error {
  constructor(readonly code: 'unsupported' | 'conflict' | 'changed' | 'not-connected' | 'already-connected' | 'invalid', message: string, readonly hint?: string) {
    super(message);
  }
}

/* ---------- records ---------- */

const recordsDir = (home: string) => path.join(home, 'connections');
export const connectionId = (host: string, scope: HostScope, project: string | null) => `${host}--${scope}${project ? `--${sha256(process.platform === 'win32' ? path.resolve(project).toLowerCase() : path.resolve(project)).slice(0, 12)}` : ''}`;
const recordFile = (home: string, id: string) => path.join(recordsDir(home), `${id}.json`);
function writeRecord(home: string, r: ConnectionRecord) {
  fs.mkdirSync(recordsDir(home), { recursive: true, mode: 0o700 });
  const file = recordFile(home, r.id);
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeFileSync(fd, jsonText(r));
    fs.fsyncSync(fd); // the journal must be on disk before the first host file changes
  } finally {
    fs.closeSync(fd);
  }
  renameRetry(tmp, file);
}
export function listConnections(home: string): ConnectionRecord[] {
  if (!fs.existsSync(recordsDir(home))) return [];
  return fs.readdirSync(recordsDir(home)).filter((f) => f.endsWith('.json')).sort().flatMap((f) => {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(recordsDir(home), f), 'utf8'));
      return r?.format === 1 ? [r as ConnectionRecord] : [];
    } catch {
      return [];
    }
  });
}

/* ---------- one part of a connection, in any kind of file ---------- */

const artifactKey = (a: Pick<Artifact, 'file' | 'address' | 'part'>) => stableJson([path.resolve(a.file), a.part, 'key' in a.address ? a.address.key : null]);
/** The part as it is in this text: undefined when absent. */
function current(a: Pick<Artifact, 'file' | 'address' | 'value'>, text: string | null): unknown {
  if (text == null) return undefined;
  if (a.address.kind === 'mcp') return readEntry(text, { ...a.address, name: SERVER_NAME }, a.file);
  if (a.address.kind === 'hook') return hasItem(text, a.address, a.value, a.file) ? a.value : undefined;
  if (a.address.kind === 'instructions') return readBlock(text, a.file)?.replace(/\r\n/g, '\n') ?? undefined;
  return text;
}
const shaOf = (v: unknown) => (typeof v === 'string' ? sha256(v) : valueSha(v));
function withPart(a: Pick<Artifact, 'file' | 'address' | 'value'>, text: string | null): string {
  if (a.address.kind === 'mcp') return addEntry(text ?? '', { ...a.address, name: SERVER_NAME }, a.value as Record<string, unknown>, a.file);
  if (a.address.kind === 'hook') return addItem(text ?? (a.address.create ? jsonText(a.address.create) : ''), a.address, a.value as Record<string, unknown>, a.file);
  if (a.address.kind === 'instructions') return addBlock(text ?? '', INSTRUCTION_BLOCK, a.file);
  return a.value as string;
}
/** The text without the part; null when nothing is left that anyone but Synaptome put there. */
function withoutPart(a: Artifact, text: string): string | null {
  if (a.address.kind === 'skill') return null;
  const next = a.address.kind === 'mcp' ? removeEntry(text, { ...a.address, name: SERVER_NAME }, a.file) : a.address.kind === 'hook' ? removeItem(text, a.address, a.value, a.file) : removeBlock(text, a.file);
  const empty = a.address.kind === 'instructions' ? !next.trim() : stableJson(parseConfig(next, a.address.format, a.file)) === stableJson((a.address.kind === 'hook' && a.address.create) || {}) && !/\/\/|\/\*|#/.test(next);
  return a.created && empty ? null : next;
}
const read = readText;

/**
 * What an edit inserts, character by character, never whole lines: a configuration written on one line, or an entry next
 * to a token, must not put the person's secret on a screen or in a log.
 */
function addedLines(before: string | null, after: string): { added: PlannedChange['added']; unchangedLines: number } {
  const a = before ?? '';
  let head = 0;
  while (head < a.length && a[head] === after[head]) head++;
  let tail = 0;
  while (tail < a.length - head && a[a.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const inserted = after.slice(head, after.length - tail).replace(/^\r?\n/, '').replace(/\s+$/, '');
  const first = after.slice(0, head).split('\n').length;
  return { added: head + tail < a.length ? [] : inserted.split(/\r?\n/).map((text, i) => ({ line: first + i, text })), unchangedLines: before == null ? 0 : a.split('\n').length };
}

/** Where a write to this path would really land: links in the path and the file itself are followed. */
export function landsAt(file: string): string {
  const missing: string[] = [];
  let p = file;
  while (!fs.lstatSync(p, { throwIfNoEntry: false })) {
    missing.unshift(path.basename(p));
    p = path.dirname(p);
  }
  return path.join(fs.realpathSync(p), ...missing); // a link to nothing throws: it is never written through
}
/** A path inside the project must really be inside it, checked right before every write and removal. */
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
/** One change to host files at a time for this home: several hosts share files, so a lock per host is not enough. */
const LOCK = 'host-connections';

const sameServer = (a: any, b: any) => !!a?.command && a.command === b?.command && stableJson(a.args ?? []) === stableJson(b?.args ?? []) && stableJson(a.env ?? {}) === stableJson(b?.env ?? {});

/* ---------- plan ---------- */

interface Built { plan: ConnectionPlan; artifacts: Artifact[]; writes: Map<string, { before: string | null; after: string }> }

function build(ctx: ConnectContext, m: HostManifest, o: ConnectOptions): Built {
  const { scope } = o;
  const project = scope === 'project' ? (ctx.env.project ?? null) : null;
  if (m.lifecycle === 'discontinued') throw new HostError('unsupported', `${m.title} is discontinued${m.note ? `: ${m.note}` : ''}`);
  if (scope === 'project' && !project) throw new HostError('invalid', 'a project connection needs a project folder');
  if (project && !fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new HostError('invalid', `${project} is not a folder`);
  const id = connectionId(m.id, scope, project);
  const others = listConnections(ctx.home).filter((r) => r.id !== id && r.status === 'connected');
  const notes: string[] = [];
  const wanted = (p: PartKind, byDefault: boolean) => o.parts?.[p] ?? byDefault;
  const parts: Pick<Artifact, 'part' | 'file' | 'address' | 'value'>[] = [];

  const mcp = m.mcp?.[scope];
  if (mcp && wanted('mcp', true)) {
    const file = configFile(m, mcp, ctx.env);
    if (file) parts.push({ part: 'mcp', file, address: { kind: 'mcp', format: mcp.format, key: mcp.key }, value: stdioEntry(mcp, SERVER_NAME, o.server) });
    if (mcp.trust) notes.push(mcp.trust);
  }
  const skillDir = wanted('skill', true) ? resolveLocation(m, m.skills?.[scope]?.dir, ctx.env) : null;
  if (skillDir) parts.push({ part: 'skill', file: path.join(skillDir, SERVER_NAME, 'SKILL.md'), address: { kind: 'skill' }, value: bridgeSkill(o.cli) });
  const hook = m.hooks?.[scope];
  const hooked = !!hook && wanted('hook', true);
  if (hook && hooked) {
    const file = resolveLocation(m, hook.file, ctx.env);
    if (file) parts.push({ part: 'hook', file, address: { kind: 'hook', format: 'json', key: hook.key, ...(hook.create ? { create: hook.create } : {}) }, value: fill(hook.item, { hook: `${o.cli} hook user-prompt --host ${m.id}${hook.contract === 'plain-stdout' ? ' --plain' : ''}` }) });
    if (file && o.observe !== false) for (const ob of hook.observe ?? []) parts.push({ part: 'hook', file, address: { kind: 'hook', format: 'json', key: ob.key }, value: fill(ob.item, { observe: `${o.cli} hook observe` }) });
    if (hook.trust) notes.push(hook.trust);
  }
  // Without a prompt hook, the host's own instruction file is the documented way to make routing part of every task.
  const instructions = m.instructions?.[scope];
  if (instructions && wanted('instructions', !hooked && scope === 'project')) {
    const file = configFile(m, instructions, ctx.env);
    if (file) parts.push({ part: 'instructions', file, address: { kind: 'instructions' }, value: readBlock(addBlock('', INSTRUCTION_BLOCK))! });
    if (instructions.note) notes.push(instructions.note);
  }
  if (!parts.length) throw new HostError('unsupported', `${m.title} has no ${scope}-level place Synaptome can connect to`, m.mcp || m.skills ? `try --scope ${scope === 'project' ? 'user' : 'project'}` : undefined);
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
    const twin = others.flatMap((r) => r.artifacts).find((a) => artifactKey(a) === artifactKey(p));
    if (found !== undefined) {
      // Two hosts may read one file and differ only in optional fields ("type", "tools"): the same server is shared.
      const same = shaOf(found) === shaOf(p.value) || (p.part === 'mcp' && sameServer(found, p.value));
      if (twin && same && shaOf(found) === twin.sha) {
        artifacts.push({ ...p, value: twin.value, sha: twin.sha, created: false });
        if (!changes.some((c) => c.file === p.file)) changes.push({ parts: [p.part], file: p.file, action: 'shared', added: [], unchangedLines: text!.split('\n').length });
        continue;
      }
      throw new HostError('conflict', `${p.file} already has a ${p.part === 'mcp' ? `"${SERVER_NAME}" server` : p.part === 'skill' ? `"${SERVER_NAME}" skill` : `Synaptome ${p.part}`} that ${twin ? 'another connection wrote with different settings' : 'this connection did not write'}; it was left as it is`, 'remove or rename it, then connect again');
    }
    const after = withPart(p, text);
    const art: Artifact = { ...p, sha: shaOf(p.value), created: text == null && !pending };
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

/* ---------- apply ---------- */

/** `failAt` is for crash tests only: stop dead after that many host files were written. */
export function connect(ctx: ConnectContext, m: HostManifest, o: ConnectOptions & { expect?: string; failAt?: number }): { plan: ConnectionPlan; record: ConnectionRecord } {
  const lock = ctx.lock ?? ((_t, fn) => fn());
  return lock(LOCK, () => {
    const id = connectionId(m.id, o.scope, o.scope === 'project' ? (ctx.env.project ?? null) : null);
    const existing = listConnections(ctx.home).find((r) => r.id === id);
    if (existing?.status === 'applying') recover(ctx, existing);
    else if (existing) throw new HostError('already-connected', `${m.title} is already connected here`, 'disconnect it first, or check it with "hosts status"');
    const { plan, artifacts, writes } = build(ctx, m, o);
    if (o.expect && o.expect !== plan.fingerprint) throw new HostError('changed', 'a file changed since the preview, so nothing was written', 'look at the new preview and confirm again');
    const record: ConnectionRecord = { format: 1, id, host: m.id, scope: o.scope, project: plan.project, status: 'applying', at: new Date().toISOString(), home: ctx.home, launcher: o.launcher ?? null, artifacts, dirs: [], journal: [...writes].map(([file, w]) => ({ file, before: w.before == null ? null : Buffer.from(w.before).toString('base64'), afterSha: sha256(w.after) })) };
    writeRecord(ctx.home, record);
    const txn = new Transaction();
    try {
      let n = 0;
      for (const [file, w] of writes) {
        if (o.failAt === n++) process.kill(process.pid, 'SIGKILL');
        if (read(file) !== w.before) throw new HostError('changed', `${file} changed while it was being updated; nothing was written`);
        assertInside(plan.project, file);
        txn.write(file, w.after);
      }
      for (const a of artifacts) if (shaOf(current(a, read(a.file))) !== a.sha) throw new OwnershipError(`${a.file} does not read back as written`, a.file);
    } catch (e) {
      txn.rollback();
      fs.rmSync(recordFile(ctx.home, id), { force: true });
      throw e;
    }
    record.dirs = txn.createdDirs().filter((d) => d !== plan.project);
    record.status = 'connected';
    delete record.journal; // the copies of the person's files are needed only until the change is complete
    writeRecord(ctx.home, record);
    return { plan, record };
  });
}

/** Undoes an interrupted run: files still as it left them go back, files changed since lose only Synaptome's part. */
function recover(ctx: ConnectContext, r: ConnectionRecord): { file: string; result: 'restored' | 'untouched' | 'part-removed' | 'kept' }[] {
  const out: ReturnType<typeof recover> = [];
  for (const j of r.journal ?? []) {
    assertInside(r.project, j.file);
    const now = read(j.file);
    const before = j.before == null ? null : Buffer.from(j.before, 'base64').toString('utf8');
    const txn = new Transaction();
    if (now === before) out.push({ file: j.file, result: 'untouched' });
    else if (now != null && sha256(now) === j.afterSha) {
      if (before == null) txn.remove(j.file);
      else txn.write(j.file, before);
      out.push({ file: j.file, result: 'restored' });
    } else if (now != null) {
      let next: string | null = now;
      for (const a of r.artifacts.filter((x) => x.file === j.file)) if (next != null && shaOf(current(a, next)) === a.sha) next = withoutPart(a, next);
      if (next === now) out.push({ file: j.file, result: 'kept' });
      else {
        if (next == null) txn.remove(j.file);
        else txn.write(j.file, next);
        out.push({ file: j.file, result: 'part-removed' });
      }
    }
  }
  const dirs = new Set<string>();
  for (const j of r.journal ?? []) if (j.before == null) for (let d = path.dirname(j.file), i = 0; i < 4 && d !== r.project && d !== ctx.env.home; d = path.dirname(d), i++) dirs.add(d);
  removeEmptyDirs([...dirs]);
  fs.rmSync(recordFile(ctx.home, r.id), { force: true });
  return out;
}
/** Finishes the undo of every interrupted connection. Safe to run at any time. */
export function recoverConnections(ctx: ConnectContext) {
  const lock = ctx.lock ?? ((_t, fn) => fn());
  return listConnections(ctx.home).filter((r) => r.status === 'applying').map((r) => lock(LOCK, () => ({ id: r.id, host: r.host, files: recover(ctx, r) })));
}

/* ---------- status and removal ---------- */

export interface PartState { part: PartKind; file: string; state: 'ok' | 'changed' | 'missing' | 'unreadable'; shared: boolean; /** How many entries of this part the file holds. */ count: number }
export function connectionState(home: string, r: ConnectionRecord): PartState[] {
  const others = listConnections(home).filter((x) => x.id !== r.id);
  const each = r.artifacts.map((a) => {
    const shared = others.some((x) => x.artifacts.some((y) => artifactKey(y) === artifactKey(a)));
    try {
      const v = current(a, read(a.file));
      return { part: a.part, file: a.file, shared, count: 1, state: v === undefined ? 'missing' as const : shaOf(v) === a.sha ? 'ok' as const : 'changed' as const };
    } catch {
      return { part: a.part, file: a.file, shared, count: 1, state: 'unreadable' as const };
    }
  });
  // Ten handlers in one file are one line for a person; the worst state among them is the one that matters.
  const rank = { ok: 0, changed: 1, missing: 2, unreadable: 3 };
  const out: PartState[] = [];
  for (const p of each) {
    const have = out.find((x) => x.part === p.part && x.file === p.file);
    if (!have) out.push(p);
    else Object.assign(have, { count: have.count + 1, state: rank[p.state] > rank[have.state] ? p.state : have.state });
  }
  return out;
}

export function disconnect(ctx: ConnectContext, id: string, m?: HostManifest): { id: string; removed: string[]; kept: string[]; stillUsed: string[] } {
  const lock = ctx.lock ?? ((_t, fn) => fn());
  const first = listConnections(ctx.home).find((r) => r.id === id);
  if (!first) throw new HostError('not-connected', `there is no connection "${id}"`, 'see "hosts status"');
  return lock(LOCK, () => {
    const all = listConnections(ctx.home);
    const r = all.find((x) => x.id === id);
    if (!r) throw new HostError('not-connected', `there is no connection "${id}"`);
    if (r.status === 'applying') return { id, removed: recover(ctx, r).filter((f) => f.result !== 'untouched').map((f) => f.file), kept: [], stillUsed: [] };
    const removed: string[] = [];
    const kept: string[] = [];
    const stillUsed: string[] = [];
    const txn = new Transaction();
    const heirs: ConnectionRecord[] = [];
    try {
      const texts = new Map<string, string | null>();
      const was = new Map<string, string | null>();
      const remove = new Set<string>();
      for (const a of [...r.artifacts].reverse()) {
        const heir = all.find((x) => x.id !== id && x.artifacts.some((y) => artifactKey(y) === artifactKey(a)));
        if (heir) {
          // The next connection inherits the duty to clean up.
          const b = heir.artifacts.find((y) => artifactKey(y) === artifactKey(a))!;
          b.created ||= a.created;
          heir.dirs = [...new Set([...heir.dirs, ...r.dirs.filter((d) => a.file.startsWith(d))])];
          heirs.push(heir);
          stillUsed.push(a.file);
          continue;
        }
        assertInside(r.project, a.file);
        const text = texts.has(a.file) ? texts.get(a.file)! : read(a.file);
        if (!was.has(a.file)) was.set(a.file, text);
        const v = current(a, text);
        if (v === undefined || text == null) continue; // already gone
        if (shaOf(v) !== a.sha) {
          kept.push(`${a.file} (${a.part} changed since it was added)`);
          continue;
        }
        const next = withoutPart(a, text);
        texts.set(a.file, next);
        if (next == null) remove.add(a.file);
        removed.push(a.address.kind === 'skill' ? a.file : `${a.file} (${a.part})`);
      }
      // The host's own note that the person approved "synaptome" would silently approve any later server of that name.
      const ours = r.artifacts.find((a) => a.part === 'mcp');
      const leaving = ours && !stillUsed.includes(ours.file) && !kept.some((k) => k.startsWith(`${ours.file} (mcp`));
      for (const ap of leaving ? (m?.approvals ?? []) : []) {
        const file = resolveLocation(m!, ap.file, { ...ctx.env, project: r.project ?? undefined });
        const text = file && (texts.has(file) ? texts.get(file)! : read(file));
        if (!file || !text) continue;
        assertInside(r.project, file);
        if (!was.has(file)) was.set(file, text);
        const at = { format: 'json' as const, key: ap.key };
        if (!hasItem(text, at, SERVER_NAME, file)) continue;
        const next = removeItem(text, at, SERVER_NAME, file);
        const mine = r.artifacts.some((a) => a.file === file && a.created) && !Object.keys(parseConfig(next, 'json', file)).length;
        texts.set(file, mine ? null : next);
        if (mine) remove.add(file);
        removed.push(`${file} (the host's approval of "${SERVER_NAME}")`);
      }
      for (const [file, text] of was) if (read(file) !== text) throw new HostError('changed', `${file} changed while it was being updated; nothing was removed`, 'run the command again');
      for (const [file, text] of texts) if (text == null && remove.has(file)) txn.remove(file); else if (text != null && text !== read(file)) txn.write(file, text);
      for (const h of heirs) writeRecord(ctx.home, h);
    } catch (e) {
      txn.rollback();
      throw e;
    }
    removeEmptyDirs(r.dirs);
    fs.rmSync(recordFile(ctx.home, id), { force: true });
    return { id, removed: [...new Set(removed)], kept: [...new Set(kept)], stillUsed: [...new Set(stillUsed)] };
  });
}

