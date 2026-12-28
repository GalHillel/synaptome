import fs from 'node:fs';
import path from 'node:path';
import { type Definition, definitionsIn } from './definitions';
import { languageOf } from './languages';
import type { Named } from './parts';
import { isProjectFolder, placeIn, projectFiles } from './project-files';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const MOST_FILES = 1000;
const LARGEST_FILE = 256 * 1024;
const MOST_BYTES = 8 * 1024 * 1024;
const FARTHEST = 60;
const NAMES = /`([\p{L}_$][\p{L}\p{N}_$]*)(?:\(\))?`|(?<![\p{L}\p{N}_$./-])([\p{L}_$][\p{L}\p{N}_$]*)(?![\p{L}\p{N}_$/-]|\.\p{L})/gu;
const LIKE_CODE = /\p{Ll}\p{Lu}|[\p{L}\p{N}]_[\p{L}\p{N}]/u;

type Texts = Map<string, string>;
export interface Edit { tool: string; input: Record<string, unknown> }

function scripts(root: string): Texts | null {
  if (!isProjectFolder(root)) return null;
  const { files, all } = projectFiles(root, MOST_FILES);
  if (!all) return null;
  const texts: Texts = new Map();
  let bytes = 0;
  for (const file of files) {
    if (!SCRIPT.test(file)) continue;
    const { size } = fs.lstatSync(path.join(root, file));
    if (size > LARGEST_FILE) continue;
    if ((bytes += size) > MOST_BYTES) return null;
    texts.set(file, fs.readFileSync(path.join(root, file), 'utf8'));
  }
  return texts;
}

const outer = (file: string, text: string): Definition[] => definitionsIn(text, languageOf(file)!).filter(({ depth }) => depth === 0);
const named = (all: Definition[], wanted: string) => all.some(({ name }) => name === wanted);
const definers = (texts: Texts, name: string) => [...texts].filter(([file, text]) => text.includes(name) && named(outer(file, text), name)).length;

function uses(texts: Texts, name: string): { times: number; files: number } {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_$])${name.replaceAll('$', '\\$')}(?![\\p{L}\\p{N}_$])`, 'gu');
  const counts = [...texts.values()].map((text) => (text.includes(name) ? [...text.matchAll(word)].length : 0)).filter(Boolean);
  return { times: counts.reduce((sum, count) => sum + count, 0), files: counts.length };
}

const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function told(home: string, from: string, to: string, start: string, sent: Record<string, string>): Named | null {
  const key = `rename="${from}:${to}"`;
  return key in sent ? null : { sent: { [key]: '1' }, text: `${start} this command changes every use and lists what it left: node "${path.join(home, 'launch.mjs')}" rename ${from} ${to} --write` };
}

export function begunRename(root: string, home: string, { input }: Edit, sent: Record<string, string>): Named | null {
  const [before, after] = [input.oldString ?? input.old_string, input.newString ?? input.new_string];
  const asked = input.filePath ?? input.file_path;
  if (typeof before !== 'string' || typeof after !== 'string' || typeof asked !== 'string' || !before || !after || !SCRIPT.test(asked)) return null;
  const file = path.relative(root, path.resolve(root, asked)).replaceAll(path.sep, '/');
  const place = placeIn(root, file);
  if (!place || place.isFolder || place.size > LARGEST_FILE) return null;
  const now = fs.readFileSync(path.join(root, file), 'utf8');
  const [is, was] = [outer(file, now), outer(file, now.replace(after, () => before))];
  const [lost] = was.filter(({ name }) => !named(is, name));
  const [gained] = is.filter(({ name }) => !named(was, name));
  if (!lost || !gained || was.length !== is.length || lost.start !== gained.start || lost.kind !== gained.kind) return null;
  const texts = scripts(root);
  if (!texts || definers(texts, lost.name)) return null;
  const { times, files } = uses(texts, lost.name);
  return times ? told(home, lost.name, gained.name, `${lost.name} still stands ${counted(times, 'time')} in ${counted(files, 'file')};`, sent) : null;
}

export function askedRename(root: string, home: string, request: string, sent: Record<string, string>): Named | null {
  const names = Array.from(request.matchAll(NAMES), (match) => ({ name: match[1] ?? match[2], isCode: !!match[1] || LIKE_CODE.test(match[2]), from: match.index, to: match.index + match[0].length }));
  const pairs = names.flatMap((next, i) => (next.isCode ? names.slice(0, i).filter(({ name, to }) => next.from - to <= FARTHEST && name !== next.name).map(({ name }) => [name, next.name]) : []));
  const texts = pairs.length ? scripts(root) : null;
  if (!texts) return null;
  const fit = pairs.filter(([from, to]) => !uses(texts, to).times && definers(texts, from) === 1);
  if (fit.length !== 1) return null;
  const [[from, to]] = fit;
  const { times, files } = uses(texts, from);
  return files > 1 ? told(home, from, to, `If ${from} is to become ${to} (${counted(times, 'time')} in ${counted(files, 'file')}):`, sent) : null;
}
