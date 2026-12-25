import type { Definition } from './definitions';

export interface Piece { start: number; end: number; name: string | null }

const LONGEST = 750;
const SMALLEST_BEFORE_DEFINITION = 250;

function nameOf(start: number, end: number, definitions: Definition[]): string | null {
  const inside = definitions.filter((d) => d.start <= end && d.end >= start);
  const starting = inside.filter((d) => d.start >= start).sort((a, b) => a.depth - b.depth)[0];
  return (starting ?? inside.sort((a, b) => b.depth - a.depth)[0])?.name ?? null;
}

export function piecesOf(lines: string[], definitions: Definition[]): Piece[] {
  const starts = new Set(definitions.map(({ start }) => start));
  const pieces: Piece[] = [];
  let [start, size] = [1, 0];
  const close = (end: number) => {
    if (lines.slice(start - 1, end).some((line) => line.trim())) pieces.push({ start, end, name: nameOf(start, end, definitions) });
    [start, size] = [end + 1, 0];
  };
  for (const [i, line] of lines.entries()) {
    if (i + 1 > start && (size + line.length > LONGEST || (size > SMALLEST_BEFORE_DEFINITION && starts.has(i + 1)))) close(i);
    size += line.length + 1;
  }
  close(lines.length);
  return pieces;
}
