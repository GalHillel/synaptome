import { isKnownLarge, noteLarge } from '@synaptome/core/large';
import { filesAhead } from './ahead';
import { firstRead } from './first-read';
import { leanRule } from './lean';
import { type Lookup, type RequestOptions, projectForRequest } from './named';
import type { Named } from './parts';
import { askedRename, begunRename } from './renaming';
import { scanned } from './scan';
import { type ToolCall, besideSearch } from './searched';

export type { Named };

const LONGEST_CONTEXT = 9800;
const LONGEST_IN: Record<string, number> = { codex: 7500 };

interface Asked { root: string; text: string; host: string; taken: number; isSmall?: boolean }

function definitionsOf(home: string, root: string): Lookup | null {
  if (isKnownLarge(home, root, 'definitions')) return null;
  const found = scanned(root);
  if (!found) noteLarge(home, root, 'definitions');
  return found;
}

interface Renames { rename?: boolean; home: string }
interface AtRequest extends Omit<RequestOptions, 'named' | 'lookup' | 'most' | 'tooLarge'>, Renames { inRequest?: boolean; lean?: boolean }

export function projectFor({ root, text, host, taken, isSmall }: Asked, { rename, home, inRequest, lean, sent = {}, ...options }: AtRequest): Named | null {
  if (isSmall) return lean ? leanRule(text, sent) : null;
  const first = [rename && askedRename(root, home, text, sent), lean && leanRule(text, sent)].filter((found) => !!found);
  const most = (LONGEST_IN[host] ?? LONGEST_CONTEXT) - taken - first.reduce((length, found) => length + found.text.length + 1, 0);
  const all = [...first, projectForRequest(root, text, { ...options, named: inRequest, sent, most, lookup: () => definitionsOf(home, root), tooLarge: () => noteLarge(home, root, 'whole') })].filter((found) => !!found);
  return all.length ? { text: all.map((found) => found.text).join('\n'), sent: Object.assign({}, ...all.map((found) => found.sent)) } : null;
}

export function projectAhead(asked: Omit<Asked, 'taken'>, options: AtRequest): (taken: number) => Named | null {
  const found = projectFor({ ...asked, taken: 0 }, options);
  return (taken) => (!found || taken + found.text.length <= (LONGEST_IN[asked.host] ?? LONGEST_CONTEXT) ? found : projectFor({ ...asked, taken }, options));
}

interface Beside extends Renames { ahead?: boolean; inSearch?: boolean; outline?: boolean }

export async function besideCall(root: string, call: ToolCall, sent: Record<string, string>, { ahead, home, inSearch, outline, rename }: Beside): Promise<(Named & { replaces?: boolean }) | null> {
  const begun = rename ? begunRename(root, home, call, sent) : null;
  if (begun) return begun;
  const shorter = outline ? firstRead(root, call, sent) : null;
  if (shorter) return { ...shorter, replaces: true };
  return (ahead ? filesAhead(root, call, sent) : null) ?? (inSearch ? await besideSearch(root, call, { sent, isLarge: isKnownLarge(home, root, 'definitions'), lookup: () => definitionsOf(home, root) }) : null);
}
