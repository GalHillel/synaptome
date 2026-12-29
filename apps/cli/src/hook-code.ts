import { LONGEST_SMALL_STEP, appendSpool, estimateTokens, openForHook } from '@synaptome/core';
import { withContext } from './hook-line';
import { keepSent, sentTo } from './hook-state';
import type { HookHost } from './ranker-client';

export interface InProject { session: string; project: string; host: HookHost }

function gave(home: string, { session, project, host }: InProject, text: string, reason: string): void {
  appendSpool(home, { ts: new Date().toISOString(), sid: session, host: host.id, ev: 'code', project, tokens: estimateTokens(text), reason });
}

type Sent = Record<string, string>;
interface Found { text: string | null; sent: Sent; replaces?: boolean }

async function added(home: string, at: InProject, reason: string, find: (sent: Sent) => Promise<Found | null>): Promise<Found | null> {
  const sent = sentTo(home, at.session);
  const found = await find(sent);
  if (!found) return null;
  keepSent(home, at.session, { ...sent, ...found.sent });
  if (found.text && !found.replaces) gave(home, at, found.text, reason);
  return found;
}

export async function withProject(home: string | undefined, output: string | null, asked: InProject & { text: string }): Promise<string | null> {
  const sys = openForHook(home);
  if (!sys) return output;
  try {
    const { capsules, code } = sys.settings();
    const isSmall = estimateTokens(asked.text) <= LONGEST_SMALL_STEP;
    const said = capsules.enabled && (await import('@synaptome/capsules')).forRequest(sys.home, { ...asked, isSmall }, capsules.direct);
    if (said) {
      gave(sys.home, asked, said, 'for a job that repeats');
      return said[0] === '{' ? said : withContext(asked.host, output, said);
    }
    if (!(code.lean || (!isSmall && (code.inRequest || code.map || code.rename || code.whole)))) return output;
    const at = { root: asked.project, text: asked.text, host: asked.host.id, taken: output?.length ?? 0, isSmall };
    const found = await added(sys.home, asked, 'with the request', async (sent) => (await import('@synaptome/code/request')).projectFor(at, { ...code, sent, home: sys.home }));
    return found?.text ? withContext(asked.host, output, found.text) : output;
  } finally {
    sys.close();
  }
}

function saved(home: string, at: InProject, text: string, shorter: { text: string; key?: string } | null): string | null {
  if (!shorter) return null;
  appendSpool(home, { ts: new Date().toISOString(), sid: at.session, host: at.host.id, ev: 'output', project: at.project, tokens: estimateTokens(text) - estimateTokens(shorter.text), subject: shorter.key });
  return shorter.text;
}

export async function besideTool(home: string | undefined, at: InProject, payload: any): Promise<string | null> {
  const sys = openForHook(home);
  if (!sys) return null;
  try {
    const { capsules, checks: { afterEdit }, code, output: { shorten } } = sys.settings();
    const { tool_name: tool, tool_input: input = {}, tool_response: response, edited, ended, exit, known, from_plugin: isPlugin } = payload;
    const isRead = !edited && /^read$/i.test(tool);
    const inData = isRead && code.data;
    const inCode = edited ? code.rename : code.ahead || code.inSearch || code.outline;
    if (!(ended ? capsules.enabled : afterEdit || inCode || (!edited && (code.data || shorten)))) return isPlugin === true ? '{"off":true}' : null;
    if (ended) return (await import('@synaptome/capsules')).finish(sys.home, at);
    const checked = afterEdit ? await added(sys.home, at, 'after an edit', async (sent) => (await import('@synaptome/checks')).besideWork(at.project, { tool, input, exit }, sent, isPlugin === true)) : null;
    const { answerWith, shortResult, textOf } = await import('@synaptome/output');
    const text = textOf(response);
    const call = { tool, input, output: text, known };
    const look = inData ? await added(sys.home, at, 'beside a read', async (sent) => (await import('@synaptome/code/data')).firstLook(at.project, call, sent)) : null;
    const found = look ?? (inCode ? await added(sys.home, at, 'beside a search', async (sent) => (await import('@synaptome/code/request')).besideCall(at.project, call, sent, { ...code, home: sys.home })) : null);
    const shorter = saved(sys.home, at, text, found?.replaces ? (found as { text: string }) : shorten ? shortResult(sys.home, payload, text) : null);
    return answerWith(at.host.event, response, { more: [checked?.text, found?.replaces ? null : found?.text].filter(Boolean).join('\n\n') || null, shorter });
  } finally {
    sys.close();
  }
}
