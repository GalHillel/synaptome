import { filesAhead } from './ahead';
import { firstRead } from './first-read';
import { type RequestOptions, projectForRequest } from './named';
import type { Named } from './parts';
import { askedRename, begunRename } from './renaming';
import { scanned } from './scan';
import { type ToolCall, besideSearch } from './searched';

export type { Named };

const LONGEST_CONTEXT = 9800;
const LONGEST_IN: Record<string, number> = { codex: 7500 };

interface Asked { root: string; text: string; host: string; taken: number }

interface Renames { rename?: boolean; home: string }

export function projectFor({ root, text, host, taken }: Asked, { rename, home, ...options }: RequestOptions & Renames): Named | null {
  const command = rename ? askedRename(root, home, text, options.sent ?? {}) : null;
  const most = (LONGEST_IN[host] ?? LONGEST_CONTEXT) - taken - (command?.text.length ?? 0);
  const project = projectForRequest(root, text, { ...options, most, lookup: () => scanned(root) });
  return command && project ? { text: `${command.text}\n${project.text}`, sent: { ...command.sent, ...project.sent } } : command ?? project;
}

interface Beside extends Renames { ahead?: boolean; inSearch?: boolean; outline?: boolean }

export function besideCall(root: string, call: ToolCall, sent: Record<string, string>, { ahead, home, inSearch, outline, rename }: Beside): (Named & { replaces?: boolean }) | null {
  const begun = rename ? begunRename(root, home, call, sent) : null;
  if (begun) return begun;
  const shorter = outline ? firstRead(root, call, sent) : null;
  if (shorter) return { ...shorter, replaces: true };
  return (ahead ? filesAhead(root, call, sent) : null) ?? (inSearch ? besideSearch(root, call, { sent, lookup: () => scanned(root) }) : null);
}
