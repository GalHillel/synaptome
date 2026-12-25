import fs from 'node:fs';
import path from 'node:path';
import { type Part, part, readable, shown, wholeProject } from './parts';
import { placeIn, projectFiles } from './project-files';

const MOST_FILES = 200;
const MOST_BYTES = 2 * 1024 * 1024;
const MOST_LINES = 8;
const LONGEST_LINE = 180;

export function linesWith(root: string, folder: string, text: string): Part | null {
  const from = folder ? placeIn(root, folder) : wholeProject();
  if (!from?.isFolder) return null;
  const rows: string[] = [];
  let total = 0;
  let bytes = 0;
  for (const place of projectFiles(root, MOST_FILES, from).files) {
    const { size } = fs.lstatSync(path.join(root, place));
    if ((bytes += size) > MOST_BYTES) break;
    for (const [i, line] of (readable(root, { place, isFolder: false, size, rules: [] })?.split('\n') ?? []).entries()) {
      if (line.includes(text) && ++total <= MOST_LINES) rows.push(`${shown(place)}:${i + 1}: ${line.trim()}`.slice(0, LONGEST_LINE));
    }
  }
  return rows.length ? part(`lines-with="${shown(text)}"`, ` shown="${rows.length} of ${total}"`, rows.join('\n')) : null;
}
