import fs from 'node:fs';
import path from 'node:path';
import { type Part, part, readable, shown, wholeProject } from './parts';
import { placeIn, projectFiles } from './project-files';

const MOST_FILES = 200;
const MOST_BYTES = 2 * 1024 * 1024;
const MOST_LINES = 8;
const LONGEST_LINE = 180;

const holds = (file: string, text: string) => new Promise<boolean>((resolve) => fs.readFile(file, (_, bytes) => resolve(!!bytes?.includes(text))));

export async function linesWith(root: string, folder: string, text: string): Promise<Part | null> {
  const from = folder ? placeIn(root, folder) : wholeProject();
  if (!from?.isFolder) return null;
  const near: { place: string; size: number }[] = [];
  let bytes = 0;
  const { files, all } = projectFiles(root, MOST_FILES, from);
  if (!all) return null;
  for (const place of files) {
    const { size } = fs.lstatSync(path.join(root, place));
    if ((bytes += size) > MOST_BYTES) return null;
    near.push({ place, size });
  }
  const holding = await Promise.all(near.map(({ place }) => holds(path.join(root, place), text)));
  const rows: string[] = [];
  let total = 0;
  for (const { place, size } of near.filter((_, i) => holding[i])) {
    for (const [i, line] of (readable(root, { place, isFolder: false, size, rules: [] })?.split('\n') ?? []).entries()) {
      if (line.includes(text) && ++total <= MOST_LINES) rows.push(`${shown(place)}:${i + 1}: ${line.trim()}`.slice(0, LONGEST_LINE));
    }
  }
  return rows.length ? part(`lines-with="${shown(text)}"`, ` shown="${rows.length} of ${total}"`, rows.join('\n')) : null;
}
