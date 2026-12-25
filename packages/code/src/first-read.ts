import path from 'node:path';
import { definitionsIn } from './definitions';
import { languageOf } from './languages';
import { outlined } from './outline';
import { type Named, readable, shown } from './parts';
import { isProjectFolder, placeIn } from './project-files';
import type { ToolCall } from './searched';

const MANY_LINES = 400;
const FIRST_LINES = 60;
const LONGEST_OUTLINE = 4000;
const WORTH_IT = 0.6;
const MOST_LINES_OF_A_READ = 2000;

function isWhole({ offset, limit }: Record<string, unknown>, lines: number): boolean {
  return Number(offset ?? 0) <= 1 && Number(limit ?? Infinity) >= Math.min(lines, MOST_LINES_OF_A_READ);
}

export function firstRead(root: string, { tool, input, output }: ToolCall, sent: Record<string, string>): Named | null {
  const asked = input.filePath ?? input.file_path;
  if (tool.toLowerCase() !== 'read' || typeof asked !== 'string' || !isProjectFolder(root)) return null;
  const file = path.relative(root, path.resolve(root, asked)).replaceAll(path.sep, '/');
  const language = languageOf(file);
  const key = `outline="${shown(file)}"`;
  const place = language && !sent[key] ? placeIn(root, file) : null;
  const text = place && !place.isFolder ? readable(root, place) : null;
  const lines = text?.split('\n').length ?? 0;
  if (!text || lines <= MANY_LINES || !isWhole(input, lines)) return null;
  const cut = new RegExp(`^ *0*${FIRST_LINES + 1}[:|\\t]`, 'm').exec(output);
  const outline = cut && outlined(definitionsIn(text, language!), LONGEST_OUTLINE);
  if (!outline) return null;
  const shorter = `${output.slice(0, cut.index)}
[Synaptome shows the first ${FIRST_LINES} of ${lines} lines. The definitions of the whole file, with their first and last line:]
${outline}
[Read the lines you need with offset and limit. Reading the file again without them gives all of it.]`;
  return shorter.length < output.length * WORTH_IT ? { text: shorter, sent: { [key]: 'shown' } } : null;
}
