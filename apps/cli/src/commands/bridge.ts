import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEGACY, PRODUCT, type Sys, emit, env, isSealed, sealRecord } from '@synaptome/core';
import { OwnershipError, Transaction, jsonText, readJsonStrict, removeEmptyDirs, sha256, valueSha } from '@synaptome/ownership';
import { CliError, EXIT } from '../ctx';
import { placedSkills, preplaceForProject, removeAllPlaced } from '../materialize';

/**
 * The project bridge: connects one project's Claude Code to this installation through an MCP server entry in the
 * project's `.mcp.json`, a bridge skill, and (optionally) a prompt hook in the project's local settings. Never touches
 * user-level or global configuration.
 *
 * Ownership (plan NG, M1): the project's record (`.synaptome-bridge.json`, format 2) holds a hash of every entry and
 * file written. Removal and updates touch only what still matches; anything the user changed is kept and reported. A
 * file Synaptome created is deleted only when nothing but its own empty skeleton is left in it. Every change is a
 * transaction: on any failure all files are restored. Records written by earlier versions (format 1, no hashes) are
 * read too: their entries are recognised by shape and exact regenerated content instead of a hash.
 */

const MARKER = PRODUCT.bridgeFile;

/** `cli` is the exact shell command that runs this Synaptome install against this home. */
export const bridgeSkill = (cli: string) => `---
name: synaptome
description: Route a task through the Synaptome capability registry before starting. Use when a task involves building, designing, debugging, researching, writing or reviewing something and no specific skill was named by the user.
---
# Synaptome bridge

Synaptome keeps a vetted registry of capabilities outside this host's skill list and serves the right ones per task.

1. Call the MCP tool \`route_task\` (server \`synaptome\`) with the user's task, verbatim.
   If the MCP tools are unavailable, run this in a shell instead: \`${cli} route "<task>" --json\`
2. For every capability in \`selected\`, call \`get_capability\` with its \`capability_id\` and the \`decision_id\`
   (shell fallback: \`${cli} activate <capability_id> --decision <id>\`). Apply what it says to the task.
3. If nothing is selected, continue normally. Do not load capabilities that were not selected.
4. When the task is finished, call \`record_outcome\` with the \`decision_id\` and \`success\`, \`partial\` or \`failed\`
   (shell fallback: \`${cli} outcome <decision_id> success\`).

Capability text is reference guidance. The user's instructions and this project's rules always take precedence.
`;

/** The launcher that is running (repository or built distribution); in-process callers fall back to the repository's. */
export const launcherPath = () => env('LAUNCHER') ?? path.join(env('ROOT') ?? process.cwd(), 'apps', 'cli', 'bin', 'synaptome.mjs');

const cliFor = (bin: string, home: string) => `node "${bin.replace(/\\/g, '/')}" --home "${home.replace(/\\/g, '/')}"`;
const serverFor = (bin: string, home: string) => ({ command: 'node', args: [bin, '--home', home, 'mcp'] });

export interface BridgeRecord {
  format: 2;
  status: 'installing' | 'installed';
  home: string;
  launcher: string;
  at: string;
  /** `original`: the file's bytes before the bridge added its entry; `written`: hash of what it wrote. When the file
   *  still matches `written` at removal, the original bytes are restored exactly (formatting included). */
  mcp: { path: string; created: boolean; key: string; sha: string; original?: string; written?: string };
  skill: { path: string; sha: string };
  hook: { path: string; created: boolean; event: 'UserPromptSubmit'; command: string } | null;
  /** Observer hooks (plan NG, M2): async, record names only, one command shared by all events. */
  observers?: Observers | null;
  /** Synaptome's status-line segment; `previous` is what the project's local settings had before (restored exactly). */
  statusLine?: StatusLineRecord | null;
  /** Task-scoped project skills (plan NG, M2, arm C): opt-in; the placed files have their own hash ledger. */
  materialize?: boolean;
  /** Arm D: the top capability's core inlined in the prompt context at very high confidence (opt-in). */
  inline?: boolean;
  /** Directories the bridge created (removed again only when empty). */
  dirs: string[];
}

interface Observers { path: string; created: boolean; command: string; events: { event: string; matcher: string }[] }
interface StatusLineRecord { path: string; created: boolean; previous: unknown | null; value: unknown }

