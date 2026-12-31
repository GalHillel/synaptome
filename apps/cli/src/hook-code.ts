import { LONGEST_SMALL_STEP, appendSpool, estimateTokens, openForHook } from '@synaptome/core';
import { isKnownLarge } from '@synaptome/core/large';
import { answerWith, textOf } from './tool-answer';
import { keepSent, sentTo } from './hook-state';
import type { HookHost } from './ranker-client';

export interface InProject { session: string; project: string; host: HookHost }

function gave(home: string, { session, project, host }: InProject, text: string, reason: string): void {
  appendSpool(home, { ts: new Date().toISOString(), sid: session, host: host.id, ev: 'code', project, tokens: estimateTokens(text), reason });
}

type Sent = Record<string, string>;
interface Found { text: string | null; sent: Sent; replaces?: boolean }

async function added(home: string, at: InProject, reason: string, find: (sent: Sent) => Promise<Found | null>, sent = sentTo(home, at.session)): Promise<Found | null> {
  const found = await find(sent);
  if (!found) return null;
  keepSent(home, at.session, { ...sent, ...found.sent });
  if (found.text && !found.replaces) gave(home, at, found.text, reason);
  return found;
}

type Asked = InProject & { text: string };
const IS_LARGER = 'larger request';

export function withContext(host: HookHost, output: string | null, more: string): string {
  if (host.plain) return [output, more].filter(Boolean).join('\n\n');
  const said = output ? JSON.parse(output) : {};
  if (host.steps) return JSON.stringify({ ...said, injectSteps: [...(said.injectSteps ?? []), { systemMessage: { systemMessage: more } }] });
  const context = said.hookSpecificOutput?.additionalContext;
  return JSON.stringify({ ...said, hookSpecificOutput: { hookEventName: host.event, additionalContext: context ? `${context}\n\n${more}` : more } });
}

export async function loadFor(home: string | undefined, { host, project, session, text }: Asked) {
  const sys = openForHook(home);
  if (!sys) return null;
  try {
    const { capsules, checks: { tried }, code } = sys.settings();
    const isSmall = estimateTokens(text) <= LONGEST_SMALL_STEP;
    const whole = code.whole && !isSmall && !isKnownLarge(sys.home, project, 'whole');
    const asksCode = code.lean || whole || (!isSmall && code.rename);
    const [jobs, inCode] = await Promise.all([
      capsules.enabled && !isKnownLarge(sys.home, project, 'capsules') ? import('@synaptome/capsules') : null,
      asksCode ? import('@synaptome/code/request') : null,
    ]);
    const sent = inCode || tried ? sentTo(sys.home, session) : {};
    if (tried && Boolean(sent[IS_LARGER]) === isSmall) {
      sent[IS_LARGER] = isSmall ? '' : 'yes';
      keepSent(sys.home, session, sent);
    }
    if (!isSmall) await jobs?.readSamples(sys.home, project);
    return {
      home: sys.home, isSmall, jobs, isDirect: capsules.direct, sent,
      ahead: isSmall ? undefined : jobs?.readAhead(sys.home, project),
      find: inCode?.projectAhead({ root: project, text, host: host.id, isSmall }, { ...code, whole, sent, home: sys.home }),
    };
  } finally {
    sys.close();
  }
}

export type Loaded = Awaited<ReturnType<typeof loadFor>>;

export async function withProject(at: string | undefined, output: string | null, asked: Asked, loading: Promise<Loaded> = loadFor(at, asked)): Promise<string | null> {
  const loaded = await loading;
  if (!loaded) return output;
  const { home, isSmall, jobs, isDirect, ahead, find, sent } = loaded;
  const said = jobs?.forRequest(home, { ...asked, isSmall }, isDirect, ahead);
  if (said) {
    gave(home, asked, said, 'for a job that repeats');
    return said[0] === '{' ? said : withContext(asked.host, output, said);
  }
  if (!find) return output;
  const found = await added(home, asked, 'with the request', async () => find(output?.length ?? 0), sent);
  return found?.text ? withContext(asked.host, output, found.text) : output;
}

function saved(home: string, at: InProject, text: string, shorter: string | null): string | null {
  if (!shorter) return null;
  appendSpool(home, { ts: new Date().toISOString(), sid: at.session, host: at.host.id, ev: 'output', project: at.project, tokens: estimateTokens(text) - estimateTokens(shorter) });
  return shorter;
}

export async function besideTool(home: string | undefined, at: InProject, payload: any): Promise<string | null> {
  const sys = openForHook(home);
  if (!sys) return null;
  try {
    const { capsules, checks: { afterEdit, loads, tried }, code } = sys.settings();
    const { tool_name: tool, tool_input: input = {}, tool_response: response, edited, ended, exit, known, from_plugin: isPlugin } = payload;
    const isRead = !edited && /^read$/i.test(tool);
    const inData = isRead && code.data;
    const inCode = edited ? code.rename : code.ahead || code.inSearch || code.outline;
    if (!(ended ? capsules.enabled : afterEdit || loads || tried || inCode || (!edited && code.data))) return isPlugin === true ? '{"off":true}' : null;
    if (ended) return (await import('@synaptome/capsules')).finish(sys.home, at);
    const checked = afterEdit ? await added(sys.home, at, 'after an edit', async (sent) => (await import('@synaptome/checks')).besideWork(at.project, { tool, input, exit }, sent, isPlugin === true)) : null;
    const broken = loads ? await added(sys.home, at, 'after an edit', async (sent) => (await import('@synaptome/checks')).besideEdit(at.project, { tool, input, exit }, sent)) : null;
    const untried = tried ? await added(sys.home, at, 'after an edit', async (sent) => (sent[IS_LARGER] ? (await import('@synaptome/checks')).besideNewCode(at.project, { tool, input, exit }, sent) : null)) : null;
    const text = textOf(response);
    const call = { tool, input, output: text, known };
    const look = inData ? await added(sys.home, at, 'beside a read', async (sent) => (await import('@synaptome/code/data')).firstLook(at.project, call, sent)) : null;
    const found = look ?? (inCode && (!isRead || code.outline) ? await added(sys.home, at, 'beside a search', async (sent) => (await import('@synaptome/code/request')).besideCall(at.project, call, sent, { ...code, home: sys.home })) : null);
    const shorter = saved(sys.home, at, text, found?.replaces ? found.text : null);
    return answerWith(at.host.event, response, { more: [broken?.text, checked?.text, untried?.text, found?.replaces ? null : found?.text].filter(Boolean).join('\n\n') || null, shorter });
  } finally {
    sys.close();
  }
}
