import { LONGEST_SMALL_STEP, appendSpool, estimateTokens, openForHook } from '@synaptome/core';
import type { Named } from '@synaptome/code/request';
import { withContext } from './hook-line';
import { keepSent, sentTo } from './hook-state';
import type { HookHost } from './ranker-client';

const LONGEST_CONTEXT = 9800;
const LONGEST_IN: Record<string, number> = { codex: 7500 };

export interface InProject { session: string; project: string; host: HookHost }

function give(home: string, { session, project, host }: InProject, sent: Record<string, string>, found: Named, reason: string): void {
  keepSent(home, session, { ...sent, ...found.sent });
  appendSpool(home, { ts: new Date().toISOString(), sid: session, host: host.id, ev: 'code', project, tokens: estimateTokens(found.text), reason });
}

export async function withProject(home: string | undefined, output: string | null, asked: InProject & { text: string }): Promise<string | null> {
  if (estimateTokens(asked.text) <= LONGEST_SMALL_STEP) return output;
  const sys = openForHook(home);
  if (!sys) return output;
  try {
    const { inRequest: named, map, whole } = sys.settings().code;
    if (!named && !map && !whole) return output;
    const { projectForRequest, scanned } = await import('@synaptome/code/request');
    const sent = sentTo(sys.home, asked.session);
    const most = (LONGEST_IN[asked.host.id] ?? LONGEST_CONTEXT) - (output?.length ?? 0);
    const found = projectForRequest(asked.project, asked.text, { named, map, whole, sent, most, lookup: () => scanned(asked.project) });
    if (!found) return output;
    give(sys.home, asked, sent, found, 'with the request');
    return withContext(asked.host, output, found.text);
  } finally {
    sys.close();
  }
}

const inShapeOf = (response: any, text: string) => (typeof response === 'string' ? text : { ...response, [typeof response.stdout === 'string' ? 'stdout' : 'output']: text });

function textOf(response: any): string {
  if (typeof response === 'string') return response;
  const text = response?.stdout ?? response?.output ?? response?.content;
  return typeof text === 'string' && text ? text : Array.isArray(response?.filenames) ? response.filenames.join('\n') : '';
}

const SHELL = /^(?:bash|shell|powershell)$/i;

async function besideSearching(home: string, at: InProject, payload: any, output: string): Promise<string | null> {
  const { besideSearch, scanned } = await import('@synaptome/code/request');
  const sent = sentTo(home, at.session);
  const call = { tool: String(payload.tool_name ?? ''), input: payload.tool_input ?? {}, output };
  const found = besideSearch(at.project, call, { sent, lookup: () => scanned(at.project) });
  if (!found) return null;
  give(home, at, sent, found, 'beside a search');
  return found.text;
}

async function shorterOutput(home: string, at: InProject, payload: any, text: string): Promise<string | null> {
  if (!SHELL.test(payload.tool_name)) return null;
  const shorter = (await import('@synaptome/output')).shortResult(home, { command: payload.tool_input?.command, text, exit: payload.exit });
  if (!shorter) return null;
  appendSpool(home, { ts: new Date().toISOString(), sid: at.session, host: at.host.id, ev: 'output', project: at.project, tokens: estimateTokens(text) - estimateTokens(shorter.text), subject: shorter.key });
  return shorter.text;
}

export async function besideTool(home: string | undefined, at: InProject, payload: any): Promise<string | null> {
  const sys = openForHook(home);
  if (!sys) return null;
  try {
    const { code: { inSearch }, output: { shorten } } = sys.settings();
    if (!inSearch && !shorten) return payload.from_plugin === true ? '{"off":true}' : null;
    const text = textOf(payload.tool_response);
    const more = inSearch ? await besideSearching(sys.home, at, payload, text) : null;
    const shorter = shorten ? await shorterOutput(sys.home, at, payload, text) : null;
    return more || shorter ? JSON.stringify({ hookSpecificOutput: { hookEventName: at.host.event, ...(more ? { additionalContext: more } : {}), ...(shorter ? { updatedToolOutput: inShapeOf(payload.tool_response, shorter) } : {}) } }) : null;
  } finally {
    sys.close();
  }
}