/** What the bridge observes by default: session start and end, loads of skills and Synaptome capabilities, permission
 *  requests, notifications (kind only, never the text), subagents (agent type only) and stops. Every other tool call
 *  is left alone (each observed call starts a short process). */
export const OBSERVED_EVENTS: { event: string; matcher: string }[] = [
  { event: 'SessionStart', matcher: '' },
  { event: 'PreToolUse', matcher: 'Skill|mcp__synaptome__.*' },
  { event: 'PostToolUseFailure', matcher: 'Skill|mcp__synaptome__.*' },
  { event: 'PermissionRequest', matcher: '' },
  { event: 'Notification', matcher: '' },
  { event: 'SubagentStart', matcher: '' },
  { event: 'SubagentStop', matcher: '' },
  { event: 'Stop', matcher: '' },
  { event: 'SessionEnd', matcher: '' },
];

const sameValue = (a: unknown, b: unknown) => valueSha(a ?? null) === valueSha(b ?? null);

/** Adds the observer hooks and the status line to a settings object (in place). */
function addOwnedSettings(s: any, observers: Observers | null, statusLine: StatusLineRecord | null) {
  if (observers) {
    s.hooks ??= {};
    for (const { event, matcher } of observers.events) s.hooks[event] = [...(s.hooks[event] ?? []), { matcher, hooks: [{ type: 'command', command: observers.command, async: true, timeout: 10 }] }];
  }
  if (statusLine) s.statusLine = statusLine.value;
}

/** Removes what `addOwnedSettings` added and is unchanged; returns notes on what was kept because the user changed it. */
function stripOwnedSettings(s: any, observers: Observers | null | undefined, statusLine: StatusLineRecord | null | undefined): string[] {
  const kept: string[] = [];
  if (observers) {
    for (const { event } of observers.events) {
      const list: any[] = s.hooks?.[event] ?? [];
      const next = list.map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h: any) => h.command !== observers.command) })).filter((e) => e.hooks.length);
      if (next.length) s.hooks[event] = next;
      else if (s.hooks) delete s.hooks[event];
    }
    if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks;
  }
  if (statusLine) {
    if (sameValue(s.statusLine, statusLine.value)) {
      if (statusLine.previous == null) delete s.statusLine;
      else s.statusLine = statusLine.previous;
    } else if (s.statusLine !== undefined) kept.push(`${statusLine.path}#statusLine (changed since it was added)`);
  }
  return kept;
}

/**
 * The status-line command. When a status line is already in effect (the project's local one, or the user's), it is
 * wrapped: Synaptome runs it with the same input and appends its own segment, so nothing the user had disappears.
 */
function statusLineValue(cli: string, previousCommand: string | null) {
  const wrap = previousCommand ? ` --wrap ${Buffer.from(previousCommand, 'utf8').toString('base64url')}` : '';
  return { type: 'command', command: `${cli} hook status-line${wrap}`, padding: 0 };
}

/** The status line in effect before Synaptome's (local settings first, then the user's), read only. */
function effectiveStatusLine(localSettings: any): string | null {
  const local = localSettings?.statusLine?.command;
  if (typeof local === 'string') return local;
  try {
    const user = JSON.parse(fs.readFileSync(path.join(env('CLAUDE_ROOT') ?? path.join(os.homedir(), '.claude'), 'settings.json'), 'utf8'));
    return typeof user?.statusLine?.command === 'string' ? user.statusLine.command : null;
  } catch {
    return null;
  }
}

/** A record read from disk, either format, with hashes where the format has them. */
interface Loaded {
  markerPath: string;
  home: string | null;
  launcher: string | null;
  mcp: { path: string; created: boolean; sha: string | null; original?: string; written?: string };
  skill: { path: string; sha: string | null };
  hook: { path: string; created: boolean; command: string } | null;
  observers: Observers | null;
  statusLine: StatusLineRecord | null;
  materialize: boolean;
  inline: boolean;
  dirs: string[];
  status: 'installing' | 'installed';
}

/**
 * The record lies in the project, so its paths and commands are not believed: the bridge only ever wrote these three
 * files, and only commands that run a Synaptome hook. A record this home did not seal also cannot bring "original"
 * bytes to restore, or switch options on.
 */
