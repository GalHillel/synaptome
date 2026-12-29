import { splitWords } from '@synaptome/core';
import { LEXICONS, PHRASE_WORDS } from './lexicon';
import { inHebrewLetters } from './latin-hebrew';
import { ENGLISH_WORDS, wordsIn } from './places';

export * from './places';
export { WORD_PLACES, smallness, wordPlaces } from './small-step';

export interface Reading {
  text: string;
  translated: { from: string; to: string }[];
  unknown: string[];
}

let english: Set<string> | undefined;
const isEnglish = (word: string) => (english ??= new Set(wordsIn(ENGLISH_WORDS))).has(word.toLowerCase());

export function writtenInHebrew(text: string): string | null {
  return inHebrewLetters(text, (word) => word.length > 2 && isEnglish(word));
}

const PIECE = /[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{M}\p{N}+#.'’-]*|\p{Script=Katakana}[\p{Script=Katakana}ー]*|(?:(?![\p{Script=Latin}\p{Script=Katakana}])[\p{L}\p{M}]|(?<=\p{L}\p{M}*)["'׳״-](?=\p{L}))+|[?？؟]|[.!,:;。、，；：！।](?=\s|$|\p{L})/gu;
const GRAMMAR_ONLY = /^\p{Script=Hiragana}+$/u;
const NOT_LATIN = /(?!\p{Script=Latin})\p{L}/u;

function pieces(line: string): string[] {
  return (line.match(PIECE) ?? []).flatMap((piece) => (/^[\p{Script=Latin}\p{Script=Katakana}\p{N}]/u.test(piece) || !/\p{L}/u.test(piece) ? [piece.replace(/(?<=.)[.'’-]+$/, '')] : splitWords(piece)));
}

let last: { text: string; reading: Reading } | undefined;

export function readRequest(text: string): Reading {
  if (last?.text !== text) last = { text, reading: read(text) };
  return last.reading;
}

function read(text: string): Reading {
  if (!NOT_LATIN.test(text)) return { text, translated: [], unknown: [] };
  const translated: Reading['translated'] = [];
  const unknown: string[] = [];
  const seen = new Map<string, string>();
  const translate = (word: string): string => {
    if (!NOT_LATIN.test(word)) return word;
    if (!seen.has(word)) {
      const to = LEXICONS.find((l) => l.script.test(word))?.word(word) ?? null;
      if (to) translated.push({ from: word, to });
      if (to === null && !GRAMMAR_ONLY.test(word)) unknown.push(word);
      seen.set(word, to ?? (GRAMMAR_ONLY.test(word) ? '' : word));
    }
    return seen.get(word)!;
  };
  const out = text.split('\n').map((given) => {
    const words = pieces(given);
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
