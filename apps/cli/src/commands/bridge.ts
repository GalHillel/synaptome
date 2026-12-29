import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LEGACY, PRODUCT, type Sys, changedByShell, comparablePath, defaultClaudeRoot, emit, envPath, isSealed, samePlace, sealRecord } from '@synaptome/core';
import { withHostLock } from '@synaptome/acquisition';
import { bridgeSkill, connectionState, connectionsLock, firstBridgeSkill, listConnections } from '@synaptome/hosts';
import { OwnershipError, Transaction, jsonText, parseJsonStrict, readJsonStrict, readText, removeEmptyDirs, sameText, sha256, valueSha, withUnrestored, writeAtomic } from '@synaptome/ownership';
import { CliError, EXIT } from '../ctx';
import { placedSkills, removeAllPlaced, resealPlaced } from '../materialize';
import { preplaceForProject } from '../project-skills';

const MARKER = PRODUCT.bridgeFile;

export const launcherPath = () => envPath('LAUNCHER') ?? path.join(envPath('ROOT') ?? process.cwd(), 'apps', 'cli', 'bin', 'synaptome.mjs');

const cliFor = (bin: string, home: string) => `node "${bin.replace(/\\/g, '/')}" --home "${home.replace(/\\/g, '/')}"`;
const serverFor = (bin: string, home: string) => ({ command: 'node', args: [bin, '--home', home, 'mcp'] });

export interface BridgeRecord {
  format: 2;
  status: 'installing' | 'installed';
  home: string;
  launcher: string;
  at: string;
  mcp: { path: string; created: boolean; key: string; sha: string; kept?: FileCopy };
  settings?: FileCopy | null;
  skill: { path: string; sha: string };
  hook: { path: string; created: boolean; event: 'UserPromptSubmit'; command: string } | null;
  observers?: Observers | null;
  statusLine?: StatusLineRecord | null;
  materialize?: boolean;
  inline?: boolean;
  dirs: string[];
}

interface FileCopy { copy: string; original: string; written: string }
interface Observers { path: string; created: boolean; command: string; events: { event: string; matcher: string }[] }
interface StatusLineRecord { path: string; created: boolean; previous: unknown | null; value: unknown }

export const OBSERVED_EVENTS: { event: string; matcher: string }[] = [
  { event: 'SessionStart', matcher: '' },
  { event: 'PreToolUse', matcher: 'Skill|mcp__synaptome__.*' },
  { event: 'PostToolUse', matcher: 'Bash|PowerShell' },
  { event: 'PostToolUseFailure', matcher: 'Skill|mcp__synaptome__.*|Bash|PowerShell' },
  { event: 'PermissionRequest', matcher: '' },
  { event: 'Notification', matcher: '' },
  { event: 'SubagentStart', matcher: '' },
  { event: 'SubagentStop', matcher: '' },
  { event: 'Stop', matcher: '' },
  { event: 'SessionEnd', matcher: '' },
];

const PROMPT_EVENTS: { event: string; matcher?: string }[] = [{ event: 'UserPromptSubmit' }, { event: 'PreToolUse', matcher: 'Agent' }];

const sameValue = (a: unknown, b: unknown) => valueSha(a ?? null) === valueSha(b ?? null);

function addOwnedSettings(s: any, observers: Observers | null, statusLine: StatusLineRecord | null) {
  if (observers) {
    s.hooks ??= {};
    for (const { event, matcher } of observers.events) s.hooks[event] = [...(s.hooks[event] ?? []), { matcher, hooks: [{ type: 'command', command: observers.command, async: true, timeout: 10 }] }];
  }
  if (statusLine) s.statusLine = statusLine.value;
}

function addPromptHook(s: any, command: string) {
  s.hooks ??= {};
  for (const { event, ...matcher } of PROMPT_EVENTS) s.hooks[event] = [...(s.hooks[event] ?? []), { ...matcher, hooks: [{ type: 'command', command, timeout: 20 }] }];
}

const hasHook = (s: any, event: string, command: string) => (s?.hooks?.[event] ?? []).some((e: any) => (e.hooks ?? []).some((h: any) => h.command === command));

function removePromptHook(s: any, command: string) {
  for (const { event } of PROMPT_EVENTS) removeHook(s, event, command);
}

function removeHook(s: any, event: string, command: string) {
  const list: any[] = s.hooks?.[event] ?? [];
  const ours = (e: any) => (e.hooks ?? []).some((h: any) => h.command === command);
  if (!list.some(ours)) return;
  s.hooks[event] = list.map((e) => (ours(e) ? { ...e, hooks: e.hooks.filter((h: any) => h.command !== command) } : e)).filter((e, i) => e.hooks?.length || !ours(list[i]));
  if (!s.hooks[event].length) delete s.hooks[event];
  if (!Object.keys(s.hooks).length) delete s.hooks;
}

function stripOwnedSettings(s: any, observers: Observers | null | undefined, statusLine: StatusLineRecord | null | undefined): string[] {
  const kept: string[] = [];
  for (const { event } of observers?.events ?? []) removeHook(s, event, observers!.command);
  if (statusLine) {
    if (sameValue(s.statusLine, statusLine.value)) {
      if (statusLine.previous == null) delete s.statusLine;
      else s.statusLine = statusLine.previous;
    } else if (s.statusLine !== undefined) kept.push(`${statusLine.path}#statusLine (changed since it was added)`);
  }
  return kept;
}

function statusLineValue(cli: string, previousCommand: string | null) {
  const wrap = previousCommand ? ` --wrap ${Buffer.from(previousCommand, 'utf8').toString('base64url')}` : '';
  return { type: 'command', command: `${cli} hook status-line${wrap}`, padding: 0 };
}