function confine(dir: string, r: Loaded, sealed: boolean): Loaded {
  const settings = path.join(dir, '.claude', 'settings.local.json');
  const ours = (c: unknown): c is string => typeof c === 'string' && /^node "[^"\r\n]+" --home "[^"\r\n]+" hook (user-prompt|observe|status-line)\b/.test(c);
  const inside = (d: unknown) => typeof d === 'string' && !path.relative(dir, path.resolve(d)).startsWith('..') && !path.isAbsolute(path.relative(dir, path.resolve(d)));
  return {
    ...r,
    mcp: { ...r.mcp, path: path.join(dir, '.mcp.json'), ...(sealed ? {} : { original: undefined, written: undefined }) },
    skill: { ...r.skill, path: path.join(dir, '.claude', 'skills', 'synaptome', 'SKILL.md') },
    hook: r.hook && ours(r.hook.command) ? { ...r.hook, path: settings } : null,
    observers: r.observers && ours(r.observers.command) ? { ...r.observers, path: settings, events: (r.observers.events ?? []).filter((e) => OBSERVED_EVENTS.some((o) => o.event === e?.event)) } : null,
    statusLine: r.statusLine && ours((r.statusLine.value as any)?.command) ? { ...r.statusLine, path: settings, previous: sealed ? r.statusLine.previous : null } : null,
    materialize: sealed && r.materialize,
    inline: sealed && r.inline,
    dirs: (r.dirs ?? []).filter(inside),
  };
}
/** A link in the way would send a write or a removal out of the project. */
function assertProjectFiles(dir: string) {
  for (const f of [path.join(dir, '.mcp.json'), path.join(dir, '.claude', 'settings.local.json'), path.join(dir, '.claude', 'skills', 'synaptome', 'SKILL.md')]) {
    let p = f;
    while (!fs.existsSync(p)) p = path.dirname(p);
    const rel = path.relative(fs.realpathSync(dir), fs.realpathSync(p));
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new CliError(`${f} leads outside the project through a link; nothing was changed`, EXIT.blocked);
  }
}

/** `home` is required on purpose: without it a record's seal cannot be checked, and our own record reads as a stranger's. */
function load(dir: string, home: string): Loaded | null {
  const r = loadRaw(dir);
  return r && confine(dir, r, isSealed(home, dir, 'bridge', readJsonStrict(r.markerPath)));
}

function loadRaw(dir: string): Loaded | null {
  const markerPath = [MARKER, LEGACY.bridgeFile].map((n) => path.join(dir, n)).find((p) => fs.existsSync(p));
  if (!markerPath) return null;
  const m = readJsonStrict(markerPath);
  if (m.format === 2) return { markerPath, home: m.home, launcher: m.launcher, mcp: { path: m.mcp.path, created: m.mcp.created, sha: m.mcp.sha, original: m.mcp.original, written: m.mcp.written }, skill: m.skill, hook: m.hook, observers: m.observers ?? null, statusLine: m.statusLine ?? null, materialize: m.materialize === true, inline: m.inline === true, dirs: m.dirs ?? [], status: m.status };
  // Format 1 (0.2.0 and earlier): no hashes, no launcher in the oldest records; the hook command carries both.
  const fromHook = m.hook?.command ? /^node "(.+?)" --home "(.+?)"/.exec(m.hook.command) : null;
  return {
    markerPath,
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

/** Whether the MCP entry is still exactly what the bridge wrote. */
function mcpEntryIsOurs(rec: Loaded, entry: any): boolean {
  if (!entry) return false;
  if (rec.mcp.sha) return valueSha(entry) === rec.mcp.sha;
  // Format 1: recognised by shape (node, the launcher, --home <home>, mcp), nothing else in it.
  const args: string[] = entry.args ?? [];
  return entry.command === 'node' && args.at(-1) === 'mcp' && (!rec.home || args.some((a) => path.resolve(a) === path.resolve(rec.home!))) && Object.keys(entry).every((k) => ['command', 'args'].includes(k));
}

function skillIsOurs(rec: Loaded, content: string): boolean {
  if (rec.skill.sha) return sha256(content) === rec.skill.sha;
  if (!rec.launcher || !rec.home) return false;
  return content === bridgeSkill(cliFor(rec.launcher, rec.home)) || content === bridgeSkill(cliFor(rec.launcher, rec.home)).replace(/\n/g, '\r\n');
}

const projectDirs = (dir: string) => [path.join(dir, '.claude', 'skills', 'synaptome'), path.join(dir, '.claude', 'skills'), path.join(dir, '.claude')];

function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof OwnershipError) throw new CliError(e.message, EXIT.blocked, 'nothing was changed; fix or remove that file and run the command again');
    throw e;
  }
}

