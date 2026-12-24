export interface Segments { fixed: string; conversation: string; toolOutput: string }
export interface TokenUse { input: number; cacheRead: number; cacheWrite: number; output: number }
export type ProtocolName = 'chat' | 'responses' | 'messages' | 'gemini';

const ADDRESS: [ProtocolName, RegExp][] = [
  ['chat', /\/chat\/completions$/],
  ['responses', /\/responses$/],
  ['messages', /\/messages$/],
  ['gemini', /:(streamG|g)enerateContent$/],
];
export const protocolOf = (url: string): ProtocolName | null => ADDRESS.find(([, pattern]) => pattern.test(url))?.[0] ?? null;

const json = (value: unknown) => (value === undefined ? '' : JSON.stringify(value));
export function textOf(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join('\n');
  if (!content || typeof content !== 'object') return '';
  return content.text ?? textOf(content.content ?? content.output ?? content.parts ?? content.functionResponse?.response ?? '');
}

const READERS: Record<ProtocolName, (body: any, add: (kind: keyof Segments, text: string) => void) => void> = {
  chat(body, add) {
    add('fixed', json(body.tools));
    for (const m of body.messages ?? []) {
      add(m.role === 'system' || m.role === 'developer' ? 'fixed' : m.role === 'tool' ? 'toolOutput' : 'conversation', textOf(m.content));
      add('conversation', json(m.tool_calls));
      add('conversation', m.reasoning_content ?? '');
    }
  },
  responses(body, add) {
    add('fixed', json(body.tools));
    add('fixed', body.instructions ?? '');
    for (const item of typeof body.input === 'string' ? [{ role: 'user', content: body.input }] : (body.input ?? [])) {
      const output = /_output$/.test(item.type ?? '');
      const call = /_call$/.test(item.type ?? '');
      add(output ? 'toolOutput' : item.role === 'system' || item.role === 'developer' ? 'fixed' : 'conversation', output ? textOf(item.output) || json(item.output) : call ? json(item) : textOf(item));
    }
  },
  messages(body, add) {
    add('fixed', json(body.tools));
    add('fixed', textOf(body.system));
    for (const m of body.messages ?? []) {
      for (const part of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content ?? [])) {
        if (part.type === 'tool_result') add('toolOutput', textOf(part.content));
        else add('conversation', part.type === 'tool_use' ? json({ name: part.name, input: part.input }) : (part.thinking ?? textOf(part)));
      }
    }
  },
  gemini(body, add) {
    add('fixed', json(body.tools));
    add('fixed', textOf(body.systemInstruction ?? body.system_instruction));
    for (const c of body.contents ?? []) {
      for (const part of c.parts ?? []) {
        if (part.functionResponse) add('toolOutput', json(part.functionResponse.response));
        else add('conversation', part.functionCall ? json(part.functionCall) : textOf(part));
      }
    }
  },
};

export function segments(protocol: ProtocolName, body: any): Segments {
  const lists: Record<keyof Segments, string[]> = { fixed: [], conversation: [], toolOutput: [] };
  READERS[protocol](body, (kind, text) => { if (text) lists[kind].push(text); });
  return { fixed: lists.fixed.join('\n'), conversation: lists.conversation.join('\n'), toolOutput: lists.toolOutput.join('\n') };
}

function events(response: string): any[] {
  const parse = (text: string) => { try { return [JSON.parse(text)]; } catch { return []; } };
  const lines = response.split(/\r?\n/).filter((line) => line.startsWith('data:'));
  return (lines.length ? lines.map((line) => line.slice(5).trim()) : [response]).flatMap(parse);
}

export function saidIn(response: string): string {
  const pieces = events(response).map((e) => e.choices?.[0]?.delta ?? e.choices?.[0]?.message).filter(Boolean);
  return pieces.flatMap((d) => [d.reasoning_content, d.content, ...(d.tool_calls ?? []).flatMap((t: any) => [t.function?.name, t.function?.arguments])]).filter(Boolean).join('');
}

export function usageOf(protocol: ProtocolName, response: string): TokenUse | null {
  const seen = events(response);
  if (protocol === 'messages') {
    const merged = Object.assign({}, ...seen.map((e) => e.message?.usage ?? e.usage ?? {}));
    const cutOff = seen.some((e) => e.message) && !seen.some((e) => !e.message && e.usage);
    if (cutOff || merged.input_tokens === undefined || merged.output_tokens === undefined) return null;
    const cacheRead = merged.cache_read_input_tokens ?? 0;
    const cacheWrite = merged.cache_creation_input_tokens ?? 0;
    return { input: merged.input_tokens + cacheRead + cacheWrite, cacheRead, cacheWrite, output: merged.output_tokens };
  }
  if (protocol === 'gemini') {
    const u = seen.map((e) => e.usageMetadata).filter(Boolean).at(-1);
    return u ? { input: u.promptTokenCount ?? 0, cacheRead: u.cachedContentTokenCount ?? 0, cacheWrite: 0, output: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) } : null;
  }
  const u = seen.map((e) => e.usage ?? e.response?.usage).filter(Boolean).at(-1);
  if (!u) return null;
  const details = u.prompt_tokens_details ?? u.input_tokens_details;
  return { input: u.prompt_tokens ?? u.input_tokens, cacheRead: details?.cached_tokens ?? 0, cacheWrite: 0, output: u.completion_tokens ?? u.output_tokens };
}