function effectiveStatusLine(localSettings: any, dir: string): string | null {
  const shared = [dir, null].map((d) => {
    try {
      return readJsonStrict(path.join(d ? path.join(d, '.claude') : defaultClaudeRoot(), 'settings.json'));
    } catch {
      return null;
    }
  });
  return [localSettings, ...shared].map((s) => s?.statusLine?.command).find((c): c is string => typeof c === 'string') ?? null;
}

const wrappedIn = (value: unknown): string | null => {
  const w = /--wrap (\S+)/.exec(String((value as any)?.command ?? ''))?.[1];
  return w ? Buffer.from(w, 'base64url').toString('utf8') : null;
};

const copyFile = (home: string, id: string) => path.join(home, 'backups', 'projects', `${id}.json`);

function keepCopy(home: string, before: string, written: string): FileCopy {
  const copy = crypto.randomBytes(12).toString('hex');
  fs.mkdirSync(path.dirname(copyFile(home, copy)), { recursive: true });
  writeAtomic(copyFile(home, copy), before, 0o600);
  return { copy, original: sha256(before), written: sha256(written) };
}

function keptText(home: string, rec: FileCopy | null | undefined, now: string | null): string | null {
  if (!rec || now == null || !sameText(now, rec.written)) return null;
  try {
    const text = fs.readFileSync(copyFile(home, rec.copy), 'utf8');
    return sha256(text) === rec.original ? text : null;
  } catch {
    return null;
  }
}

function dropCopies(home: string, records: (FileCopy | null | undefined)[]): string[] {
  const stay: string[] = [];
  for (const rec of records) {
    if (!rec) continue;
    const file = copyFile(home, rec.copy);
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      stay.push(`${file} (a copy of an earlier file, which could not be deleted: ${e instanceof Error ? e.message : e})`);
    }
  }
  return stay;
}

interface Step { file: string; before: string | null; after: string | null }
const updateFile = (home: string, dir: string) => copyFile(home, `${sha256(comparablePath(dir)).slice(0, 24)}.update`);

function applySteps(home: string, dir: string, txn: Transaction, steps: Step[]) {
  const file = updateFile(home, dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, jsonText(steps.map((s) => ({ file: s.file, before: s.before, after: s.after && sha256(s.after) }))), 0o600, true);
  for (const s of steps) {
    if (readText(s.file) !== s.before) throw new CliError(`${s.file} changed while it was being updated; nothing was written`, EXIT.blocked, 'run the command again');
    if (s.after == null) txn.remove(s.file, s.before);
    else txn.write(s.file, s.after, s.before);
  }
}

function undoCutOffUpdate(home: string, dir: string) {
  const file = updateFile(home, dir);
  const text = readText(file);
  if (text == null) return;
  let steps: Step[];
  try {
    steps = JSON.parse(text);
  } catch {
    throw new CliError(`an earlier update was cut off, and its record ${file} cannot be read`, EXIT.blocked, `look at .mcp.json and .claude in ${dir}, delete the record, and run the command again`);
  }
  const txn = new Transaction();
  for (const s of steps) {
    const now = readText(s.file);
    if (now === s.before || (now && sha256(now)) !== s.after) continue;
    if (s.before == null) txn.remove(s.file, now);
    else txn.write(s.file, s.before, now);
  }
  fs.rmSync(file, { force: true });
}

const alone = <T,>(sys: Sys, dir: string, fn: () => T): T => withHostLock(sys, connectionsLock(sys.home), () => withHostLock(sys, path.join(dir, '.mcp.json'), fn));

function editedHooks(s: any, event: string, command: string): string[] {
  const at = command.lastIndexOf(' hook ') + ' hook '.length;
  const [program, purpose] = [command.slice(0, at), command.slice(at)];
  const other = purpose === 'observe' ? 'user-prompt' : 'observe';
  const list: any[] = (s?.hooks?.[event] ?? []).flatMap((e: any) => e?.hooks ?? []);
  return list.map((h) => h?.command).filter((c) => typeof c === 'string' && c !== command && c.includes(program) && !c.includes(program + other));
}

interface Loaded {
  markerPath: string;
  movedFrom: string | null;
  lost: string | null;
  settings: FileCopy | null;
  home: string | null;
  launcher: string | null;
  mcp: { path: string; created: boolean; sha: string | null; kept?: FileCopy; original?: string; written?: string };
  skill: { path: string; sha: string | null };
  hook: { path: string; created: boolean; command: string } | null;
  observers: Observers | null;
  statusLine: StatusLineRecord | null;
  materialize: boolean;
  inline: boolean;
  dirs: string[];
  status: 'installing' | 'installed';
}

