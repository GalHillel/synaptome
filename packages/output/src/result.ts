import path from 'node:path';
import { keepOutput } from './kept';
import { shorten } from './shorten';

const SHELL = /^(?:bash|shell|powershell)$/i;

interface Call { tool_name?: unknown; tool_input?: { command?: unknown }; exit?: unknown }

export function shortResult(home: string, { tool_name: tool, tool_input: input, exit }: Call, text: string): { text: string; key?: string } | null {
  const command = input?.command;
  if (typeof command !== 'string' || !SHELL.test(String(tool))) return null;
  const shorter = shorten({ command, text, exit: Number.isInteger(exit) ? (exit as number) : null });
  if (!shorter?.removed) return shorter;
  const key = keepOutput(home, command, text);
  return key === null ? null : { key, text: `${shorter.text}\n[Shortened by Synaptome. All of it: node "${path.join(home, 'launch.mjs')}" output ${key}]` };
}
