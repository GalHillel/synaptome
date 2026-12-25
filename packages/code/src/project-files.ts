import fs from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import { isIndexed } from './languages';

const NEVER = new Set(['node_modules', 'bower_components', 'vendor', '__pycache__', 'venv', 'site-packages']);
const OFTEN_BUILT = new Set(['dist', 'build', 'out', 'target', 'coverage']);
const IGNORE_FILES = ['.gitignore', '.ignore'];
const LONGEST_IGNORE_FILE = 1 << 20;

interface Rules { folder: string; rules: Ignore }

function rulesIn(root: string, folder: string): Rules[] {
  return IGNORE_FILES.flatMap((name) => {
    const file = path.join(root, folder, name);
    try {
      const stat = fs.lstatSync(file);
      return stat.isFile() && stat.size <= LONGEST_IGNORE_FILE ? [{ folder, rules: ignore().add(fs.readFileSync(file, 'utf8')) }] : [];
    } catch {
      return [];
    }
  });
}

function isIgnored(place: string, isFolder: boolean, rules: Rules[]): boolean {
  let ignored = false;
  for (const { folder, rules: own } of rules) {
    const said = own.test((folder ? place.slice(folder.length + 1) : place) + (isFolder ? '/' : ''));
    if (said.ignored) ignored = true;
    else if (said.unignored) ignored = false;
  }
  return ignored;
}

export function projectFiles(root: string, most: number): { files: string[]; all: boolean } {
  const files: string[] = [];
  const waiting: { folder: string; rules: Rules[] }[] = [{ folder: '', rules: [] }];
  for (const { folder, rules: above } of waiting) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, folder), { withFileTypes: true });
    } catch {
      continue;
    }
    const rules = entries.some(({ name }) => IGNORE_FILES.includes(name)) ? [...above, ...rulesIn(root, folder)] : above;
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const place = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!NEVER.has(entry.name) && !(rules.length === 0 && OFTEN_BUILT.has(entry.name)) && !entry.name.startsWith('.') && !isIgnored(place, true, rules)) waiting.push({ folder: place, rules });
      } else if (entry.isFile() && isIndexed(place) && !isIgnored(place, false, rules)) {
        if (files.length === most) return { files, all: false };
        files.push(place);
      }
    }
  }
  return { files, all: true };
}