function confine(dir: string, r: Loaded, sealed: boolean): Loaded {
  const before = r.statusLine?.previous as { command?: unknown } | null | undefined;
  const previousHolds = sealed || before == null || before.command === wrappedIn(r.statusLine?.value);
  const settings = path.join(dir, '.claude', 'settings.local.json');
  const ours = (c: unknown): c is string => typeof c === 'string' && /^node "[^"\r\n]+" --home "[^"\r\n]+" hook (user-prompt|observe|status-line)\b/.test(c);
  const inside = (d: unknown) => typeof d === 'string' && !path.relative(dir, path.resolve(d)).startsWith('..') && !path.isAbsolute(path.relative(dir, path.resolve(d)));
  const copy = (c: FileCopy | null | undefined) => (sealed && c && /^[0-9a-f]{24}$/.test(c.copy) ? c : undefined);
  return {
    ...r,
    settings: copy(r.settings) ?? null,
    lost: previousHolds ? null : String(before?.command ?? JSON.stringify(before)),
    mcp: { ...r.mcp, path: path.join(dir, '.mcp.json'), kept: copy(r.mcp.kept), ...(sealed ? {} : { original: undefined, written: undefined }) },
    skill: { ...r.skill, path: path.join(dir, '.claude', 'skills', 'synaptome', 'SKILL.md') },
    hook: r.hook && ours(r.hook.command) ? { ...r.hook, path: settings } : null,
    observers: r.observers && ours(r.observers.command) ? { ...r.observers, path: settings, events: (r.observers.events ?? []).filter((e) => OBSERVED_EVENTS.some((o) => o.event === e?.event)) } : null,
    statusLine: r.statusLine && ours((r.statusLine.value as any)?.command) ? { ...r.statusLine, path: settings, previous: previousHolds ? r.statusLine.previous : null } : null,
    materialize: sealed && r.materialize,
    inline: sealed && r.inline,
    dirs: (r.dirs ?? []).filter(inside),
  };
}
function assertProjectFiles(dir: string) {
  for (const f of [path.join(dir, '.mcp.json'), path.join(dir, '.claude', 'settings.local.json'), path.join(dir, '.claude', 'skills', 'synaptome', 'SKILL.md'), path.join(dir, MARKER), path.join(dir, LEGACY.bridgeFile)]) {
    let p = f;
    while (!fs.existsSync(p)) p = path.dirname(p);
    const rel = path.relative(fs.realpathSync(dir), fs.realpathSync(p));
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new CliError(`${f} leads outside the project through a link; nothing was changed`, EXIT.blocked);
  }
}

function load(dir: string, home: string): Loaded | null {
  const r = loadRaw(dir);
  if (!r) return null;
  const record = readJsonStrict(r.markerPath);
  if (isSealed(home, dir, 'bridge', record)) return confine(dir, r, true);
  const from = typeof record.mcp?.path === 'string' ? path.dirname(record.mcp.path) : null;
  const moved = from && !samePlace(from, dir) && !fs.existsSync(path.join(from, MARKER)) && isSealed(home, from, 'bridge', record) ? from : null;
  return { ...confine(dir, r, !!moved), movedFrom: moved };
}

function loadRaw(dir: string): Loaded | null {
  const markerPath = [MARKER, LEGACY.bridgeFile].map((n) => path.join(dir, n)).find((p) => fs.existsSync(p));
  if (!markerPath) return null;
  const m = readJsonStrict(markerPath);
  const place = m?.format === 2 ? [m.mcp?.path, m.skill?.path] : [m?.mcpPath, m?.skillPath];
  const lists = [m?.dirs, m?.observers?.events].filter((x) => x != null);
  if (place.some((p) => typeof p !== 'string') || !lists.every(Array.isArray)) throw new CliError(`${markerPath} is damaged: it does not name the files of the bridge`, EXIT.blocked, 'put that file back from a copy, or delete it and connect the project again');
  if (m.format === 2) return { markerPath, movedFrom: null, lost: null, settings: m.settings ?? null, home: m.home, launcher: m.launcher, mcp: { path: m.mcp.path, created: m.mcp.created, sha: m.mcp.sha, kept: m.mcp.kept, original: m.mcp.original, written: m.mcp.written }, skill: m.skill, hook: m.hook, observers: m.observers ?? null, statusLine: m.statusLine ?? null, materialize: m.materialize === true, inline: m.inline === true, dirs: m.dirs ?? [], status: m.status };
  const fromHook = m.hook?.command ? /^node "(.+?)" --home "(.+?)"/.exec(m.hook.command) : null;
  return {
    markerPath,
    movedFrom: null,
    lost: null,
    settings: null,
    home: m.home ?? fromHook?.[2] ?? null,
    launcher: m.launcher ?? fromHook?.[1] ?? null,
    mcp: { path: m.mcpPath, created: !!m.createdMcp, sha: null },
    skill: { path: m.skillPath, sha: null },
    hook: m.hook ? { path: m.hook.settingsPath, created: !!m.hook.createdSettings, command: m.hook.command } : null,
    observers: null,
    statusLine: null,
    materialize: false,
    inline: false,
    dirs: [],
    status: 'installed',
  };
}

function mcpOriginal(home: string, rec: Loaded): string | null {
  const now = readText(rec.mcp.path);
  if (now != null && rec.mcp.original != null && rec.mcp.written != null && sameText(now, rec.mcp.written)) return rec.mcp.original;
  return keptText(home, rec.mcp.kept, now);
}

function mcpEntryIsOurs(rec: Loaded, entry: any): boolean {
  if (!entry) return false;
  if (rec.mcp.sha) return valueSha(entry) === rec.mcp.sha;
  const args: string[] = entry.args ?? [];
  return entry.command === 'node' && args.at(-1) === 'mcp' && (!rec.home || args.some((a) => path.resolve(a) === path.resolve(rec.home!))) && Object.keys(entry).every((k) => ['command', 'args'].includes(k));
}

function skillIsOurs(rec: Loaded, content: string): boolean {
  if (rec.skill.sha) return sameText(content, rec.skill.sha);
  if (!rec.launcher || !rec.home) return false;
  const written = firstBridgeSkill(cliFor(rec.launcher, rec.home));
  return content === written || content === written.replace(/\n/g, '\r\n');
}

const NOT_WRITTEN = 'not-written';
const wasWritten = (part: { sha: string | null }) => part.sha !== NOT_WRITTEN;

