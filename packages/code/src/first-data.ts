import path from 'node:path';
import { isGrave, shapeOf } from '@synaptome/output/lines';
import { type Unlike, lookAt } from './columns';
import { readable, shown } from './parts';
import { isProjectFolder, placeIn } from './project-files';
import { tableIn } from './rows';
import type { ToolCall } from './searched';

const DATA = /\.(?:csv|tsv|jsonl?|ndjson|log|txt|out|dat)$/i;
const LONG = 4000;
const LONGEST = 3800;
const FIRST_LINES = 15;
const LONGEST_FIRST = 1200;
const LAST_LINES = 3;
const LONGEST_LINE = 160;
const MOST_ALIKE = 5;
const MOST_SHAPES = 8;
const RARE = 5;
const REGULAR = 0.5;
const WORTH_IT = 0.6;

const cut = (text: string) => (text.length > LONGEST_LINE ? `${text.slice(0, LONGEST_LINE)}...` : text);

function linesUnlike(text: string): { about: string[]; unlike: Unlike[]; unit: string } | null {
  const lines = text.split('\n').map((line, i) => ({ at: String(i + 1), text: line, cells: [], shape: shapeOf(line) })).filter((line) => line.text.trim());
  const shapes = [...Map.groupBy(lines, ({ shape }) => shape).values()].sort((a, b) => b.length - a.length);
  if (shapes.length > lines.length * REGULAR) return null;
  const often = shapes.filter((same) => same.length > RARE);
  const rare = shapes.filter((same) => same.length <= RARE).flat();
  const some = often.slice(0, MOST_SHAPES).map((same) => `${same.length} lines like: ${cut(same[0].text)}`);
  return {
    unit: 'line',
    about: [...some, ...(often.length > MOST_SHAPES ? [`and ${often.length - MOST_SHAPES} more kinds that come more than ${RARE} times`] : [])],
    unlike: [{ why: 'a failure is reported', rows: lines.filter((line) => isGrave(line.text)) }, { why: `the form comes at most ${RARE} times`, rows: rare.filter((line) => !isGrave(line.text)) }].filter(({ rows }) => rows.length),
  };
}

function told(unlike: Unlike[], unit: string, room: number): string[] {
  const out: string[] = [];
  let left = room;
  const say = (line: string) => line.length < left && ((left -= line.length + 1), out.push(line));
  for (const { why, rows } of unlike) {
    const more = rows.length - MOST_ALIKE;
    if (!say(`${rows.length} ${unit}${rows.length > 1 ? 's' : ''}: ${why}${more > 0 ? `; the first ${MOST_ALIKE}, then ${unit}s ${rows.slice(MOST_ALIKE, 4 * MOST_ALIKE).map(({ at }) => at).join(', ')}${more > 3 * MOST_ALIKE ? ' and more' : ''}` : ''}`)) break;
    for (const { at, text } of rows.slice(0, MOST_ALIKE)) say(`${unit} ${at}: ${cut(text)}`);
  }
  return out;
}

function beginning(output: string): string | null {
  for (let lines = FIRST_LINES; lines > 0; lines--) {
    const end = new RegExp(`^ *0*${lines + 1}[:|\\t]`, 'm').exec(output)?.index;
    if (end !== undefined && end <= LONGEST_FIRST) return output.slice(0, end);
  }
  return null;
}

export function firstLook(root: string, { tool, input, output }: ToolCall, sent: Record<string, string>): { text: string; sent: Record<string, string>; replaces: true } | null {
  const asked = input.filePath ?? input.file_path;
  if (tool.toLowerCase() !== 'read' || typeof asked !== 'string' || !DATA.test(asked) || output.length <= LONG || Number(input.offset ?? 0) > 1 || !isProjectFolder(root)) return null;
  const file = path.relative(root, path.resolve(root, asked)).replaceAll(path.sep, '/');
  const key = `data="${shown(file)}"`;
  const place = sent[key] ? null : placeIn(root, file);
  const text = place && !place.isFolder ? readable(root, place) : null;
  const lines = text?.split('\n') ?? [];
  const first = text && Number(input.limit ?? Infinity) >= Math.min(lines.length, 2000) ? beginning(output) : null;
  if (!text || first === null) return null;
  const table = tableIn(file, text);
  const seen = table ? { ...lookAt(table), unit: table.unit } : /\.json$/i.test(file) ? null : linesUnlike(text);
  if (!seen) return null;
  const last = table?.unit === 'item' ? [] : lines.slice(-LAST_LINES).map((line, i) => `${lines.length - LAST_LINES + i + 1}: ${cut(line)}`);
  const head = `${first}${last.length ? `...\n${last.join('\n')}\n` : ''}
[Synaptome shows only the beginning${last.length ? ' and the end' : ''} of this file. It has ${lines.length} lines${table ? ` and ${table.rows.length + table.broken.length} ${table.unit === 'item' ? 'items' : 'rows'}` : ''}. What is in all of it:]
${seen.about.map(cut).join('\n')}`;
  const end = '\n[To count, add up, filter or change it, run a small script over the file. Reading it again gives all of it, offset and limit give a part.]';
  const unlike = told(seen.unlike, seen.unit, LONGEST - head.length - end.length - 60);
  const whole = `${head}${seen.unlike.length ? `\n[Unlike the others:]\n${unlike.join('\n')}` : ''}${end}`;
  return whole.length <= LONGEST && whole.length < output.length * WORTH_IT ? { text: whole, sent: { [key]: 'shown' }, replaces: true } : null;
}
