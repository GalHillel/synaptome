import { KEEPS_LINE, worthRouting } from './hook-text';
import type { Loaded } from './hook-code';
import type { NotRun } from './hook-state';
import type { HookAnswer, HookHost, HookRequest } from './ranker-client';
import { checksIn } from '@synaptome/core/checks';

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

export interface HookOptions { launcher?: string; wrap?: string; host?: string; plain?: boolean; steps?: boolean; later?: boolean }

export async function runHook(event: string, home: string | undefined, opts: HookOptions = {}) {
  try {
    if (event in ANSWERS) await answerOnce(event, home, opts);
    else if (event === 'stay') await (await import('./hook-stay')).stay((asked, payload) => answerTo(asked, home, opts, payload));
    else if (event === 'observe') await observeHook(home, opts.launcher);
    else if (event === 'status-line') await statusLineHook(home, opts.wrap);
  } catch (e: any) {
    await noteHook(home, 'problem', `${event}: ${e?.message ?? String(e)}`);
  }
  process.exitCode = 0;
}

type Answers = (home: string | undefined, opts: HookOptions, payload: any) => Promise<string | null>;
const ANSWERS: Record<string, Answers> = {
  'user-prompt': (home, opts, payload) => (opts.later ? laterOutput : promptOutput)(home, opts, payload),
  'skill-list': listOutput,
  'after-tool': toolOutput,
};

async function answerTo(event: string, home: string | undefined, opts: HookOptions, payload: any): Promise<string | null> {
  if (process.env.SYNAPTOME_INTERNAL_CALL === '1') return null;
  try {
    return await ANSWERS[event](home, opts, payload);
  } catch (e: any) {
    await noteHook(home, 'problem', `${event}: ${e?.message ?? String(e)}`);
    if (event === 'user-prompt') await listDescriptions(opts.host ?? CLAUDE_CODE);
    return null;
  }
}

async function answerOnce(event: string, home: string | undefined, opts: HookOptions) {
  const output = process.env.SYNAPTOME_INTERNAL_CALL === '1' ? null : await answerTo(event, home, opts, await readPayload(home, event));
  if (output || opts.steps || opts.later) process.stdout.write((output || '{}') + '\n');
}

const CLAUDE_CODE = 'claude-code';

async function listDescriptions(host: string, project = process.env.CLAUDE_PROJECT_DIR): Promise<string> {
  if (host !== CLAUDE_CODE || !project) return '';
  try {
    return (await import('@synaptome/hosts/names-only')).showDescriptions(project) ? '. The skill descriptions are listed again' : '';
  } catch {
    return '';
  }
}

async function laterOutput(home: string | undefined, opts: HookOptions, payload: any): Promise<string | null> {
  const { keepLine, takeLine } = await import('./hook-state');
  const key = `later\n${payload?.conversation_id}`;
  const kept = takeLine(home, key);
  if (payload?.hook_event_name === 'postToolUse') return kept && JSON.stringify({ additional_context: kept });
  try {
    const answer = await promptOutput(home, opts, payload);
    const context = answer && JSON.parse(answer).hookSpecificOutput?.additionalContext;
    if (context) keepLine(home, key, context);
  } catch (e: any) {
    await noteHook(home, 'problem', `user-prompt: ${e?.message ?? e}`);
  }
  return '{"continue":true}';
}

const LIST_WAIT_MS = 1000;

async function listOutput(home: string | undefined, _opts: HookOptions, payload: any): Promise<string | null> {
  const text = wordsOf(payload?.prompt).trim();
  if (!text || !Array.isArray(payload.skills)) return null;
  const { askShortList, resolveHome } = await import('./ranker-client');
  const [place, names] = [resolveHome(home), payload.skills.filter((name: unknown) => typeof name === 'string')];
  const list = (await askShortList(place, text, names, LIST_WAIT_MS)) ?? (await import('./hook-route')).everyName(place, names);
  return list && JSON.stringify(list);
}

async function toolOutput(home: string | undefined, opts: HookOptions, payload: any): Promise<string | null> {
  const [id, project] = [given(payload?.session_id), given(payload?.cwd)];
  if (!id || !project) return null;
  const agent = given(payload.agent_id);
  const session = agent ? `${id}/${agent}` : id;
  if (payload.compacted === true) (await import('./hook-state')).forgetSent(home, session);
  const host: HookHost = { id: opts.host ?? 'claude-code', event: given(payload.hook_event_name) ?? 'PostToolUse', plain: false };
  return (await import('./hook-code')).besideTool(home, { session, project, host }, payload);
}

