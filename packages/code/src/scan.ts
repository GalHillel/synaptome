import fs from 'node:fs';
import path from 'node:path';
import type { Defined } from './code-index';
import { definitionsIn } from './definitions';
import { isSide, languageOf } from './languages';
import type { Lookup } from './named';
import { projectFiles } from './project-files';

const MOST_FILES = 200;
const LARGEST_FILE = 256 * 1024;
const MOST_BYTES = 2 * 1024 * 1024;

export function scanned(root: string): Lookup | null {
  const { files, all } = projectFiles(root, MOST_FILES);
  if (!all) return null;
  const texts = new Map<string, string>();
  let bytes = 0;
  for (const file of files.filter((name) => languageOf(name))) {
    const { size } = fs.lstatSync(path.join(root, file));
    if (size > LARGEST_FILE) continue;
    if ((bytes += size) > MOST_BYTES) return null;
    texts.set(file, fs.readFileSync(path.join(root, file), 'utf8'));
  }
  return {
    define(name, limit = 20): Defined[] {
      const found = [...texts].filter(([, text]) => text.includes(name)).flatMap(([file, text]) => definitionsIn(text, languageOf(file)!).filter((d) => d.name === name).map((d) => ({ ...d, path: file })));
      return found.sort((a, b) => Number(isSide(a.path)) - Number(isSide(b.path)) || Number(a.kind === 'constant') - Number(b.kind === 'constant') || a.depth - b.depth).slice(0, limit);
    },
  };
}