const projectDirs = (dir: string) => [path.join(dir, '.claude', 'skills', 'synaptome'), path.join(dir, '.claude', 'skills'), path.join(dir, '.claude')];

function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof OwnershipError) throw new CliError(e.message, EXIT.blocked, 'nothing was changed; fix or remove that file and run the command again');
    throw e;
  }
}

function startable(p: string): string {
  if (changedByShell(p)) throw new CliError(`${p} has a character that a shell replaces, so the hooks would not start`, EXIT.blocked, 'move it to a path without $, `, ", % and \\');
  return p;
}

export function hooksOfHost(home: string, projectDir: string) {
  const connection = listConnections(home).find((r) => r.host === 'claude-code' && r.status === 'connected' && !!r.project && samePlace(r.project, projectDir) && r.artifacts.some((a) => a.part === 'hook'));
  if (!connection) return null;
  const parts = connectionState(home, connection).map((p) => ({ name: p.part === 'hook' ? 'prompt hook' : p.part, state: p.state }));
  return { parts, undo: `${PRODUCT.bin} hosts disconnect claude-code --project "${connection.project}"` };
}

export function bridgeInit(sys: Sys, projectDir: string, opts: { hook: boolean; mcp?: boolean; observe?: boolean; statusLine?: boolean; materialize?: boolean; inline?: boolean }) {
  const dir = path.resolve(projectDir);
  return guard(() => alone(sys, dir, () => {
    if (!fs.existsSync(dir)) throw new CliError(`Directory does not exist: ${dir}`, EXIT.notFound);
    if (opts.materialize && !opts.hook) throw new CliError('--materialize needs the prompt hook', EXIT.usage, 'drop --no-hook, or drop --materialize');
    if (opts.inline && !opts.hook) throw new CliError('--inline needs the prompt hook', EXIT.usage, 'drop --no-hook, or drop --inline');
    const mcpPath = path.join(dir, '.mcp.json');
    const skillPath = path.join(dir, '.claude', 'skills', 'synaptome', 'SKILL.md');
    const settingsPath = path.join(dir, '.claude', 'settings.local.json');
    const served = opts.mcp ?? !opts.hook;
    assertProjectFiles(dir);
    if (load(dir, sys.home)) throw new CliError(`Bridge already initialised in ${dir}`, EXIT.blocked, `check it: ${PRODUCT.bin} bridge status "${dir}"`);
    const connected = opts.hook || opts.observe !== false ? hooksOfHost(sys.home, dir) : null;
    if (connected) throw new CliError(`${dir} is already connected by "hosts connect", so a bridge would run every hook twice`, EXIT.blocked, `disconnect it first: ${connected.undo}`);
    if (served && fs.existsSync(skillPath)) throw new CliError(`${skillPath} already exists`, EXIT.blocked, 'Synaptome does not overwrite existing project files');

    const mcpNow = served ? readText(mcpPath) : null;
    const mcp = mcpNow == null ? null : parseJsonStrict(mcpNow, mcpPath);
    if (mcp?.mcpServers?.[PRODUCT.mcpName]) throw new CliError(`${mcpPath} already defines a "${PRODUCT.mcpName}" server`, EXIT.blocked);
    const touchesSettings = opts.hook || opts.observe !== false || !!opts.statusLine;
    const settingsNow = touchesSettings ? readText(settingsPath) : null;
    const settings = settingsNow == null ? null : parseJsonStrict(settingsNow, settingsPath);

    const bin = startable(launcherPath());
    const cli = cliFor(bin, startable(sys.home));
    const server = serverFor(bin, sys.home);
    const hookCommand = `${cli} hook user-prompt`;
    const skillText = bridgeSkill(cli);
    const record: BridgeRecord = {
      format: 2,
      status: 'installing',
      home: sys.home,
      launcher: bin,
      at: new Date().toISOString(),
      mcp: { path: mcpPath, created: served && !mcp, key: PRODUCT.mcpName, sha: served ? valueSha(server) : NOT_WRITTEN },
      skill: { path: skillPath, sha: served ? sha256(skillText) : NOT_WRITTEN },
      hook: opts.hook ? { path: settingsPath, created: !settings, event: 'UserPromptSubmit', command: hookCommand } : null,
      observers: opts.observe !== false ? { path: settingsPath, created: !settings, command: `${cli} hook observe`, events: OBSERVED_EVENTS } : null,
      statusLine: opts.statusLine ? { path: settingsPath, created: !settings, previous: settings?.statusLine ?? null, value: statusLineValue(cli, effectiveStatusLine(settings, dir)) } : null,
      ...(opts.materialize ? { materialize: true } : {}),
      ...(opts.inline ? { inline: true } : {}),
      dirs: [],
    };
    const markerPath = path.join(dir, MARKER);
    const nextMcp = mcp ?? { mcpServers: {} };
    nextMcp.mcpServers = { ...(nextMcp.mcpServers ?? {}), [PRODUCT.mcpName]: server };
    const mcpText = jsonText(nextMcp);
    const txn = new Transaction();
    try {
      if (mcpNow != null) record.mcp.kept = keepCopy(sys.home, mcpNow, mcpText);
      let settingsText: string | null = null;
      if (touchesSettings) {
        const s = settings ?? {};
        if (opts.hook) addPromptHook(s, hookCommand);
        addOwnedSettings(s, record.observers ?? null, record.statusLine ?? null);
        settingsText = jsonText(s);
        if (settingsNow != null) record.settings = keepCopy(sys.home, settingsNow, settingsText);
      }
      txn.write(markerPath, jsonText(sealRecord(sys.home, dir, 'bridge', record)));
      if (served) {
        txn.write(mcpPath, mcpText, mcpNow);
        txn.write(skillPath, skillText, null);
      }
      if (settingsText != null) txn.write(settingsPath, settingsText, settingsNow);
      record.dirs = txn.createdDirs().filter((d) => d !== dir);
      record.status = 'installed';
      txn.write(markerPath, jsonText(sealRecord(sys.home, dir, 'bridge', record)));
    } catch (e) {
      dropCopies(sys.home, [record.settings, record.mcp.kept]);
      throw withUnrestored(e, txn.rollback());
    }
    emit(sys.db, 'bridge.initialised', dir, { ...(served ? { mcpPath, skillPath } : {}), hook: !!record.hook, launcher: bin });
    const preplaced = opts.materialize ? preplaceSafely(sys, dir) : null;
    return { dir, mcpPath: served ? mcpPath : null, skillPath: served ? skillPath : null, createdMcp: record.mcp.created, hook: record.hook, preplaced };
  }));
}

