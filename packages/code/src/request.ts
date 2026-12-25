import { filesAhead } from './ahead';
import { firstRead } from './first-read';
import { type RequestOptions, projectForRequest } from './named';
import type { Named } from './parts';
import { scanned } from './scan';
import { type ToolCall, besideSearch } from './searched';

export type { Named };

const LONGEST_CONTEXT = 9800;
const LONGEST_IN: Record<string, number> = { codex: 7500 };

interface Asked { root: string; text: string; host: string; taken: number }

export const projectFor = ({ root, text, host, taken }: Asked, options: RequestOptions): Named | null =>
  projectForRequest(root, text, { ...options, most: (LONGEST_IN[host] ?? LONGEST_CONTEXT) - taken, lookup: () => scanned(root) });

interface Beside { ahead?: boolean; inSearch?: boolean; outline?: boolean }

export function besideCall(root: string, call: ToolCall, sent: Record<string, string>, { ahead, inSearch, outline }: Beside): (Named & { replaces?: boolean }) | null {
  const shorter = outline ? firstRead(root, call, sent) : null;
  if (shorter) return { ...shorter, replaces: true };
  return (ahead ? filesAhead(root, call, sent) : null) ?? (inSearch ? besideSearch(root, call, { sent, lookup: () => scanned(root) }) : null);
}
