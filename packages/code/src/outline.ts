import type { Definition } from './definitions';

const FEWEST = 5;

export const headerOf = ({ kind, signature }: Definition) => (kind === 'constant' ? signature.replace(/\s*(?::=|=(?![=>])).*$/, '') : signature);
const rowOf = (d: Definition) => `${'  '.repeat(d.depth)}${d.start}-${d.end} ${headerOf(d)}`;

export function outlined(definitions: Definition[], most: number): string | null {
  if (definitions.length < FEWEST) return null;
  const choices = [definitions, definitions.filter((d) => !d.depth || d.exported), definitions.filter((d) => !d.depth), definitions.filter((d) => !d.depth && d.exported)];
  const fits = (rows: string[]) => rows.reduce((n, row) => n + row.length + 1, 0) <= most;
  const rows = choices.map((some) => some.map(rowOf)).find((some) => some.length && fits(some)) ?? [];
  const kept = rows.length ? rows : definitions.filter((d) => !d.depth).map(rowOf).filter((row, i, all) => fits(all.slice(0, i + 1)));
  const left = definitions.length - kept.length;
  return [...kept, ...(left ? [`${left} more definitions are not listed`] : [])].join('\n');
}