export interface BridgeRemoval {
  dir: string;
  removed: string[];
  kept: string[];
}

export function bridgeRemove(sys: Sys, projectDir: string): BridgeRemoval {
  const dir = path.resolve(projectDir);
  return guard(() => alone(sys, dir, () => {
    if (fs.existsSync(dir)) assertProjectFiles(dir);
    undoCutOffUpdate(sys.home, dir);
    const rec = load(dir, sys.home);
    if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
    const mcpNow = wasWritten(rec.mcp) ? readText(rec.mcp.path) : null;
    const mcp = mcpNow == null ? null : parseJsonStrict(mcpNow, rec.mcp.path);
    const settingsFile = rec.hook?.path ?? rec.observers?.path ?? rec.statusLine?.path ?? null;
    const settingsNow = settingsFile && readText(settingsFile);
    const settings = settingsFile && settingsNow != null ? parseJsonStrict(settingsNow, settingsFile) : null;
    const settingsCreated = !!(rec.hook?.created || rec.observers?.created || rec.statusLine?.created);
    const original = keptText(sys.home, rec.settings, settingsNow);
    const mcpBefore = mcpOriginal(sys.home, rec);
    const removed: string[] = [];
    const kept: string[] = [];
    const txn = new Transaction();
    try {
      if (mcp) {
        let changed = false;
        for (const key of [PRODUCT.mcpName, LEGACY.mcpName]) {
          const entry = mcp.mcpServers?.[key];
          if (!entry) continue;
          if (mcpEntryIsOurs(rec, entry)) {
            delete mcp.mcpServers[key];
            changed = true;
            removed.push(`${rec.mcp.path}#${key}`);
          } else kept.push(`${rec.mcp.path}#${key} (changed since it was added)`);
        }
        const onlySkeleton = Object.keys(mcp).every((k) => k === 'mcpServers') && !Object.keys(mcp.mcpServers ?? {}).length;
        if (rec.mcp.created && onlySkeleton) {
          txn.remove(rec.mcp.path, mcpNow);
          removed.push(rec.mcp.path);
        } else if (mcpBefore != null) txn.write(rec.mcp.path, mcpBefore, mcpNow);
        else if (changed) txn.write(rec.mcp.path, jsonText(mcp), mcpNow);
      }
      const skillNow = wasWritten(rec.skill) ? readText(rec.skill.path) : null;
      if (skillNow != null) {
        if (skillIsOurs(rec, skillNow)) {
          txn.remove(rec.skill.path, skillNow);
          removed.push(rec.skill.path);
        } else kept.push(`${rec.skill.path} (edited)`);
      }
      if (settingsFile && settings) {
        const before = JSON.stringify(settings);
        if (rec.hook) removePromptHook(settings, rec.hook.command);
        const watched = [...(rec.hook ? PROMPT_EVENTS.map(({ event }) => ({ event, command: rec.hook!.command })) : []), ...(rec.observers?.events ?? []).map(({ event }) => ({ event, command: rec.observers!.command }))];
        kept.push(...watched.filter((w) => editedHooks(settings, w.event, w.command).length).map((w) => `${settingsFile}#${w.event} (changed since it was added)`));
        kept.push(...stripOwnedSettings(settings, rec.observers, rec.statusLine));
        if (rec.lost != null) kept.push(`${settingsFile}#statusLine (the record names an earlier status line but cannot be trusted, so it was not put back: ${rec.lost})`);
        if (JSON.stringify(settings) !== before) removed.push(`${settingsFile} (Synaptome's hooks${rec.statusLine ? ' and status line' : ''})`);
        if (original != null) txn.write(settingsFile, original, settingsNow);
        else if (settingsCreated && !Object.keys(settings).length) txn.remove(settingsFile, settingsNow);
        else if (JSON.stringify(settings) !== before) txn.write(settingsFile, jsonText(settings), settingsNow);
      }
      const placed = removeAllPlaced(dir);
      removed.push(...placed.removed.map((n) => path.join(dir, '.claude', 'skills', n, 'SKILL.md')));
      kept.push(...placed.kept);
      txn.remove(rec.markerPath);
    } catch (e) {
      throw withUnrestored(e, txn.rollback());
    }
    kept.push(...dropCopies(sys.home, [rec.settings, rec.mcp.kept]));
    removeEmptyDirs([...rec.dirs, ...projectDirs(dir)]);
    for (const d of [dir, ...(rec.movedFrom ? [rec.movedFrom] : [])]) emit(sys.db, 'bridge.removed', d, { kept });
    return { dir, removed, kept };
  }));
}