async function promptOutput(home: string | undefined, opts: HookOptions, payload: any): Promise<string | null> {
  const id = opts.host ?? 'claude-code';
  const message = messageOf(payload, opts.steps, id);
  const host: HookHost = { id, event: message.event, plain: !!opts.plain, steps: opts.steps };
  const answer = payload ? await promptAnswer(home, opts, payload, message, host) : await tell(home, 'unreadable', host, '', { why: UNREADABLE, passing: true }, undefined);
  const keep = message.id && KEEPS_LINE.includes(host.id);
  if (!answer || (!keep && !message.input)) return answer;
  const { systemMessage, hookSpecificOutput } = JSON.parse(answer);
  if (keep && systemMessage) (await import('./hook-state')).keepLine(home, message.id!, systemMessage);
  const context = hookSpecificOutput?.additionalContext;
  const input = message.input && { ...message.input, [message.field!]: `${message.text}\n\n${context}` };
  const output = {
    ...(systemMessage && !keep ? { systemMessage } : {}),
    ...(context ? { hookSpecificOutput: input ? { hookEventName: host.event, [host.event === 'BeforeTool' ? 'tool_input' : 'updatedInput']: input } : hookSpecificOutput } : {}),
  };
  return Object.keys(output).length ? JSON.stringify(output) : null;
}

const given = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

const wordsOf = (prompt: unknown) => (Array.isArray(prompt) ? prompt.map((part) => given(part?.text) ?? '').join('\n') : String(prompt ?? ''));

interface Message { text: string; id?: string; project?: string; event: string; input?: Record<string, unknown>; field?: string }

function messageOf(payload: any, steps: boolean | undefined, host: string): Message {
  const event = given(payload?.hook_event_name);
  if (event === 'PreToolUse' || event === 'BeforeTool') {
    const input = payload.permission_mode === 'auto' && host === 'claude-code' ? {} : (payload.tool_input ?? {});
    const field = given(input.prompt) ? 'prompt' : 'prompt_template';
    return { text: given(input[field]) ?? '', field, id: given(payload.session_id), project: given(payload.cwd), event, input };
  }
  return steps
    ? { text: String(payload?.lastUserInput ?? ''), id: given(payload?.conversationId), project: given(payload?.cwd) ?? given(payload?.workspacePaths?.[0]), event: given(payload?.hookEventName) ?? 'PreInvocation' }
    : { text: wordsOf(payload?.prompt), id: given(payload?.session_id) ?? given(payload?.conversation_id), project: given(payload?.cwd) ?? given(payload?.workspace_roots?.[0]), event: event ?? 'UserPromptSubmit' };
}

const SHORTEST_WITH_CODE = 40;

async function promptAnswer(home: string | undefined, opts: HookOptions, payload: any, message: Message, host: HookHost): Promise<string | null> {
  const started = performance.now();
  const text = message.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').trim();
  if (!text) return null;
  if (opts.steps) {
    const { isNewMessage } = await import('./hook-state');
    if (!isNewMessage(home, { conversation: message.id ?? '', message: text, call: Number(payload.invocationNum) || 0, steps: Number(payload.initialNumSteps) || 0 })) return null;
  }
  if (!worthRouting(text)) {
    const { hookOutput, lineFor } = await import('./hook-line');
    return hookOutput(host, '', lineFor({ kind: 'none' }, text));
  }
  const session = message.id ? { id: message.id, project: message.project } : undefined;
  const request: HookRequest = { text, launcher: opts.launcher, session, project: process.env.CLAUDE_PROJECT_DIR, host };
  const asked = message.id && message.project && !message.input && text.length >= SHORTEST_WITH_CODE ? { text, session: message.id, project: message.project, host } : null;
  if (session && payload.compacted === true) (await import('./hook-state')).forgetSent(home, session.id);
  let loading: Promise<Loaded> | undefined;
  const loadWhileWaiting = (from: NonNullable<typeof asked>) => {
    loading = import('./hook-code').then((code) => code.loadFor(home, from));
    loading.catch(() => undefined);
  };
  let r: HookAnswer;
  try {
    r = await answerFor(home, request, started, asked ? () => loadWhileWaiting(asked) : undefined);
  } catch (e) {
    return whyNot(home, message, host, text, e);
  }
  for (const n of r.notes) await noteHook(home, n.level, n.message);
  if (r.closed) return whyNot(home, message, host, text);
  if (!asked) return r.output;
  try {
    return await (await import('./hook-code')).withProject(home, r.output, asked, loading);
  } catch (e: any) {
    await noteHook(home, 'problem', `nothing of the project was given with the request: ${e?.message ?? e}`);
    return r.output;
  }
}

