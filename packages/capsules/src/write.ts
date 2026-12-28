import fs from 'node:fs';
import path from 'node:path';
import type { Files } from './sandbox';
import { type Sample, save } from './samples';
import { comparable, difference } from './shape';

type Before = Record<string, string | null>;
interface Undo { root: string; before: Before; written: Files }

const undoFile = (folder: string, id: string) => path.join(folder, 'undo', `${path.basename(id)}.json`);
const textIn = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

function lastUndo(folder: string, id: string): Undo | null {
  const kept = textIn(undoFile(folder, id));
  return kept && JSON.parse(kept);
}

function placeFor(root: string, name: string): string {
  const file = path.resolve(root, name);
  const parts = path.relative(root, file).split(path.sep);
  if (path.win32.isAbsolute(name) || name.includes('\\') || path.isAbsolute(parts[0]) || parts.some((part) => !part || part.startsWith('.'))) throw new Error(`${name} is not a place in the project`);
  for (const [i] of parts.entries()) {
    const stat = fs.lstatSync(path.join(root, ...parts.slice(0, i + 1)), { throwIfNoEntry: false });
    if (stat && !(i === parts.length - 1 ? stat.isFile() : stat.isDirectory())) throw new Error(`${name} cannot be written: there is something else in its place`);
  }
  return file;
}

function put(root: string, files: Before): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    if (text === null) {
      fs.rmSync(file, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const part = `${file}.${process.pid}.part`;
    fs.writeFileSync(part, text);
    fs.renameSync(part, file);
  }
}

export function writeAll(project: string, folder: string, { id, before: { files } }: Sample, write: Files): void {
  const root = path.resolve(project);
  const last = lastUndo(folder, id);
  const expected = { ...files, ...last?.written };
  const now: Before = Object.fromEntries(Object.keys({ ...last?.before, ...write }).map((name) => [name, textIn(placeFor(root, name))]));
  for (const [name, text] of Object.entries(now)) {
    const isExpected = text === null || (name in expected && comparable(name, text.replace(/^\ufeff/, '')) === comparable(name, expected[name]));
    if (!isExpected) throw new Error(`${name} was changed in the meantime`);
  }
  const before = { ...now, ...last?.before };
  const notNow = Object.fromEntries(Object.entries(before).filter(([name]) => !(name in write)));
  const backAgain = Object.fromEntries(Object.entries(notNow).filter((one): one is [string, string] => one[1] !== null));
  save(undoFile(folder, id), { root, before, written: { ...backAgain, ...write } } satisfies Undo);
  try {
    put(root, { ...notNow, ...Object.fromEntries(Object.entries(write).map(([name, text]) => [name, now[name]?.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text])) });
  } catch (error) {
    put(root, now);
    throw error;
  }
}

export function undo(folder: string, id: string): string[] {
  const last = lastUndo(folder, id);
  if (!last) throw new Error(`there is nothing to undo with the number ${id}`);
  const { root, before, written } = last;
  const now = Object.fromEntries(Object.keys(before).flatMap((name) => {
    const text = textIn(path.join(root, name));
    return text === null ? [] : [[name, text]];
  }));
  const changed = difference(written, now);
  if (changed) throw new Error(`${changed.file} was changed after the job, so nothing was undone`);
  put(root, before);
  fs.rmSync(undoFile(folder, id));
  return Object.keys(before);
}
