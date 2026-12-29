import { isGrave, isPlace, isSignal, shapeOf } from './lines';

const REPEATS = 6;
const LAST = 10;
const MOST_ALIKE = 20;
const MOST_LINES = 200;
const WHOLE_REPORTS = 8;
const HEADING = 2;
const FIRST = 20;
const END = 40;

export function rareLines(lines: string[]): { lines: string[]; removed: number } {
  const shapes = lines.map(shapeOf);
  const seen = new Map<string, number>();
  for (const shape of shapes) seen.set(shape, (seen.get(shape) ?? 0) + 1);
  const given = new Map<string, number>();
  const reports = inReports(lines, shapes);
  const last = lines.length - LAST;
  const keep = lines.map((line, i) => {
    const before = given.get(shapes[i]) ?? 0;
    given.set(shapes[i], before + 1);
    if (reports.has(i) && i < last) return reports.get(i)! || (isGrave(line) && seen.get(shapes[i])! < REPEATS);
    if (i >= last || !line.trim() || seen.get(shapes[i])! < REPEATS) return true;
    return before < (isSignal(line) ? MOST_ALIKE : 1);
  });
  return joined(lines, within(lines, keep));
}

function inReports(lines: string[], shapes: string[]): Map<number, boolean> {
  const starts = lines.flatMap((line, i) => (/^\S/.test(line) && !lines[i - 1]?.trim() ? [i] : []));
  const blocks = starts.map((start, n) => ({ start, end: starts[n + 1] ?? lines.length })).filter(({ start, end }) => end - start > HEADING && lines.slice(start, end).some(isSignal));
  const alike = [...Map.groupBy(blocks, ({ start }) => shapes[start]).values()].filter((group) => group.length > 2);
  return new Map(alike.flatMap((group) => group.flatMap(({ start, end }, n) => Array.from({ length: end - start }, (_, i): [number, boolean] => [start + i, n < WHOLE_REPORTS || i < HEADING]))));
}

function within(lines: string[], keep: boolean[]): boolean[] {
  const kept = keep.flatMap((k, i) => (k ? [i] : []));
  if (kept.length <= MOST_LINES) return keep;
  const chosen = new Set([...kept.slice(0, FIRST), ...kept.slice(-END)]);
  const ranked = [kept.filter((i) => isGrave(lines[i])), kept.filter((i) => isPlace(lines[i])), kept.filter((i) => isSignal(lines[i])), kept].map((list) => fromBothEnds(list)).flat();
  for (const i of ranked) for (const n of [i, i - 1, i + 1]) if (chosen.size < MOST_LINES && keep[n]) chosen.add(n);
  return keep.map((_, i) => chosen.has(i));
}

const fromBothEnds = (list: number[]) => list.map((_, i) => list[i % 2 ? list.length - 1 - (i >> 1) : i >> 1]);

function joined(lines: string[], keep: boolean[]): { lines: string[]; removed: number } {
  const out: string[] = [];
  let removed = 0;
  for (let i = 0; i < lines.length;) {
    if (keep[i]) { out.push(lines[i++]); continue; }
    let end = i;
    while (end < lines.length && (!keep[end] || (!lines[end].trim() && end + 1 < lines.length && !keep[end + 1]))) end++;
    out.push(`[${end - i} ${end - i === 1 ? 'line' : 'lines'} left out]`);
    removed += end - i;
    i = end;
  }
  return { lines: out, removed };
}