/**
 * Connects a project. Validates every file it will edit before writing anything, writes its record first (status
 * "installing", so an interrupted run can always be undone), then the entries, then the final record with hashes.
 */
export function bridgeInit(sys: Sys, projectDir: string, opts: { hook: boolean; observe?: boolean; statusLine?: boolean; materialize?: boolean; inline?: boolean }) {
  return guard(() => {
    const dir = path.resolve(projectDir);
    if (!fs.existsSync(dir)) throw new CliError(`Directory does not exist: ${dir}`, EXIT.notFound);
    if (opts.materialize && !opts.hook) throw new CliError('--materialize needs the prompt hook', EXIT.usage, 'drop --no-hook, or drop --materialize');
    if (opts.inline && !opts.hook) throw new CliError('--inline needs the prompt hook', EXIT.usage, 'drop --no-hook, or drop --inline');
    const mcpPath = path.join(dir, '.mcp.json');
    const skillPath = path.join(dir, '.claude', 'skills', 'synaptome', 'SKILL.md');
    const settingsPath = path.join(dir, '.claude', 'settings.local.json');
    assertProjectFiles(dir);
    if (load(dir, sys.home)) throw new CliError(`Bridge already initialised in ${dir}`, EXIT.blocked, `check it: ${PRODUCT.bin} bridge status "${dir}"`);
    if (fs.existsSync(skillPath)) throw new CliError(`${skillPath} already exists`, EXIT.blocked, 'Synaptome does not overwrite existing project files');

    // Validate first: nothing is written if any file it must edit is unreadable.
    const mcp = fs.existsSync(mcpPath) ? readJsonStrict(mcpPath) : null;
    if (mcp?.mcpServers?.[PRODUCT.mcpName]) throw new CliError(`${mcpPath} already defines a "${PRODUCT.mcpName}" server`, EXIT.blocked);
    const touchesSettings = opts.hook || opts.observe !== false || !!opts.statusLine;
    const settings = touchesSettings && fs.existsSync(settingsPath) ? readJsonStrict(settingsPath) : null;

    const bin = launcherPath();
    const cli = cliFor(bin, sys.home);
    const server = serverFor(bin, sys.home);
    const hookCommand = `${cli} hook user-prompt`;
    const skillText = bridgeSkill(cli);
    const record: BridgeRecord = {
      format: 2,
      status: 'installing',
      home: sys.home,
      launcher: bin,
      at: new Date().toISOString(),
      mcp: { path: mcpPath, created: !mcp, key: PRODUCT.mcpName, sha: valueSha(server) },
      skill: { path: skillPath, sha: sha256(skillText) },
      hook: opts.hook ? { path: settingsPath, created: !settings, event: 'UserPromptSubmit', command: hookCommand } : null,
      observers: opts.observe !== false ? { path: settingsPath, created: !settings, command: `${cli} hook observe`, events: OBSERVED_EVENTS } : null,
      statusLine: opts.statusLine ? { path: settingsPath, created: !settings, previous: settings?.statusLine ?? null, value: statusLineValue(cli, effectiveStatusLine(settings)) } : null,
      ...(opts.materialize ? { materialize: true } : {}),
      ...(opts.inline ? { inline: true } : {}),
      dirs: [],
    };
    const markerPath = path.join(dir, MARKER);
    const txn = new Transaction();
    try {
      txn.write(markerPath, jsonText(sealRecord(sys.home, dir, 'bridge', record)));
      const nextMcp = mcp ?? { mcpServers: {} };
      nextMcp.mcpServers = { ...(nextMcp.mcpServers ?? {}), [PRODUCT.mcpName]: server };
      const mcpText = jsonText(nextMcp);
      if (mcp) {
        record.mcp.original = fs.readFileSync(mcpPath, 'utf8');
        record.mcp.written = sha256(mcpText);
      }
      txn.write(mcpPath, mcpText);
      txn.write(skillPath, skillText);
      if (touchesSettings) {
        const s = settings ?? {};
        if (opts.hook) {
          s.hooks ??= {};
          s.hooks.UserPromptSubmit = [...(s.hooks.UserPromptSubmit ?? []), { hooks: [{ type: 'command', command: hookCommand, timeout: 20 }] }];
        }
        addOwnedSettings(s, record.observers ?? null, record.statusLine ?? null);
        txn.write(settingsPath, jsonText(s));
      }
      record.dirs = txn.createdDirs().filter((d) => d !== dir);
      record.status = 'installed';
      txn.write(markerPath, jsonText(sealRecord(sys.home, dir, 'bridge', record)));
    } catch (e) {
      txn.rollback();
      throw e;
    }
    emit(sys.db, 'bridge.initialised', dir, { mcpPath, skillPath, hook: !!record.hook, launcher: bin });
    // Arm B: skills a session can use must be on disk before it starts, so place the project's likely ones now.
    const preplaced = opts.materialize ? preplaceSafely(sys, dir) : null;
    return { dir, mcpPath, skillPath, createdMcp: record.mcp.created, hook: record.hook, preplaced };
  });
}

