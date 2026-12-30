import fs from 'node:fs';
import path from 'node:path';
import type { Defined } from './code-index';
import { definitionsIn } from './definitions';
import { languageOf } from './languages';
import { type Near, nearest } from './near';
import { projectFiles } from './project-files';

export interface Lookup { define(name: string, limit?: number): Defined[]; near(name: string, limit: number, folder?: string): Near }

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
  const defined = new Map<string, Defined[]>();
  const definedIn = (file: string, text: string) => {
    const known = defined.get(file) ?? definitionsIn(text, languageOf(file)!).map((d) => ({ ...d, path: file }));
    defined.set(file, known);
    return known;
  };
  return {
    define(name, limit = 20) {
      const found = [...texts].filter(([, text]) => text.includes(name)).flatMap(([file, text]) => definedIn(file, text).filter((d) => d.name === name));
      return nearest(found, name, limit).found;
    },
    near(name, limit, folder) {
      const wanted = name.toLowerCase();
      const found = [...texts].filter(([, text]) => text.toLowerCase().includes(wanted)).flatMap(([file, text]) => definedIn(file, text).filter((d) => d.name.toLowerCase().includes(wanted)));
      return nearest(found, name, limit, folder);
    },
  };
}
