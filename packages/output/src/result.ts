import path from 'node:path';
import { keepOutput } from './kept';
import { shorten } from './shorten';

export function shortResult(home: string, { command, text, exit }: { command: unknown; text: string; exit: unknown }): { text: string; key?: string } | null {
  if (typeof command !== 'string') return null;
  const shorter = shorten({ command, text, exit: Number.isInteger(exit) ? (exit as number) : null });
  if (!shorter?.removed) return shorter;
  const key = keepOutput(home, command, text);
  return key === null ? null : { key, text: `${shorter.text}\n[Shortened by Synaptome. All of it: node "${path.join(home, 'launch.mjs')}" output ${key}]` };
}