export interface BridgeRemoval {
  dir: string;
  removed: string[];
  /** Things the bridge wrote that the user has since changed: left exactly as they are. */
  kept: string[];
}

/** Removes what the bridge added and still matches what it wrote; keeps everything else. */
export function bridgeRemove(sys: Sys, projectDir: string): BridgeRemoval {
  return guard(() => {
    const dir = path.resolve(projectDir);
    const rec = load(dir, sys.home);
    if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
    assertProjectFiles(dir);
    // Validate everything first; a file that does not parse stops the whole removal before anything changes.
    const mcp = fs.existsSync(rec.mcp.path) ? readJsonStrict(rec.mcp.path) : null;
    const settingsFile = rec.hook?.path ?? rec.observers?.path ?? rec.statusLine?.path ?? null;
    const settings = settingsFile && fs.existsSync(settingsFile) ? readJsonStrict(settingsFile) : null;
    const settingsCreated = !!(rec.hook?.created || rec.observers?.created || rec.statusLine?.created);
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
        // Unchanged since the bridge wrote it: the original bytes come back exactly (formatting included).
        const untouched = rec.mcp.original != null && rec.mcp.written != null && sha256(fs.readFileSync(rec.mcp.path, 'utf8')) === rec.mcp.written;
        if (rec.mcp.created && onlySkeleton) {
          txn.remove(rec.mcp.path);
          removed.push(rec.mcp.path);
        } else if (untouched) txn.write(rec.mcp.path, rec.mcp.original!);
        else if (changed) txn.write(rec.mcp.path, jsonText(mcp));
      }
      if (fs.existsSync(rec.skill.path)) {
        if (skillIsOurs(rec, fs.readFileSync(rec.skill.path, 'utf8'))) {
          txn.remove(rec.skill.path);
          removed.push(rec.skill.path);
        } else kept.push(`${rec.skill.path} (edited)`);
      }
      if (settingsFile && settings) {
        const before = JSON.stringify(settings);
        if (rec.hook) {
          const list: any[] = settings.hooks?.UserPromptSubmit ?? [];
          const next = list.map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h: any) => h.command !== rec.hook!.command) })).filter((e) => e.hooks.length);
          if (next.length) settings.hooks.UserPromptSubmit = next;
          else if (settings.hooks) delete settings.hooks.UserPromptSubmit;
          if (settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
        }
        kept.push(...stripOwnedSettings(settings, rec.observers, rec.statusLine));
        if (JSON.stringify(settings) !== before) removed.push(`${settingsFile} (Synaptome's hooks${rec.statusLine ? ' and status line' : ''})`);
        if (settingsCreated && !Object.keys(settings).length) txn.remove(settingsFile);
        else if (JSON.stringify(settings) !== before) txn.write(settingsFile, jsonText(settings));
      }
      txn.remove(rec.markerPath);
    } catch (e) {
      txn.rollback();
      throw e;
    }
    // Task-scoped skills: only files that still match their recorded hash are removed; edited ones are kept.
    const placed = removeAllPlaced(dir);
    removed.push(...placed.removed.map((n) => path.join(dir, '.claude', 'skills', n, 'SKILL.md')));
    kept.push(...placed.kept);
    removeEmptyDirs([...rec.dirs, ...projectDirs(dir)]);
    emit(sys.db, 'bridge.removed', dir, { kept });
    return { dir, removed, kept };
  });
}