export interface BridgeState {
  dir: string;
  connected: boolean;
  format: 1 | 2 | null;
  status: 'installing' | 'installed' | null;
  home: string | null;
  launcher: string | null;
  launcherExists: boolean;
  movedFrom: string | null;
  parts: { name: string; state: 'ok' | 'missing' | 'changed' }[];
}

export function bridgeStatus(projectDir: string, home: string): BridgeState {
  const dir = path.resolve(projectDir);
  const rec = load(dir, home);
  if (!rec) return { dir, connected: false, format: null, status: null, home: null, launcher: null, launcherExists: false, movedFrom: null, parts: [] };
  const format = rec.mcp.sha ? 2 : 1;
  let mcp: any = null;
  try {
    mcp = fs.existsSync(rec.mcp.path) ? readJsonStrict(rec.mcp.path) : null;
  } catch {
    mcp = null;
  }
  const entry = mcp?.mcpServers?.[PRODUCT.mcpName] ?? mcp?.mcpServers?.[LEGACY.mcpName];
  const parts: BridgeState['parts'] = [
    ...(wasWritten(rec.mcp) ? [{ name: 'MCP server entry', state: !entry ? 'missing' as const : mcpEntryIsOurs(rec, entry) ? 'ok' as const : 'changed' as const }] : []),
    ...(wasWritten(rec.skill) ? [{ name: 'bridge skill', state: !fs.existsSync(rec.skill.path) ? 'missing' as const : skillIsOurs(rec, fs.readFileSync(rec.skill.path, 'utf8')) ? 'ok' as const : 'changed' as const }] : []),
  ];
  if (rec.hook) {
    let present = false;
    let edited = false;
    try {
      const s = readJsonStrict(rec.hook.path);
      edited = editedHooks(s, 'UserPromptSubmit', rec.hook.command).length > 0;
      present = hasHook(s, 'UserPromptSubmit', rec.hook.command);
    } catch {
      present = false;
    }
    parts.push({ name: 'prompt hook', state: present ? 'ok' : edited ? 'changed' : 'missing' });
  }
  if (rec.observers || rec.statusLine) {
    let s: any = null;
    try {
      s = readJsonStrict((rec.observers ?? rec.statusLine)!.path);
    } catch {
      s = null;
    }
    if (rec.observers) {
      const found = rec.observers.events.filter(({ event }) => hasHook(s, event, rec.observers!.command)).length;
      const edited = rec.observers.events.filter(({ event }) => editedHooks(s, event, rec.observers!.command).length).length;
      parts.push({ name: `observer hooks (${found}/${rec.observers.events.length})`, state: found === rec.observers.events.length ? 'ok' : found + edited >= rec.observers.events.length ? 'changed' : 'missing' });
    }
    if (rec.statusLine) parts.push({ name: 'status line', state: s?.statusLine === undefined ? 'missing' : sameValue(s.statusLine, rec.statusLine.value) ? 'ok' : 'changed' });
  }
  if (rec.inline) parts.push({ name: 'inline core (on)', state: 'ok' });
  if (rec.materialize) {
    const p = placedSkills(dir, home);
    parts.push({ name: `task skills (${p.length} placed${p.some((x) => x.state === 'changed') ? ', some edited' : ''})`, state: p.some((x) => x.state === 'changed') ? 'changed' : 'ok' });
  }
  return { dir, connected: true, format, status: rec.status, home: rec.home, launcher: rec.launcher, launcherExists: !!rec.launcher && fs.existsSync(rec.launcher), movedFrom: rec.movedFrom, parts };
}

