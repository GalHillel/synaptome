import fs from 'node:fs';
import path from 'node:path';

/**
 * Host hook handling (plan NG, M1–M2), kept apart from the command line so the package can load it on its own
 * (`hook/`, a small bundle) instead of the whole CLI on every prompt or tool call. Fail-safe: nothing here throws to
 * the host, the exit code is always 0, and problems are noted in <home>/logs/hook.log.
 *
 * Events:
 *   user-prompt   route the prompt and offer capabilities (UserPromptSubmit; synchronous, budgeted)
 *   observe       record what the host reports (session start and end, Skill and Synaptome tool calls, permission
 *                 requests, stops): one spool line, names only, no database (registered as async hooks)
 *   status-line   print Synaptome's segment of the Claude Code status line from what was observed
 *
 * The database and the router are imported only when needed: a trivial prompt is answered before they load.
 */

/** Appends one line to the hook log in the home (kept to the last 200 lines); never throws and never creates a home. */
export async function noteHookProblem(home: string | undefined, message: string) {
  try {
    const { resolveHome } = await import('./hook-home');
    const dir = path.join(resolveHome(home), 'logs');
    if (!fs.existsSync(path.dirname(dir))) return;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'hook.log');
    const lines = (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []).slice(-199);
    lines.push(`${new Date().toISOString()} ${message.replace(/\s+/g, ' ').slice(0, 500)}`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
  } catch {
    /* the log is best effort */
  }
}

async function readStdin(): Promise<string> {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  return raw;
}

/** `host`: which host runs the hook; `plain`: it adds the hook's plain output to the prompt instead of reading JSON. */
export interface HookOptions { launcher?: string; wrap?: string; host?: string; plain?: boolean }

/** Runs one hook event. Unknown events are ignored, not errors: a host may send newer ones. */
export async function runHook(event: string, home: string | undefined, opts: HookOptions = {}) {
  try {
    if (event === 'user-prompt') await promptHook(home, opts);
    else if (event === 'observe') await observeHook(home);
    else if (event === 'status-line') await statusLineHook(home, opts.wrap);
  } catch (e: any) {
    await noteHookProblem(home, `${event}: ${e?.message ?? String(e)}`);
  }
  process.exitCode = 0;
}

async function promptHook(home: string | undefined, opts: HookOptions) {
  // A model call Synaptome itself made (forge, agents, evaluation): never route our own prompts.
  if (process.env.SYNAPTOME_INTERNAL_CALL === '1') return;
  let payload: any;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    return; // not a hook payload: stay silent, never break the host
  }
  const prompt = String(payload?.prompt ?? '');
  const started = performance.now();
  // Host-added wrappers are not the user's words and must not steer routing.
  const text = prompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').trim();
  if (text.length < 12 || text.startsWith('/')) return;
  // Loaded only now, and through a module that imports just what routing needs (see hook-route.ts).
  const { routeForHook } = await import('./hook-route');
  const session = typeof payload?.session_id === 'string' ? { id: payload.session_id, project: typeof payload.cwd === 'string' ? payload.cwd : undefined } : undefined;
  const r = await routeForHook(home, text, opts.launcher, started, session, { id: opts.host ?? 'claude-code', event: typeof payload?.hook_event_name === 'string' ? payload.hook_event_name : 'UserPromptSubmit', plain: !!opts.plain });
  if (r.noted) await noteHookProblem(home, r.noted);
  if (r.output) process.stdout.write(r.output + '\n');
}

/** Maps a host hook payload to a spool record: names only. */
export function observedRecord(p: any): import('@synaptome/core').SpoolRecord | null {
  const sid = typeof p?.session_id === 'string' ? p.session_id : null;
  const name = String(p?.hook_event_name ?? '');
  if (!sid || !name) return null;
  const base = { ts: new Date().toISOString(), sid, host: 'claude-code', project: typeof p.cwd === 'string' ? p.cwd : undefined };
  const tool = typeof p.tool_name === 'string' ? p.tool_name : undefined;
  // The one input field kept: which skill or capability was loaded (needed to tell "loaded" from "offered").
  const subject = tool === 'Skill' ? String(p.tool_input?.skill ?? p.tool_input?.command ?? '') || undefined : tool === 'mcp__synaptome__get_capability' ? String(p.tool_input?.capability_id ?? '') || undefined : undefined;
  switch (name) {
    case 'SessionStart': return { ...base, ev: 'session-start', reason: typeof p.source === 'string' ? p.source : undefined };
    case 'SessionEnd': return { ...base, ev: 'session-end', reason: typeof p.reason === 'string' ? p.reason : undefined };
    case 'PreToolUse': return { ...base, ev: 'tool', tool, subject };
    case 'PostToolUseFailure': return { ...base, ev: 'tool-failed', tool, subject };
    case 'PermissionRequest': return { ...base, ev: 'permission', tool };
    case 'Notification': return { ...base, ev: 'notification', reason: typeof p.notification_type === 'string' ? p.notification_type : undefined };
    case 'Stop': return { ...base, ev: 'stop' };
    case 'SubagentStart': return { ...base, ev: 'subagent-start', subject: typeof p.agent_type === 'string' ? p.agent_type : undefined };
    case 'SubagentStop': return { ...base, ev: 'subagent-stop', subject: typeof p.agent_type === 'string' ? p.agent_type : undefined };
    default: return null;
  }
}

async function observeHook(home: string | undefined) {
  if (process.env.SYNAPTOME_INTERNAL_CALL === '1') return;
  let payload: any;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    return;
  }
  const rec = observedRecord(payload);
  if (!rec) return;
  const { appendSpool, resolveHome } = await import('./hook-spool');
  appendSpool(resolveHome(home), rec);
}

async function statusLineHook(home: string | undefined, wrap?: string) {
  const raw = await readStdin();
  let payload: any = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    /* the status line still prints without a payload */
  }
  // A status line that was in effect before Synaptome's keeps running, with the same input; Synaptome's segment is
  // appended to its first line. It is the user's own command (Claude Code would run it anyway).
  let theirs = '';
  if (wrap) {
    try {
      const { spawnSync } = await import('node:child_process');
      const cmd = Buffer.from(wrap, 'base64url').toString('utf8');
      const r = spawnSync(cmd, { input: raw, shell: true, encoding: 'utf8', timeout: 3000, windowsHide: true });
      theirs = (r.stdout ?? '').split(/\r?\n/)[0] ?? '';
    } catch {
      theirs = '';
    }
  }
  const { statusLine } = await import('./hook-status');
  const ours = statusLine(home, typeof payload?.session_id === 'string' ? payload.session_id : null);
  process.stdout.write((theirs ? `${theirs} │ ${ours}` : ours) + '\n');
}