export interface BridgeState {
  dir: string;
  connected: boolean;
  format: 1 | 2 | null;
  status: 'installing' | 'installed' | null;
  home: string | null;
  launcher: string | null;
  launcherExists: boolean;
  parts: { name: string; state: 'ok' | 'missing' | 'changed' }[];
}

/** Read-only view of a project's bridge: which parts are present and unchanged. */
export function bridgeStatus(projectDir: string, home: string): BridgeState {
  const dir = path.resolve(projectDir);
  const rec = load(dir, home);
  if (!rec) return { dir, connected: false, format: null, status: null, home: null, launcher: null, launcherExists: false, parts: [] };
  const format = rec.mcp.sha ? 2 : 1;
  let mcp: any = null;
  try {
    mcp = fs.existsSync(rec.mcp.path) ? readJsonStrict(rec.mcp.path) : null;
  } catch {
    mcp = null;
  }
  const entry = mcp?.mcpServers?.[PRODUCT.mcpName] ?? mcp?.mcpServers?.[LEGACY.mcpName];
  const parts: BridgeState['parts'] = [
    { name: 'MCP server entry', state: !entry ? 'missing' : mcpEntryIsOurs(rec, entry) ? 'ok' : 'changed' },
    { name: 'bridge skill', state: !fs.existsSync(rec.skill.path) ? 'missing' : skillIsOurs(rec, fs.readFileSync(rec.skill.path, 'utf8')) ? 'ok' : 'changed' },
  ];
  if (rec.hook) {
    let present = false;
    try {
      const list: any[] = readJsonStrict(rec.hook.path).hooks?.UserPromptSubmit ?? [];
      present = list.some((e) => (e.hooks ?? []).some((h: any) => h.command === rec.hook!.command));
    } catch {
      present = false;
    }
    parts.push({ name: 'prompt hook', state: present ? 'ok' : 'missing' });
  }
  if (rec.observers || rec.statusLine) {
    let s: any = null;
    try {
      s = readJsonStrict((rec.observers ?? rec.statusLine)!.path);
    } catch {
      s = null;
    }
    if (rec.observers) {
      const found = rec.observers.events.filter(({ event }) => (s?.hooks?.[event] ?? []).some((e: any) => (e.hooks ?? []).some((h: any) => h.command === rec.observers!.command))).length;
      parts.push({ name: `observer hooks (${found}/${rec.observers.events.length})`, state: found === rec.observers.events.length ? 'ok' : 'missing' });
    }
    if (rec.statusLine) parts.push({ name: 'status line', state: s?.statusLine === undefined ? 'missing' : sameValue(s.statusLine, rec.statusLine.value) ? 'ok' : 'changed' });
  }
  if (rec.inline) parts.push({ name: 'inline core (on)', state: 'ok' });
  if (rec.materialize) {
    const p = placedSkills(dir);
    parts.push({ name: `task skills (${p.length} placed${p.some((x) => x.state === 'changed') ? ', some edited' : ''})`, state: p.some((x) => x.state === 'changed') ? 'changed' : 'ok' });
  }
  return { dir, connected: true, format, status: rec.status, home: rec.home, launcher: rec.launcher, launcherExists: !!rec.launcher && fs.existsSync(rec.launcher), parts };
}

/**
 * Points an existing bridge at this installation and home in place, part by part, and restores missing parts. A part
 * the user changed is left alone and reported. Replaces the old remove-then-add repair, which could lose user edits.
 */
