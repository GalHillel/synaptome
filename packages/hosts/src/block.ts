import { OwnershipError } from '@synaptome/ownership';

/**
 * Synaptome's section in an instruction file such as AGENTS.md: one block between two marker comments. Everything
 * outside the markers belongs to the project and is never read as configuration, rewritten or removed.
 */
export const BLOCK_BEGIN = '<!-- synaptome:begin (managed block; remove with "synaptome hosts disconnect") -->';
export const BLOCK_END = '<!-- synaptome:end -->';
const BEGIN = /^<!-- synaptome:begin\b[^\n]*-->[ \t]*\r?$/m;
const END = /^<!-- synaptome:end -->[ \t]*\r?$/m;

function locate(text: string, file: string): { start: number; end: number } | null {
  const b = BEGIN.exec(text);
  const e = END.exec(text);
  if (!b && !e) return null;
  if (!b || !e || e.index < b.index || BEGIN.test(text.slice(b.index + b[0].length)) || END.test(text.slice(e.index + e[0].length))) throw new OwnershipError(`${file}: the Synaptome block markers are incomplete or repeated; fix them by hand`, file);
  return { start: b.index, end: e.index + e[0].replace(/\r$/, '').length };
}

export function readBlock(text: string, file = 'instructions'): string | null {
  const at = locate(text, file);
  return at ? text.slice(at.start, at.end) : null;
}

export function addBlock(text: string, body: string, file = 'instructions'): string {
  if (locate(text, file)) throw new OwnershipError(`${file} already has a Synaptome block`, file);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const block = [BLOCK_BEGIN, ...body.trim().split(/\r?\n/), BLOCK_END].join(eol);
  const sep = !text ? '' : text.endsWith('\n') ? eol : eol + eol;
  return text + sep + block + eol;
}

export function removeBlock(text: string, file = 'instructions'): string {
  const at = locate(text, file);
  if (!at) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const head = text.slice(0, at.start);
  const tail = text.slice(at.end).replace(/^\r?\n/, '');
  return (head.endsWith(eol + eol) ? head.slice(0, -eol.length) : head) + tail;
}
