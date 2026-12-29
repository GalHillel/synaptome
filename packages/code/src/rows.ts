import path from 'node:path';

export interface Row { at: string; cells: string[]; text: string }
export interface Table { names: string[]; rows: Row[]; broken: Row[]; unit: string }

const MOST_COLUMNS = 60;
const FEWEST_ROWS = 20;
const SEPARATORS = [',', '\t', ';', '|'];

export function cellsOf(line: string, separator: string): string[] | null {
  const cells: string[] = [];
  let at = 0;
  while (at <= line.length) {
    if (line[at] !== '"') {
      const end = line.indexOf(separator, at);
      cells.push(line.slice(at, end < 0 ? line.length : end));
      if (end < 0) return cells;
      at = end + 1;
      continue;
    }
    let cell = '';
    for (at++; ; at++) {
      if (at >= line.length) return null;
      if (line[at] !== '"') cell += line[at];
      else if (line[at + 1] === '"') { cell += '"'; at++; } else break;
    }
    cells.push(cell);
    if (++at >= line.length) return cells;
    if (line[at] !== separator) return null;
    at++;
  }
  return cells;
}

const mostCommon = (counts: number[]) => [...Map.groupBy(counts, (n) => n)].reduce((a, b) => (b[1].length > a[1].length ? b : a))[0];

function separated(lines: string[]): Table | null {
  const separator = SEPARATORS.reduce((a, b) => (lines[0].split(b).length > lines[0].split(a).length ? b : a));
  const names = cellsOf(lines[0], separator);
  if (!names || names.length < 2 || names.length > MOST_COLUMNS || names.some((name) => !name.trim() || /^-?[\d.]+$/.test(name))) return null;
  const all = lines.slice(1).flatMap((text, i) => (text.trim() ? [{ at: String(i + 2), cells: cellsOf(text, separator), text }] : []));
  const read = all.filter((row): row is Row => !!row.cells);
  if (read.length < Math.max(FEWEST_ROWS, all.length) || mostCommon(read.map(({ cells }) => cells.length)) !== names.length) return null;
  const isWhole = ({ cells }: Row) => cells.length === names.length;
  return { names, rows: read.filter(isWhole), broken: read.filter((row) => !isWhole(row)), unit: 'line' };
}

const asCell = (value: unknown) => (value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function ofRecords(all: { at: string; value: unknown; text: string }[], unit: string): Table | null {
  const records = all.filter((one): one is { at: string; value: Record<string, unknown>; text: string } => isRecord(one.value));
  const names = [...new Set(records.flatMap(({ value }) => Object.keys(value)))];
  if (records.length < FEWEST_ROWS || records.length < all.length / 2 || names.length > MOST_COLUMNS) return null;
  return {
    names,
    rows: records.map(({ at, value, text }) => ({ at, text, cells: names.map((name) => asCell(value[name])) })),
    broken: all.filter(({ value }) => !isRecord(value)).map(({ at, text }) => ({ at, text, cells: [] })),
    unit,
  };
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function listIn(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  const lists = isRecord(value) ? Object.values(value).filter(Array.isArray) : [];
  return lists.length === 1 ? lists[0] : null;
}

export function tableIn(file: string, text: string): Table | null {
  const kind = path.posix.extname(file).toLowerCase();
  const lines = text.split('\n');
  if (kind === '.json') return ofRecords((listIn(parsed(text)) ?? []).map((value, i) => ({ at: String(i + 1), value, text: JSON.stringify(value) })), 'item');
  if (/^\.(?:jsonl|ndjson)$/.test(kind) || (/^\s*\{/.test(lines[0]) && isRecord(parsed(lines[0])))) return ofRecords(lines.flatMap((line, i) => (line.trim() ? [{ at: String(i + 1), value: parsed(line), text: line }] : [])), 'line');
  return separated(lines);
}
