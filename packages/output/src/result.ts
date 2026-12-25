import path from 'node:path';
import { keepOutput } from './kept';
import { shorten } from './shorten';

const SHELL = /^(?:bash|shell|powershell)$/i;

const inShapeOf = (response: any, text: string) => (typeof response === 'string' ? text : { ...response, [typeof response.stdout === 'string' ? 'stdout' : 'output']: text });

export function answerWith(event: string, response: unknown, { more, shorter }: { more: string | null; shorter: string | null }): string | null {
  if (!more && !shorter) return null;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...(more ? { additionalContext: more } : {}), ...(shorter ? { updatedToolOutput: inShapeOf(response, shorter) } : {}) } });
}

export function textOf(response: any): string {
  if (typeof response === 'string') return response;
  const text = response?.stdout ?? response?.output ?? response?.content;
  return typeof text === 'string' && text ? text : Array.isArray(response?.filenames) ? response.filenames.join('\n') : '';
}

interface Call { tool_name?: unknown; tool_input?: { command?: unknown }; exit?: unknown }

export function shortResult(home: string, { tool_name: tool, tool_input: input, exit }: Call, text: string): { text: string; key?: string } | null {
  const command = input?.command;
  if (typeof command !== 'string' || !SHELL.test(String(tool))) return null;
  const shorter = shorten({ command, text, exit: Number.isInteger(exit) ? (exit as number) : null });
  if (!shorter?.removed) return shorter;
  const key = keepOutput(home, command, text);
  return key === null ? null : { key, text: `${shorter.text}\n[Shortened by Synaptome. All of it: node "${path.join(home, 'launch.mjs')}" output ${key}]` };
}