export async function answerFor(home: string | undefined, request: HookRequest, started: number, meanwhile?: () => unknown): Promise<HookAnswer> {
  const { askHookAnswer, resolveHome } = await import('./ranker-client');
  const reply = await askHookAnswer(resolveHome(home), request, performance.now() - started, meanwhile);
  if ('answer' in reply) return reply.answer;
  if ('failed' in reply) throw Object.assign(new Error(reply.failed.message), { errcode: reply.failed.errcode });
  return (await import('./hook-route')).routeForHook(home, request, started, !reply.late);
}

async function whyNot(home: string | undefined, message: Message, host: HookHost, text: string, error?: unknown): Promise<string | null> {
  const { closedReason, failedReason } = await import('./hook-state');
  const notRun = error ? { ...failedReason(error), once: true } : closedReason(home);
  await noteHook(home, 'problem', `${notRun.why}; prompt passed through unrouted`);
  return tell(home, message.id ?? '', host, text, notRun, message.project);
}

async function tell(home: string | undefined, session: string, host: HookHost, text: string, notRun: NotRun & { once?: boolean }, project: string | undefined): Promise<string | null> {
  const listed = await listDescriptions(host.id, process.env.CLAUDE_PROJECT_DIR ?? project);
  const { SHOWS_LINE, hookOutput, lineFor } = await import('./hook-line');
  if (!host.plain && SHOWS_LINE.includes(host.id)) return hookOutput(host, '', lineFor({ kind: 'failed', ...notRun }, text) + listed);
  const { firstTime } = await import('./hook-state');
  if (notRun.reason === 'busy' && firstTime(`busy ${home} ${session}`)) return null;
  if (!firstTime(`${home} ${session}`)) return null;
  return hookOutput(host, `Synaptome ${notRun.once || notRun.passing ? 'chose no skills for this request' : 'chooses no skills in this session'}: ${notRun.why}. To check: synaptome doctor`, '');
}

function exitCodeOf(p: any): number | null {
  if (p.tool_input?.run_in_background === true) return null;
  if (p.hook_event_name === 'PostToolUse') return p.tool_response?.interrupted || p.tool_response?.backgroundTaskId ? null : 0;
  const code = /^Exit code (\d+)/.exec(String(p.error ?? ''))?.[1];
  return p.is_interrupt || !code || String(p.error).includes('Command timed out') ? null : Number(code);
}

export function observedRecord(p: any): import('@synaptome/core').SpoolRecord | null {
  const sid = typeof p?.session_id === 'string' ? p.session_id : null;
  const name = String(p?.hook_event_name ?? '');
  if (!sid || !name) return null;
  const base = { ts: new Date().toISOString(), sid, host: 'claude-code', project: typeof p.cwd === 'string' ? p.cwd : undefined };
  const tool = typeof p.tool_name === 'string' ? p.tool_name : undefined;
  const subject = tool === 'Skill' ? String(p.tool_input?.skill ?? p.tool_input?.command ?? '') || undefined : tool === 'mcp__synaptome__get_capability' ? String(p.tool_input?.capability_id ?? '') || undefined : undefined;
  if ((tool === 'Bash' || tool === 'PowerShell') && /^PostToolUse/.test(name)) {
    const code = exitCodeOf(p);
    const kinds = code === null || typeof p.tool_input?.command !== 'string' ? [] : checksIn(p.tool_input.command, code);
    return kinds.length ? { ...base, ev: 'check', subject: kinds.join('+'), reason: code === 0 ? 'passed' : 'failed' } : null;
  }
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
  if (rec.ev === 'session-start' && rec.reason === 'compact') (await import('./hook-state')).forgetSent(home, rec.sid);
  if (rec.ev === 'session-start') (await import('./meaning')).wakeRankerOf(home, launcher);
  if (rec.ev === 'stop' && rec.project) await (await import('./hook-code')).besideTool(home, { session: rec.sid, project: rec.project, host: { id: rec.host, event: 'Stop', plain: false } }, { ended: true });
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
    const { lines, problem } = (await import('./person-status')).personStatus(wrap, raw);
    theirs = lines;
    if (problem) await noteHook(home, 'note', problem);
  }
  const { statusLine, terminalText } = await import('./hook-status');
  const ours = terminalText(statusLine(home, typeof payload?.session_id === 'string' ? payload.session_id : null));
  process.stdout.write([theirs[0] ? `${theirs[0]} │ ${ours}` : ours, ...theirs.slice(1)].join('\n') + '\n');
}