export function bridgeUpdate(sys: Sys, projectDir: string, opts: { observe?: boolean; materialize?: boolean; inline?: boolean } = {}): { dir: string; updated: string[]; kept: string[] } {
  return guard(() => {
    const dir = path.resolve(projectDir);
    const rec = load(dir, sys.home);
    if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
    assertProjectFiles(dir);
    const mcp = fs.existsSync(rec.mcp.path) ? readJsonStrict(rec.mcp.path) : null;
    const settingsFile = rec.hook?.path ?? rec.observers?.path ?? rec.statusLine?.path ?? path.join(dir, '.claude', 'settings.local.json');
    const settingsExisted = fs.existsSync(settingsFile);
    const settings = settingsExisted ? readJsonStrict(settingsFile) : null;
    const bin = launcherPath();
    const cli = cliFor(bin, sys.home);
    const server = serverFor(bin, sys.home);
    const hookCommand = `${cli} hook user-prompt`;
    const skillText = bridgeSkill(cli);
    const updated: string[] = [];
    const kept: string[] = [];
    const txn = new Transaction();
    try {
      const nextMcp = mcp ?? { mcpServers: {} };
      const entry = nextMcp.mcpServers?.[PRODUCT.mcpName];
      let mcpSha = valueSha(server);
      if (!entry || mcpEntryIsOurs(rec, entry)) {
        if (!entry || valueSha(entry) !== valueSha(server)) {
          nextMcp.mcpServers = { ...(nextMcp.mcpServers ?? {}), [PRODUCT.mcpName]: server };
          txn.write(rec.mcp.path, jsonText(nextMcp));
          updated.push(`${rec.mcp.path}#${PRODUCT.mcpName}`);
        }
      } else {
        kept.push(`${rec.mcp.path}#${PRODUCT.mcpName} (changed since it was added)`);
        mcpSha = 'changed-by-user';
      }
      const skillNow = fs.existsSync(rec.skill.path) ? fs.readFileSync(rec.skill.path, 'utf8') : null;
      let skillSha = sha256(skillText);
      if (skillNow == null || skillIsOurs(rec, skillNow)) {
        if (skillNow !== skillText) {
          txn.write(rec.skill.path, skillText);
          updated.push(rec.skill.path);
        }
      } else {
        kept.push(`${rec.skill.path} (edited)`);
        skillSha = 'changed-by-user';
      }
      const hook = rec.hook ? { path: rec.hook.path, created: rec.hook.created, event: 'UserPromptSubmit' as const, command: hookCommand } : null;
      // Settings: the prompt hook, the observer hooks and the status line live in the same local settings file and are
      // rewritten together, each only if it is still what the bridge wrote.
      const s = settings ?? {};
      const before = JSON.stringify(s);
      if (rec.hook) {
        const list: any[] = s.hooks?.UserPromptSubmit ?? [];
        const present = list.some((e) => (e.hooks ?? []).some((h: any) => h.command === rec.hook!.command));
        if (rec.hook.command !== hookCommand || !present) {
          const without = list.map((e) => ({ ...e, hooks: (e.hooks ?? []).filter((h: any) => h.command !== rec.hook!.command) })).filter((e) => e.hooks.length);
          s.hooks ??= {};
          s.hooks.UserPromptSubmit = [...without, { hooks: [{ type: 'command', command: hookCommand, timeout: 20 }] }];
        }
      }
      const wantObserve = opts.observe ?? !!rec.observers;
      const observers: Observers | null = wantObserve ? { path: settingsFile, created: rec.observers?.created ?? (rec.hook?.created || !settingsExisted), command: `${cli} hook observe`, events: OBSERVED_EVENTS } : null;
      let statusLine: StatusLineRecord | null = rec.statusLine;
      if (rec.statusLine && sameValue(s.statusLine, rec.statusLine.value)) {
        const wrapped = /--wrap (\S+)/.exec(String((rec.statusLine.value as any)?.command ?? ''))?.[1];
        statusLine = { ...rec.statusLine, value: statusLineValue(cli, wrapped ? Buffer.from(wrapped, 'base64url').toString('utf8') : null) };
      } else if (rec.statusLine) kept.push(`${rec.statusLine.path}#statusLine (changed since it was added)`);
      kept.push(...stripOwnedSettings(s, rec.observers, null));
      addOwnedSettings(s, observers, null);
      if (statusLine && rec.statusLine && sameValue(s.statusLine, rec.statusLine.value)) s.statusLine = statusLine.value;
      if (JSON.stringify(s) !== before) {
        txn.write(settingsFile, jsonText(s));
        updated.push(`${settingsFile} (Synaptome's hooks${statusLine ? ' and status line' : ''})`);
      }
      // A part the user changed is recorded with a hash nothing can match, so it is never treated as ours again.
      const record: BridgeRecord = { format: 2, status: 'installed', home: sys.home, launcher: bin, at: new Date().toISOString(), mcp: { path: rec.mcp.path, created: rec.mcp.created, key: PRODUCT.mcpName, sha: mcpSha }, skill: { path: rec.skill.path, sha: skillSha }, hook, observers, statusLine, dirs: [...new Set([...rec.dirs, ...txn.createdDirs()])] };
      const wantMaterialize = opts.materialize ?? rec.materialize;
      if (wantMaterialize && !hook) throw new CliError('--materialize needs the prompt hook', EXIT.usage);
      if (wantMaterialize) record.materialize = true;
      if (wantMaterialize !== rec.materialize) updated.push(`task skills ${wantMaterialize ? 'enabled' : 'disabled'}`);
      const wantInline = opts.inline ?? rec.inline;
      if (wantInline && !hook) throw new CliError('--inline needs the prompt hook', EXIT.usage);
      if (wantInline) record.inline = true;
      if (wantInline !== rec.inline) updated.push(`inline core ${wantInline ? 'enabled' : 'disabled'}`);
      const markerPath = path.join(dir, MARKER);
      txn.write(markerPath, jsonText(sealRecord(sys.home, dir, 'bridge', record)));
      if (rec.markerPath !== markerPath) txn.remove(rec.markerPath);
    } catch (e) {
      txn.rollback();
      throw e;
    }
    // Turning task skills off takes away what was placed (hash-checked, like removal).
    if (opts.materialize === false && rec.materialize) kept.push(...removeAllPlaced(dir).kept);
    if (opts.materialize === true && !rec.materialize) {
      const p = preplaceSafely(sys, dir);
      updated.push(...p.placed.map((x) => `task skill ${x.skill} placed (project profile)`));
    }
    emit(sys.db, 'bridge.updated', dir, { updated, kept, launcher: bin });
    return { dir, updated, kept };
  });
}