export function bridgeUpdate(sys: Sys, projectDir: string, opts: { observe?: boolean; materialize?: boolean; inline?: boolean } = {}): { dir: string; updated: string[]; kept: string[] } {
  const dir = path.resolve(projectDir);
  return guard(() => alone(sys, dir, () => {
    if (fs.existsSync(dir)) assertProjectFiles(dir);
    undoCutOffUpdate(sys.home, dir);
    const rec = load(dir, sys.home);
    if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
    const mcpText = readText(rec.mcp.path);
    const mcp = wasWritten(rec.mcp) && mcpText != null ? parseJsonStrict(mcpText, rec.mcp.path) : null;
    const settingsFile = rec.hook?.path ?? rec.observers?.path ?? rec.statusLine?.path ?? path.join(dir, '.claude', 'settings.local.json');
    const settingsBefore = readText(settingsFile);
    const settingsExisted = settingsBefore != null;
    const settings = settingsBefore == null ? null : parseJsonStrict(settingsBefore, settingsFile);
    const bin = startable(launcherPath());
    const cli = cliFor(bin, startable(sys.home));
    const server = serverFor(bin, sys.home);
    const hookCommand = `${cli} hook user-prompt`;
    const skillText = bridgeSkill(cli);
    const mcpBefore = mcpOriginal(sys.home, rec);
    let mcpCopy = mcpBefore != null && !rec.mcp.original ? rec.mcp.kept : undefined;
    let settingsCopy = keptText(sys.home, rec.settings, settingsBefore) != null ? rec.settings : null;
    const newCopies: FileCopy[] = [];
    const keep = (before: string, after: string) => {
      const c = keepCopy(sys.home, before, after);
      newCopies.push(c);
      return c;
    };
    const steps: Step[] = [];
    const updated: string[] = [];
    const kept: string[] = [];
    const txn = new Transaction();
    try {
      const nextMcp = mcp ?? { mcpServers: {} };
      const entry = nextMcp.mcpServers?.[PRODUCT.mcpName];
      const earlier = nextMcp.mcpServers?.[LEGACY.mcpName];
      const renamed = !!earlier && mcpEntryIsOurs(rec, earlier);
      if (renamed) delete nextMcp.mcpServers[LEGACY.mcpName];
      let mcpSha = valueSha(server);
      if (!wasWritten(rec.mcp)) mcpSha = NOT_WRITTEN;
      else if (!entry || mcpEntryIsOurs(rec, entry)) {
        if (!entry || renamed || valueSha(entry) !== valueSha(server)) {
          nextMcp.mcpServers = { ...(nextMcp.mcpServers ?? {}), [PRODUCT.mcpName]: server };
          const after = jsonText(nextMcp);
          steps.push({ file: rec.mcp.path, before: mcpText, after });
          if (mcpCopy) mcpCopy = { ...mcpCopy, written: sha256(after) };
          else if (mcpBefore != null) mcpCopy = keep(mcpBefore, after);
          updated.push(`${rec.mcp.path}#${PRODUCT.mcpName}`);
        }
      } else {
        kept.push(`${rec.mcp.path}#${PRODUCT.mcpName} (changed since it was added)`);
        mcpSha = 'changed-by-user';
      }
      const skillNow = fs.existsSync(rec.skill.path) ? fs.readFileSync(rec.skill.path, 'utf8') : null;
      let skillSha = sha256(skillText);
      if (!wasWritten(rec.skill)) skillSha = NOT_WRITTEN;
      else if (skillNow == null || skillIsOurs(rec, skillNow)) {
        if (skillNow !== skillText) {
          steps.push({ file: rec.skill.path, before: skillNow, after: skillText });
          updated.push(rec.skill.path);
        }
      } else {
        kept.push(`${rec.skill.path} (edited)`);
        skillSha = 'changed-by-user';
      }
      const hook = rec.hook ? { path: rec.hook.path, created: rec.hook.created || !settingsExisted, event: 'UserPromptSubmit' as const, command: hookCommand } : null;
      const s = settings ?? {};
      const before = JSON.stringify(s);
      if (rec.hook) {
        const present = PROMPT_EVENTS.every(({ event }) => hasHook(s, event, rec.hook!.command));
        const edited = PROMPT_EVENTS.filter(({ event }) => editedHooks(s, event, rec.hook!.command).length);
        if (edited.length) kept.push(...edited.map(({ event }) => `${settingsFile}#${event} (changed since it was added)`));
        else if (rec.hook.command !== hookCommand || !present) {
          removePromptHook(s, rec.hook.command);
          addPromptHook(s, hookCommand);
        }
      }
      const wantObserve = opts.observe ?? !!rec.observers;
      const observers: Observers | null = wantObserve ? { path: settingsFile, created: !!(rec.observers?.created || rec.hook?.created || !settingsExisted), command: `${cli} hook observe`, events: OBSERVED_EVENTS } : null;
      let statusLine: StatusLineRecord | null = rec.statusLine;
      if (rec.statusLine && sameValue(s.statusLine, rec.statusLine.value)) {
        statusLine = { ...rec.statusLine, value: statusLineValue(cli, wrappedIn(rec.statusLine.value)) };
      } else if (rec.statusLine) kept.push(`${rec.statusLine.path}#statusLine (changed since it was added)`);
      kept.push(...stripOwnedSettings(s, rec.observers, null));
      const editedEvents = (rec.observers?.events ?? []).filter(({ event }) => editedHooks(s, event, rec.observers!.command).length).map((e) => e.event);
      kept.push(...editedEvents.map((e) => `${settingsFile}#${e} (changed since it was added)`));
      addOwnedSettings(s, observers && { ...observers, events: observers.events.filter((e) => !editedEvents.includes(e.event)) }, null);
      if (statusLine && rec.statusLine && sameValue(s.statusLine, rec.statusLine.value)) s.statusLine = statusLine.value;
      if (JSON.stringify(s) !== before) {
        const untouched = settingsCopy ? keptText(sys.home, settingsCopy, settingsBefore) : rec.hook || rec.observers || rec.statusLine ? null : settingsBefore;
        const ours = rec.hook?.created || rec.observers?.created || rec.statusLine?.created;
        const empty = !!ours && !Object.keys(s).length;
        const after = untouched != null && !hook && !observers && !statusLine ? untouched : jsonText(s);
        steps.push({ file: settingsFile, before: settingsBefore, after: empty ? null : after });
        if (untouched === after) settingsCopy = null;
        else if (settingsCopy) settingsCopy = { ...settingsCopy, written: sha256(after) };
        else if (untouched != null) settingsCopy = keep(untouched, after);
        updated.push(`${settingsFile} (Synaptome's hooks${statusLine ? ' and status line' : ''})`);
      }
      const record: BridgeRecord = { format: 2, status: 'installed', home: sys.home, launcher: bin, at: new Date().toISOString(), mcp: { path: rec.mcp.path, created: rec.mcp.created || (wasWritten(rec.mcp) && !mcp), key: PRODUCT.mcpName, sha: mcpSha, ...(mcpCopy ? { kept: mcpCopy } : {}) }, ...(settingsCopy ? { settings: settingsCopy } : {}), skill: { path: rec.skill.path, sha: skillSha }, hook, observers, statusLine, dirs: [...new Set([...rec.dirs, ...txn.createdDirs()])] };
      const wantMaterialize = opts.materialize ?? rec.materialize;
      if (wantMaterialize && !hook) throw new CliError('--materialize needs the prompt hook', EXIT.usage);
      if (wantMaterialize) record.materialize = true;
      if (wantMaterialize !== rec.materialize) updated.push(`task skills ${wantMaterialize ? 'enabled' : 'disabled'}`);
      const wantInline = opts.inline ?? rec.inline;
      if (wantInline && !hook) throw new CliError('--inline needs the prompt hook', EXIT.usage);
      if (wantInline) record.inline = true;
      if (wantInline !== rec.inline) updated.push(`inline core ${wantInline ? 'enabled' : 'disabled'}`);
      const markerPath = path.join(dir, MARKER);
      steps.push({ file: markerPath, before: readText(markerPath), after: jsonText(sealRecord(sys.home, dir, 'bridge', record)) });
      if (rec.markerPath !== markerPath) steps.push({ file: rec.markerPath, before: readText(rec.markerPath), after: null });
      applySteps(sys.home, dir, txn, steps);
      fs.rmSync(updateFile(sys.home, dir), { force: true });
    } catch (e) {
      const left = txn.rollback();
      if (!left.length) {
        fs.rmSync(updateFile(sys.home, dir), { force: true });
        dropCopies(sys.home, newCopies);
      }
      throw withUnrestored(e, left);
    }
    kept.push(...dropCopies(sys.home, [settingsCopy ? null : rec.settings, mcpCopy ? null : rec.mcp.kept]));
    if (rec.lost != null) kept.push(`${settingsFile}#statusLine (the record names an earlier status line but cannot be trusted: ${rec.lost})`);
    if (rec.movedFrom) {
      resealPlaced(sys, dir, rec.movedFrom);
      emit(sys.db, 'bridge.removed', rec.movedFrom, { by: 'moved', to: dir });
    }
    if (opts.materialize === false && rec.materialize) kept.push(...removeAllPlaced(dir).kept);
    if (opts.materialize === true && !rec.materialize) {
      const p = preplaceSafely(sys, dir);
      updated.push(...p.placed.map((x) => `task skill ${x.skill} placed (project profile)`));
    }
    emit(sys.db, 'bridge.updated', dir, { updated, kept, launcher: bin });
    return { dir, updated, kept };
  }));
}

