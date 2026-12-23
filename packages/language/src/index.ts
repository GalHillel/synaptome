import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, splitWords } from '@synaptome/core';
import { LEXICONS, PHRASE_WORDS } from './lexicon';
import { type Match, PACK_FILES, WordVectors } from './vectors';

export * from './vectors';

const CLOSE_ENOUGH = 0.4;
const SECOND_MEANING = 0.5;
const SECOND_WITHIN = 0.1;
const MOST_WORDS = 150;
const ENGLISH_SHARE = 0.5;

export interface Reading {
  text: string;
  translated: { from: string; to: string }[];
  unknown: string[];
}

export function packFolder(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const chosen = env('LANGUAGE_PACK');
  const places = chosen ? [chosen] : [path.join(here, 'language'), path.join(here, '..', 'language'), path.join(here, '..', 'pack')];
  return places.find((place) => PACK_FILES.every((file) => fs.existsSync(path.join(place, file)))) ?? null;
}

function open(folder: string): WordVectors | null {
  try {
    return new WordVectors(folder);
  } catch {
    return null;
  }
}

let loaded: { folder: string | null; vectors: WordVectors | null } | undefined;
function vectors(folder: string | null): WordVectors | null {
  if (loaded?.folder !== folder) {
    loaded?.vectors?.close();
    loaded = { folder, vectors: folder ? open(folder) : null };
  }
  return loaded!.vectors;
}

const PIECE = /[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{M}\p{N}+#.'’-]*|\p{Script=Katakana}[\p{Script=Katakana}ー]*|(?:(?![\p{Script=Latin}\p{Script=Katakana}])[\p{L}\p{M}]|(?<=\p{L}\p{M}*)["'׳״-](?=\p{L}))+|[?？؟]|[.!,:;。、，；：！।](?=\s|$|\p{L})/gu;
const GRAMMAR_ONLY = /^\p{Script=Hiragana}+$/u;
const FOREIGN_FUNCTION_WORDS = new Set(
  'el la los las del para por con una uno que y es en su como pero más le les des du pour avec une et sur dans est ce cette mon ma mes au aux qui der die das und für mit den dem ein eine einen auf im zum zur ist nicht von wir il lo gli di che per della nel sono um uma os em não com da ao het een voor met van op niet deze bir ve için ile bu się dla jest nie oraz w z na att och för med ett som är ja sen untuk dan yang dengan của và cho trong'.split(' '),
);
const ENGLISH_FUNCTION_WORDS = new Set('the a an to of and is are for with this that my your it its in at by from as be we you i our not when what how'.split(' '));

function pieces(line: string): string[] {
  return (line.match(PIECE) ?? []).flatMap((piece) => (/^[\p{Script=Latin}\p{Script=Katakana}\p{N}]/u.test(piece) || !/\p{L}/u.test(piece) ? [piece.replace(/(?<=.)[.'’-]+$/, '')] : splitWords(piece)));
}

function writtenInEnglish(words: string[], model: WordVectors | null, signsOnly = false): boolean {
  const own = words.filter((word) => /^[\p{Script=Latin}\p{M}]{2,}$/u.test(word)).map((word) => word.toLowerCase());
  const foreign = new Set(own.filter((word) => FOREIGN_FUNCTION_WORDS.has(word))).size;
  const english = new Set(own.filter((word) => ENGLISH_FUNCTION_WORDS.has(word))).size;
  const accented = own.some((word) => /[^\x00-\x7f]/.test(word));
  if (foreign <= english || foreign < (accented ? 1 : 2)) return true;
  if (signsOnly) return false;
  return !model || own.filter((word) => model.isEnglish(word)).length >= own.length * ENGLISH_SHARE;
}

function sameStem(a: string, b: string): boolean {
  let shared = 0;
  while (shared < a.length && a[shared] === b[shared]) shared++;
  return shared >= Math.max(3, Math.min(a.length, b.length) - 3);
}

function meaning(matches: Match[]): string | null {
  const first = matches[0];
  const second = matches.find((match) => !sameStem(first.word, match.word));
  if (!first || first.similarity < CLOSE_ENOUGH) return null;
  return second && second.similarity >= SECOND_MEANING && first.similarity - second.similarity <= SECOND_WITHIN && first.similarity < 0.95 ? `${first.word} ${second.word}` : first.word;
}

let last: { text: string; folder: string | null; reading: Reading } | undefined;

export function readRequest(text: string): Reading {
  const folder = packFolder();
  if (last?.text !== text || last.folder !== folder) last = { text, folder, reading: read(text, folder) };
  return last.reading;
}

function read(text: string, folder: string | null): Reading {
  const lines = text.split('\n').map(pieces);
  const all = lines.flat();
  const latinOnly = !all.some((piece) => /(?!\p{Script=Latin})\p{L}/u.test(piece));
  if (latinOnly && writtenInEnglish(all, null, true)) return { text, translated: [], unknown: [] };
  const model = vectors(folder);
  const english = writtenInEnglish(all, model);
  if (latinOnly && english) return { text, translated: [], unknown: [] };

  const translated: Reading['translated'] = [];
  const unknown: string[] = [];
  const seen = new Map<string, string>();
  const translate = (word: string): string => {
    const latin = /^[\p{Script=Latin}\p{N}]/u.test(word);
    if (!/\p{L}/u.test(word) || (latin && (english || !/^[\p{L}\p{M}'’-]{2,}$/u.test(word) || model!.isEnglish(word)))) return word;
    if (!seen.has(word)) {
      let to = LEXICONS.find((l) => l.script.test(word))?.word(word) ?? null;
      if (to === null && seen.size < MOST_WORDS) to = meaning(model?.nearest(word, 4) ?? []);
      if (to) translated.push({ from: word, to });
      if (to === null && !GRAMMAR_ONLY.test(word)) unknown.push(word);
      seen.set(word, to === null ? (GRAMMAR_ONLY.test(word) ? '' : word) : latin ? `${word} ${to}` : to);
    }
    return seen.get(word)!;
  };
  const out = lines.map((words) => {
    const line: string[] = [];
    for (let i = 0; i < words.length; ) {
      const lexicon = LEXICONS.find((l) => l.script.test(words[i]));
      const ahead = words.slice(i, i + PHRASE_WORDS);
      const end = ahead.findIndex((word) => !/[\p{L}\p{N}]/u.test(word));
      const phrase = lexicon?.phrase(end < 0 ? ahead : ahead.slice(0, end));
      if (phrase) translated.push({ from: words.slice(i, i + phrase.length).join(' '), to: phrase.english });
      line.push(phrase ? phrase.english : translate(words[i]));
      i += phrase?.length ?? 1;
    }
    return line.filter(Boolean).join(' ').replace(/ (?=[?？؟.!,:;。、，；：！।])/g, '').replace(/[？؟]/g, '?').replace(/[。।]/g, '.').replace(/[、，；：！]/g, ',');
  });
  return { text: out.join('\n'), translated, unknown };
}