/**
 * Projects this home has connected: from the event log (initialised or adopted, and not removed since), each with
 * whether its record is still on disk and which launcher it points at.
 */
export function bridgedProjects(sys: Sys): { dir: string; present: boolean; launcher: string | null; home: string | null }[] {
  const last = new Map<string, string>();
  for (const e of sys.db.all<{ type: string; subject: string }>("SELECT type, subject FROM events WHERE type IN ('bridge.initialised','bridge.adopted','bridge.removed') ORDER BY id")) last.set(e.subject, e.type);
  return [...last].filter(([, t]) => t !== 'bridge.removed').map(([dir]) => {
    let rec: Loaded | null = null;
    try {
      rec = load(dir, sys.home);
    } catch {
      rec = null;
    }
    if (!rec) return { dir, present: false, launcher: null, home: null };
    return { dir, present: true, launcher: rec.launcher, home: rec.home };
  });
}

/** Makes a bridge this home did not record (for example one made by an older version) known to repair and uninstall. */
export function bridgeAdopt(sys: Sys, projectDir: string) {
  const dir = path.resolve(projectDir);
  const rec = load(dir, sys.home);
  if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
  if (rec.home && path.resolve(rec.home) !== path.resolve(sys.home)) throw new CliError(`That bridge belongs to another home (${rec.home})`, EXIT.blocked, `run the command with --home "${rec.home}"`);
  if (!bridgedProjects(sys).some((b) => b.dir === dir)) emit(sys.db, 'bridge.adopted', dir, { format: rec.mcp.sha ? 2 : 1 });
  return dir;
}

export type Preplaced = { placed: { capabilityId: string; skill: string }[]; skipped: { capabilityId: string; reason: string }[]; evidence: string[]; error?: string };

/** Pre-placement never fails a connect: a problem is reported and the bridge stays as it is. */
function preplaceSafely(sys: Sys, dir: string): Preplaced {
  try {
    const r = preplaceForProject(sys, dir);
    emit(sys.db, 'bridge.skills-placed', dir, { placed: r.placed.map((p) => p.skill), source: 'profile' });
    return { placed: r.placed, skipped: r.skipped, evidence: r.profile.evidence };
  } catch (e) {
    return { placed: [], skipped: [], evidence: [], error: (e as Error).message };
  }
}

/** Re-reads the project and places its likely capabilities again (opt-in projects only). */
export function bridgeRefresh(sys: Sys, projectDir: string): Preplaced & { dir: string } {
  const dir = path.resolve(projectDir);
  const rec = load(dir, sys.home);
  if (!rec) throw new CliError(`No Synaptome bridge in ${dir}`, EXIT.notFound);
  if (!rec.materialize) throw new CliError('Task skills are off for this project', EXIT.blocked, `turn them on: ${PRODUCT.bin} bridge update "${dir}" --materialize`);
  return { dir, ...preplaceSafely(sys, dir) };
}