function withoutHelpers(rec: Loaded): boolean {
  if (!rec.hook) return false;
  try {
    const s = readJsonStrict(rec.hook.path);
    return hasHook(s, 'UserPromptSubmit', rec.hook.command) && !hasHook(s, 'PreToolUse', rec.hook.command) && !editedHooks(s, 'PreToolUse', rec.hook.command).length;
  } catch {
    return false;
  }
}

function isOld(rec: Loaded): boolean {
  if (!rec.launcher || !rec.home) return false;
  const text = bridgeSkill(cliFor(rec.launcher, rec.home));
  const now = fs.existsSync(rec.skill.path) ? fs.readFileSync(rec.skill.path, 'utf8') : null;
  const oldText = now != null && skillIsOurs(rec, now) && !sameText(now, sha256(text));
  return oldText || withoutHelpers(rec) || (!!rec.observers && valueSha(rec.observers.events) !== valueSha(OBSERVED_EVENTS));
}

export interface BridgedProject { dir: string; present: boolean; launcher: string | null; home: string | null; old: boolean }

export function bridgedProjects(sys: Sys): BridgedProject[] {
  const last = new Map<string, { dir: string; type: string }>();
  for (const e of sys.db.all<{ type: string; subject: string }>("SELECT type, subject FROM events WHERE type IN ('bridge.initialised','bridge.adopted','bridge.updated','bridge.removed') ORDER BY id")) last.set(comparablePath(e.subject), { dir: last.get(comparablePath(e.subject))?.dir ?? e.subject, type: e.type });
  return [...last.values()].filter((e) => e.type !== 'bridge.removed').flatMap(({ dir }): BridgedProject[] => {
    let rec: Loaded | null = null;
    try {
      rec = load(dir, sys.home);
    } catch {
      rec = null;
    }
    if (!rec) return [{ dir, present: false, launcher: null, home: null, old: false }];
    return rec.home && !samePlace(rec.home, sys.home) ? [] : [{ dir, present: true, launcher: rec.launcher, home: rec.home, old: isOld(rec) }];
  });
}

export function bridgeAdopt(sys: Sys, projectDir: string) {
  const dir = path.resolve(projectDir);
  const rec = load(dir, sys.home);
  if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
  if (rec.home && !samePlace(rec.home, sys.home)) throw new CliError(`That bridge belongs to another home (${rec.home})`, EXIT.blocked, `run the command with --home "${rec.home}"`);
  if (!bridgedProjects(sys).some((b) => samePlace(b.dir, dir))) emit(sys.db, 'bridge.adopted', dir, { format: rec.mcp.sha ? 2 : 1 });
  return dir;
}

export type Preplaced = { placed: { capabilityId: string; skill: string }[]; skipped: { capabilityId: string; reason: string }[]; evidence: string[]; error?: string };

function preplaceSafely(sys: Sys, dir: string): Preplaced {
  try {
    const r = preplaceForProject(sys, dir);
    emit(sys.db, 'bridge.skills-placed', dir, { placed: r.placed.map((p) => p.skill), source: 'profile' });
    return { placed: r.placed, skipped: r.skipped, evidence: r.profile.evidence };
  } catch (e) {
    return { placed: [], skipped: [], evidence: [], error: (e as Error).message };
  }
}

export function bridgeRefresh(sys: Sys, projectDir: string): Preplaced & { dir: string } {
  const dir = path.resolve(projectDir);
  const rec = load(dir, sys.home);
  if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
  if (!rec.materialize) throw new CliError('Task skills are off for this project', EXIT.blocked, `turn them on: ${PRODUCT.bin} bridge update "${dir}" --materialize`);
  return { dir, ...preplaceSafely(sys, dir) };
}
