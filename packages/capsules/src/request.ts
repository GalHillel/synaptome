import path from 'node:path';
import type { Files, Values } from './sandbox';

export interface Slot { name: string; shape: string }
export type Piece = string | Slot;

const TOKEN = /"[^"\n]*"|“[^”\n]*”|`[^`\n]*`|[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*(?:[./:@#'’׳״"-]+[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*)*%?|[^\s]/gu;
const HAS_DIGIT = /\p{N}/u;
const QUOTED = /^["“`]/;
const PATH = /[\p{L}\p{N}_-]\/[\p{L}\p{N}_-]|\.[a-z]{1,5}$/u;
const IS_NAME = /^\p{Lu}/u;
const LEAST_COMMON = 6;
const LEAST_SHARE = 0.6;
const LEAST_WITH_LINK = 3;
const SHORTEST_LINK = 4;
const MOST_WORDS = 4;
const MOST_GUESSES = 24;
const LEAST_NEW = 2;

const plain = (text: string) => text.replace(/\s+/g, ' ').trim();

const bare = (word: string) => word.replace(/^["“`]|["”`]$/g, '');
export const wordsOf = (text: string): string[] => (text.match(TOKEN) ?? []).map(bare).filter(Boolean);
const isTyped = (word: string) => HAS_DIGIT.test(word) || PATH.test(word);

export function typedIn(text: string): string[] {
  return [...new Set((text.match(TOKEN) ?? []).filter((word) => QUOTED.test(word) || isTyped(word)).map(bare))];
}

export const shapeOf = (value: string) => value.replace(/\p{N}+/gu, (digits) => (digits.length > 4 ? '0+' : '0'.repeat(digits.length))).replace(/\p{Lu}[\p{L}\p{M}]*/gu, 'A').replace(/\p{L}[\p{L}\p{M}]*/gu, (word) => (word === 'A' ? 'A' : 'a'));

const saying = (text: string) => wordsOf(text).filter((word) => /\p{L}/u.test(word) && !isTyped(word)).map((word) => word.toLowerCase());

export function newIn(request: string, earlier: string[]): string[] {
  const known = new Set(earlier.flatMap(saying));
  return request.split(/(?<=[.!?;:,])\s+|(?<=[،。！？，；])|\n+/u).map(plain).filter((part) => {
    const words = saying(part);
    return words.length >= LEAST_NEW && words.filter((word) => !known.has(word)).length * 2 > words.length;
  });
}

export function likeness(a: string, b: string): { common: number; share: number } {
  const [one, two] = [a, b].map((text) => new Set(saying(text)));
  const common = [...one].filter((word) => two.has(word)).length;
  return { common, share: common / Math.max(1, Math.min(one.size, two.size)) };
}

export function linksOf(request: string, files: string[]): string[] {
  const typed = typedIn(request).flatMap((word) => [word, withoutKind(path.posix.basename(word))]).filter((word) => word.length >= SHORTEST_LINK && HAS_DIGIT.test(word));
  return [...new Set(typed.flatMap((word) => files.filter((file) => file.includes(word)).map((file) => shapeOf(file.replaceAll(word, '*')))))];
}

export interface Asked { request: string; files: string[] }

export function isLike(a: Asked, b: Asked): boolean {
  const { common, share } = likeness(a.request, b.request);
  if (common >= LEAST_COMMON && share >= LEAST_SHARE) return true;
  const links = new Set(linksOf(a.request, a.files));
  return common >= LEAST_WITH_LINK && linksOf(b.request, b.files).some((link) => links.has(link));
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const edge = (value: string, before: boolean) => (/[\p{L}\p{N}]/u.test(before ? value[0] : value.at(-1)!) ? (before ? '(?<![\\p{L}\\p{N}])' : '(?![\\p{L}\\p{N}])') : '');

const asWord = (value: string) => new RegExp(edge(value, true) + escaped(value) + edge(value, false), 'u');
export const hasWord = (text: string, value: string) => !!value && asWord(value).test(text);

export function templateOf(request: string, values: Values): Piece[] | null {
  let pieces: Piece[] = [plain(request)];
  for (const [name, value] of Object.entries(values).sort((a, b) => String(b[1]).length - String(a[1]).length)) {
    const text = plain(String(value));
    if (!text) return null;
    pieces = pieces.flatMap((piece): Piece[] => {
      if (typeof piece !== 'string') return [piece];
      const parts = piece.split(asWord(text));
      return parts.flatMap((part, i): Piece[] => (i ? [{ name, shape: shapeOf(text) }, part] : [part]));
    });
    if (!pieces.some((piece) => typeof piece !== 'string' && piece.name === name)) return null;
  }
  return pieces;
}

const anyFirst = (text: string) => text.replace(/^\p{L}/u, (letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`);

export function matchTemplate(request: string, template: Piece[]): Record<string, string> | null {
  const names: string[] = [];
  const pattern = anyFirst(template.map((piece) => (typeof piece === 'string' ? escaped(piece) : (names.push(piece.name), '(.+?)'))).join(''));
  const found = new RegExp(`^${pattern}$`, 'u').exec(plain(request));
  if (!found) return null;
  const values: Record<string, string> = {};
  const slots = template.filter((piece): piece is Slot => typeof piece !== 'string');
  for (const [i, { name, shape }] of slots.entries()) {
    const value = found[i + 1];
    if (shapeOf(value) !== shape || !(isTyped(value) || IS_NAME.test(value)) || (name in values && values[name] !== value)) return null;
    values[name] = value;
  }
  return values;
}

export function asGiven(values: Record<string, string>, like: Values): Values | null {
  const out: Values = {};
  for (const [name, before] of Object.entries(like)) {
    if (!(name in values)) return null;
    const value = typeof before === 'number' ? Number(values[name]) : values[name];
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    out[name] = value;
  }
  return out;
}

const withoutKind = (name: string) => name.replace(/\.[a-z]+$/i, '');

function ofShape(words: string[], value: string): string[] {
  const all = words.flatMap((word) => [word, ...(PATH.test(word) ? word.split('/').map(withoutKind) : [])]);
  return [...new Set(all.filter((word) => shapeOf(word) === shapeOf(value)))];
}

export function knownValues(request: string, like: Values): Record<string, string> {
  const words = wordsOf(request);
  return Object.fromEntries(Object.entries(like).flatMap(([name, value]) => {
    const found = isTyped(String(value)) ? ofShape(words, String(value)) : [];
    return found.length === 1 ? [[name, found[0]]] : [];
  }));
}

function phrasesIn(request: string, written: string): string[] {
  const words = [...request.matchAll(/[\p{L}\p{M}\p{N}_'’-]+/gu)];
  const found: string[] = [];
  for (let i = 0; i < words.length; i++) for (let k = Math.min(MOST_WORDS, words.length - i); k > 0; k--) {
    const phrase = request.slice(words[i].index, words[i + k - 1].index + words[i + k - 1][0].length);
    if (written.includes(phrase) && !found.some((other) => other.includes(phrase))) found.push(phrase);
  }
  return found;
}

export function guesses(request: string, like: Values, after: Files, before: Files): Values[] {
  const words = wordsOf(request);
  const old = Object.values(before).join('\n');
  const written = Object.values(after).join('\n');
  const phrases = phrasesIn(request, written).sort((a, b) => Number(old.includes(a)) - Number(old.includes(b)) || b.length - a.length);
  let found: Record<string, string>[] = [{}];
  for (const [name, value] of Object.entries(like)) {
    const given = isTyped(String(value)) ? ofShape(words, String(value)) : phrases;
    found = found.flatMap((one) => given.filter((g) => !Object.values(one).includes(g)).map((g) => ({ ...one, [name]: g })));
    if (found.length > MOST_GUESSES) return [];
  }
  return found.map((one) => asGiven(one, like)).filter((one) => one !== null);
}

export function placeOf(file: string, values: Values): string {
  const longestFirst = Object.entries(values).sort((a, b) => String(b[1]).length - String(a[1]).length);
  return shapeOf(longestFirst.reduce((text, [name, value]) => (String(value).length > 1 ? text.replaceAll(String(value), `{${name}}`) : text), file));
}

export function unexplained(request: string, values: Values, seen: { request: string; values: Values }[], places: string[]): string[] {
  const isFrom = (word: string, value: string) => word === value || (value.length > 1 && word.includes(value));
  const fixedIn = (one: { request: string; values: Values }) => typedIn(one.request).filter((word) => !Object.values(one.values).some((value) => isFrom(word, String(value))));
  const known = new Set([...Object.values(values).map(String), ...seen.flatMap(fixedIn)]);
  const isPlace = (word: string) => Object.values(values).some((value) => String(value).length >= SHORTEST_LINK && word.includes(String(value))) && places.includes(placeOf(word, values));
  return typedIn(request).filter((word) => !known.has(word) && !isPlace(word));
}
