import fs from 'node:fs';
import path from 'node:path';

const MAGIC = /[*?[\]{}!]/;
const EVERYTHING = '**/*';
const COUNTED = /^\{\s*\d+\s*(?:,\s*(?:\d+\s*)?)?\}/;
const BRACED_ESCAPE = /^\\[pPxuU]\{[^}]*\}/;
const UNSURE = /\(\?[a-zA-Z]*x|-\[/;

const isInside = (folder, place) => {
  const from = path.relative(folder, place);
  return !from.startsWith('..') && !path.isAbsolute(from);
};

const isFile = (place) => !!fs.statSync(place, { throwIfNoEntry: false })?.isFile();
const isFolder = (place) => !!fs.statSync(place, { throwIfNoEntry: false })?.isDirectory();

function filesAsked({ pattern, path: from }, directory) {
  if (typeof pattern !== 'string' || MAGIC.test(pattern) || (from !== undefined && typeof from !== 'string')) return {};
  const text = pattern.trim();
  const isWholeDisk = !!from && path.parse(from).root === from;
  const base = path.resolve(directory, from ?? '');
  if (!text || (isWholeDisk ? !text.includes('/') : !isInside(directory, base))) return {};
  if (!path.isAbsolute(text) && isFile(path.resolve(base, text))) return {};
  for (const place of [path.resolve(base, text), path.resolve(directory, text)]) {
    if (!isInside(directory, place)) continue;
    if (isFolder(place)) return { pattern: EVERYTHING, path: place };
    const [name, folder] = [path.basename(place), path.dirname(place)];
    if (isFile(place)) return { pattern: name, path: folder };
    if (text.includes('/') && isFolder(folder) && fs.readdirSync(folder).some((one) => one.startsWith(`${name}.`))) return { pattern: `${name}.*`, path: folder };
  }
  return {};
}

function endOfClass(pattern, start) {
  let at = start + (pattern[start + 1] === '^' ? 2 : 1);
  if (pattern[at] === ']') at++;
  for (; at < pattern.length; at++) {
    if (pattern[at] === '\\') at++;
    else if (pattern[at] === '[') at = endOfClass(pattern, at);
    else if (pattern[at] === ']') return at;
  }
  return Infinity;
}

export function isBroken(pattern) {
  if (UNSURE.test(pattern)) return false;
  let open = 0;
  let canRepeat = false;
  for (let at = 0; at < pattern.length; at++) {
    const one = pattern[at];
    const rest = pattern.slice(at);
    if (one === '\\') {
      if (rest.length === 1) return false;
      at += (BRACED_ESCAPE.exec(rest)?.[0].length ?? 2) - 1;
    } else if (one === '[') {
      at = endOfClass(pattern, at);
      if (at === Infinity) return true;
    } else if (one === '(') {
      open++;
      if (pattern[at + 1] === '?') at++;
      canRepeat = false;
      continue;
    } else if (one === ')') {
      open--;
    } else if (one === '|') {
      canRepeat = false;
      continue;
    } else if ('*+?'.includes(one)) {
      if (!canRepeat) return true;
    } else if (one === '{') {
      const counted = COUNTED.exec(rest)?.[0];
      if (!counted || !canRepeat) return true;
      at += counted.length - 1;
    }
    canRepeat = true;
  }
  return open !== 0;
}

function textAsked({ pattern }) {
  if (typeof pattern !== 'string' || !isBroken(pattern)) return {};
  const text = pattern.replace(/\\([^\w\s])/g, '$1');
  return text.includes('\\') ? {} : { pattern: text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') };
}

export function mendSearch(tool, args, directory) {
  if (process.env.SYNAPTOME_SEARCH !== 'mended' || !args) return;
  try {
    if (tool === 'glob') Object.assign(args, filesAsked(args, directory));
    if (tool === 'grep') Object.assign(args, textAsked(args));
  } catch {
  }
}
