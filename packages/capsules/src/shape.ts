import type { Files } from './sandbox';

const TABLE = /\.(?:csv|tsv)$/i;
const JSON_FILE = /\.json$/i;
const FEWEST_ENTRIES = 2;
const SAME_AGAIN = /(?<![^\s=:([])([^,;]+)(?:[,;] ?\1)+(?![^\s)\]])/g;
const ISO_DATE = /^\d{4}-\d\d(?:-\d\d)?/;
const PARTS = /(?<!\d)(\d\d?)([-/.])(\d\d?)\2\d{4}(?!\d)|((?<!\d)\d{4}(?=[-/]\d|\.\d+\.\d)|(?<=\d[-/])\d{4}(?!\d))|\p{N}+|\p{L}[\p{L}\p{M}]*(?:[ '’-]+\p{L}[\p{L}\p{M}]*)*/gu;

const FIELD = /(?<![\p{L}\p{N}_/.-])(\p{L}[\p{L}\p{M}\p{N}_-]*(?: \p{L}[\p{L}\p{M}\p{N}_-]*){0,3})["']?\s*(?::(?!\/)|=(?!=))|<(\p{L}[\w:.-]*)/gu;

const linesOf = (text: string) => text.replaceAll('\r\n', '\n').split('\n').filter((line) => line.trim());

const kindOf = (value: string) =>
  value.trim().replace(PARTS, (part, first, by, second, year) => {
    if (first) return `${first > 12 ? 'day' : '0'}${by}${second > 12 ? 'day' : '0'}${by}year`;
    if (/^\p{L}/u.test(part)) return 'a';
    return year ? 'year' : '0';
  });

function splitRow(line: string, by: string): string[] {
  const out: string[] = [''];
  let quoted = false;
  for (const c of line) {
    if (c === '"') quoted = !quoted;
    if (c === by && !quoted) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((cell) => cell.replace(/^"|"$/g, ''));
}

function tableOf(text: string) {
  const [head = '', ...lines] = linesOf(text);
  const by = [';', '\t', ','].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  return { head, names: splitRow(head, by), rows: lines.map((line) => splitRow(line, by)), hasQuotes: lines.some((line) => line.includes('"')) };
}

function tableShape(text: string): string[] {
  const { head, names, rows, hasQuotes } = tableOf(text);
  const shapes = new Set([`head ${head.trim()}`, rows.length ? 'rows' : 'no rows']);
  if (hasQuotes) shapes.add('quotes');
  for (const cells of rows) {
    if (cells.length !== names.length) shapes.add(`a row of ${cells.length}`);
    cells.forEach((cell, i) => {
      shapes.add(`${names[i]} ${kindOf(cell)}`);
      if (cell !== cell.trim()) shapes.add(`${names[i]} with spaces around it`);
    });
  }
  names.forEach((name, i) => {
    const column = rows.map((row) => row[i] ?? '');
    if (i === 0 && new Set(column).size < column.length) shapes.add(`${name} repeats`);
    if (column.every((cell) => ISO_DATE.test(cell)) && column.some((cell, k) => k && cell < column[k - 1])) shapes.add(`${name} not in order`);
  });
  return [...shapes];
}

const keysOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join() : null);

function isLookup(value: object): boolean {
  const kinds = new Set(Object.values(value).map(keysOf));
  return Object.keys(value).length >= FEWEST_ENTRIES && kinds.size === 1 && !kinds.has(null) && !kinds.has('');
}

function jsonShape(value: unknown, at = ''): string[] {
  if (Array.isArray(value)) return [`${at} ${value.length ? 'list' : 'empty list'}`, ...value.flatMap((one) => jsonShape(one, `${at}[]`))];
  if (value && typeof value === 'object' && isLookup(value)) return [`${at} entries`, ...Object.values(value).flatMap((one) => jsonShape(one, `${at}{}`))];
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, one]) => jsonShape(one, `${at}.${key}`)).concat(`${at} ${Object.keys(value).sort().join(',')}`);
  return [`${at} ${typeof value === 'string' ? kindOf(value) : value === null ? 'null' : typeof value === 'number' && value < 0 ? 'negative' : typeof value}`];
}

function textsIn(value: unknown, at: string): [string, string][] {
  if (typeof value === 'string') return [[at, value]];
  if (!value || typeof value !== 'object') return [];
  const isMany = Array.isArray(value) || isLookup(value);
  return Object.entries(value).flatMap(([key, one]) => textsIn(one, isMany ? `${at}[]` : `${at}.${key}`));
}

export function cellsOf(name: string, text: string): [string, string][] {
  if (TABLE.test(name)) {
    const { names, rows } = tableOf(text);
    return rows.flatMap((cells) => cells.map((cell, i): [string, string] => [names[i], cell.trim()]));
  }
  try {
    return JSON_FILE.test(name) ? textsIn(JSON.parse(text), '') : [];
  } catch {
    return [];
  }
}

export function shapesOf(name: string, text: string): string[] {
  if (!text.trim()) return ['empty'];
  if (TABLE.test(name)) return tableShape(text);
  if (JSON_FILE.test(name)) {
    try {
      return [...new Set(jsonShape(JSON.parse(text)))];
    } catch {
      return ['not JSON'];
    }
  }
  return [...new Set(linesOf(text).map((line) => kindOf(line.trimEnd()).replace(/^\s+/, ' ').replace(SAME_AGAIN, '$1')))];
}

const fieldsOf = (text: string) => [...text.matchAll(FIELD)].map(([, label, tag]) => label ?? tag);

function missingName(name: string, text: string, seen: string[]): string | null {
  if (TABLE.test(name) || JSON_FILE.test(name)) return null;
  const namesOf = (one: string) => new Set([...fieldsOf(one), ...(seen.length > 1 ? linesOf(one).map((line) => line.trim()) : [])]);
  const [first, ...others] = seen.map(namesOf);
  const now = namesOf(text);
  const missing = [...(first ?? [])].find((one) => !now.has(one) && others.every((names) => names.has(one)));
  return missing === undefined ? null : `no "${missing}" any more`;
}

export function newShape(name: string, text: string, seen: string[]): string | null {
  const known = new Set(seen.flatMap((one) => shapesOf(name, one)));
  return shapesOf(name, text).find((shape) => !known.has(shape)) ?? missingName(name, text, seen);
}

const ordered = (value: unknown): unknown => (Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, ordered(v)])) : value);

export function comparable(name: string, text: string): string {
  if (JSON_FILE.test(name)) {
    try {
      return JSON.stringify(ordered(JSON.parse(text)), null, 1);
    } catch {
    }
  }
  return text.replaceAll('\r\n', '\n').split('\n').map((line) => line.trimEnd()).join('\n').trimEnd();
}

export interface Difference { file: string; line: number; before: string; now: string }

export function difference(before: Files, now: Files): Difference | null {
  for (const file of [...new Set([...Object.keys(before), ...Object.keys(now)])].sort()) {
    if (!(file in now)) return { file, line: 0, before: 'written', now: 'not written' };
    if (!(file in before)) return { file, line: 0, before: 'not written', now: 'written' };
    const [a, b] = [before[file], now[file]].map((text) => comparable(file, text).split('\n'));
    const line = Array.from({ length: Math.max(a.length, b.length) }).findIndex((_, i) => a[i] !== b[i]);
    if (line >= 0) return { file, line: line + 1, before: (a[line] ?? 'the end').trim().slice(0, 160), now: (b[line] ?? 'the end').trim().slice(0, 160) };
  }
  return null;
}
