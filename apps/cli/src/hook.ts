import fs from 'node:fs';
import path from 'node:path';
import { worthRouting } from './hook-text';
import { windowsPowerShell } from '@synaptome/core/powershell';

export async function noteHook(home: string | undefined, level: 'problem' | 'note', message: string) {
  try {
    (await import('./hook-state')).writeHookLog(home, level, message);
  } catch {
  }
}

const UNREADABLE = 'what the agent sent to the hook could not be read';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  const text = () => Buffer.concat(chunks).toString('utf8');
  const timer = setTimeout(() => process.stdin.destroy(), Number(process.env.SYNAPTOME_HOOK_INPUT_MS) || 5000);
  try {
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer);
      if (!/\}\s*$/.test((chunk as Buffer).subarray(-8).toString('latin1'))) continue;
      try {
        JSON.parse(text());
        break;
      } catch {
      }
    }
  } catch {
  } finally {
    clearTimeout(timer);
    process.stdin.destroy();
  }
  return text();
}

async function readPayload(home: string | undefined, event: string): Promise<any> {
  const text = await readStdin();
  try {
    const payload = JSON.parse(text);
    if (payload && typeof payload === 'object') return payload;
  } catch {
  }
  await noteHook(home, 'problem', `${event}: ${UNREADABLE}`);
  return null;
}

export interface HookOptions { launcher?: string; wrap?: string; host?: string; plain?: boolean }

export async function runHook(event: string, home: string | undefined, opts: HookOptions = {}) {
  try {
    if (event === 'user-prompt') await promptHook(home, opts);
    else if (event === 'observe') await observeHook(home, opts.launcher);
    else if (event === 'status-line') await statusLineHook(home, opts.wrap);
  } catch (e: any) {
    await noteHook(home, 'problem', `${event}: ${e?.message ?? String(e)}`);
  }
  process.exitCode = 0;
}

async function promptHook(home: string | undefined, opts: HookOptions) {
  if (process.env.SYNAPTOME_INTERNAL_CALL === '1') return;
  const payload = await readPayload(home, 'user-prompt');
  if (!payload) return say(home, 'unreadable', !!opts.plain, true, UNREADABLE);
  const prompt = String(payload?.prompt ?? '');
  const started = performance.now();
  const text = prompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').trim();
  if (!worthRouting(text)) return;
  const session = typeof payload?.session_id === 'string' ? { id: payload.session_id, project: typeof payload.cwd === 'string' ? payload.cwd : undefined } : undefined;
  let r: Awaited<ReturnType<typeof import('./hook-route').routeForHook>>;
  try {
    const { routeForHook } = await import('./hook-route');
    r = await routeForHook(home, text, opts.launcher, started, session, { id: opts.host ?? 'claude-code', event: typeof payload?.hook_event_name === 'string' ? payload.hook_event_name : 'UserPromptSubmit', plain: !!opts.plain });
  } catch (e) {
    return sayWhyNot(home, session?.id ?? '', !!opts.plain, e);
  }
  for (const n of r.notes) await noteHook(home, n.level, n.message);
  if (r.output) process.stdout.write(r.output + '\n');
  else if (r.closed) await sayWhyNot(home, session?.id ?? '', !!opts.plain);
}

async function sayWhyNot(home: string | undefined, session: string, plain: boolean, error?: unknown) {
  const { closedReason, failedReason, firstTime } = await import('./hook-state');
  const { why, passing } = error ? failedReason(error) : closedReason(home);
  await noteHook(home, 'problem', `${why}; prompt passed through unrouted`);
  if (passing && firstTime(`busy ${home} ${session}`)) return;
  await say(home, session, plain, !!error || passing, why);
}

async function say(home: string | undefined, session: string, plain: boolean, once: boolean, why: string) {
  if (!(await import('./hook-state')).firstTime(`${home} ${session}`)) return;
  const message = `Synaptome ${once ? 'chose no skills for this request' : 'chooses no skills in this session'}: ${why}. To check: synaptome doctor`;
  process.stdout.write((plain ? message : JSON.stringify({ systemMessage: message })) + '\n');
}

export function observedRecord(p: any): import('@synaptome/core').SpoolRecord | null {
  const sid = typeof p?.session_id === 'string' ? p.session_id : null;
  const name = String(p?.hook_event_name ?? '');
  if (!sid || !name) return null;
  const base = { ts: new Date().toISOString(), sid, host: 'claude-code', project: typeof p.cwd === 'string' ? p.cwd : undefined };
  const tool = typeof p.tool_name === 'string' ? p.tool_name : undefined;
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

async function observeHook(home: string | undefined, launcher?: string) {
  if (process.env.SYNAPTOME_INTERNAL_CALL === '1') return;
  const rec = observedRecord(await readPayload(home, 'observe'));
  if (!rec) return;
  const { appendSpool, resolveHome } = await import('./hook-spool');
  appendSpool(resolveHome(home), rec);
  if (rec.ev === 'session-start') (await import('./meaning')).wakeRankerOf(home, launcher);
}

async function statusLineHook(home: string | undefined, wrap?: string) {
  const raw = await readStdin();
  let payload: any = {};
  try {
    payload = JSON.parse(raw);
  } catch {
  }
  let theirs: string[] = [];
  if (wrap) {
    const { spawnSync } = await import('node:child_process');
    const [file, ...args] = await personShell();
    const r = spawnSync(file, [...args, Buffer.from(wrap, 'base64url').toString('utf8')], { input: raw, encoding: 'utf8', timeout: 3000, windowsHide: true });
    theirs = (r.stdout ?? '').replace(/\s+$/, '').split(/\r?\n/);
    if (r.error || r.status !== 0) await noteHook(home, 'note', `your status line command ended with ${r.error ? r.error.message : `code ${r.status}`}: ${(r.stderr ?? '').slice(0, 200)}`);
  }
  const { statusLine, terminalText } = await import('./hook-status');
  const ours = terminalText(statusLine(home, typeof payload?.session_id === 'string' ? payload.session_id : null));
  process.stdout.write([theirs[0] ? `${theirs[0]} │ ${ours}` : ours, ...theirs.slice(1)].join('\n') + '\n');
}

async function personShell(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/bin/sh', '-c'];
  const beside = (process.env.PATH ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d) && fs.existsSync(path.join(d, 'git.exe'))).flatMap((d) => [path.join(d, '..', 'bin', 'bash.exe'), path.join(d, '..', '..', 'bin', 'bash.exe')]);
  const usual = [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter((d): d is string => !!d).map((d) => path.join(d, 'Git', 'bin', 'bash.exe'));
  const bash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, ...beside, ...usual].find((f) => f && path.isAbsolute(f) && fs.existsSync(f));
  return bash ? [bash, '-c'] : [windowsPowerShell(), '-NoProfile', '-Command'];
}
