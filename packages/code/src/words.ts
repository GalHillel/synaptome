const WORD = /[\p{L}\p{M}\p{N}_$]+/gu;
const PARTS = /[_$]+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;
const NO_SPACES = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}\p{sc=Laoo}\p{sc=Khmr}\p{sc=Mymr}]/u;

const SMALL = new Set('a an the of to in is it for and or be that this with as on by if from are not at into when which will was can may has have its any all than then their there them they but no do doe does so such been were what who how why where per via i we you my our your should would could did'.split(' '));

const singular = (word: string) => (word.length < 4 || /(?:ss|us|is)$/.test(word) ? word : word.replace(/ies$/, 'y').replace(/(?<=ss|x|ch|sh)es$|s$/, ''));

const MOST_REMEMBERED = 50_000;
const remembered = new Map<string, string[]>();

function partsOf(word: string): string[] {
  if (NO_SPACES.test(word)) return word.length < 3 ? [word] : Array.from({ length: [...word].length - 1 }, (_, i) => [...word].slice(i, i + 2).join(''));
  const parts = word.split(PARTS).filter(Boolean).map((part) => singular(part.toLowerCase()));
  return parts.length > 1 ? [word.toLowerCase(), ...parts] : parts;
}

export function wordsOf(text: string): string[] {
  return (text.match(WORD) ?? []).flatMap((word) => {
    const known = remembered.get(word);
    if (known) return known;
    if (remembered.size >= MOST_REMEMBERED) remembered.clear();
    const parts = partsOf(word);
    if (word.length < 100) remembered.set(word, parts);
    return parts;
  });
}

export const isName = (query: string) => /^[\p{L}_$][\p{L}\p{N}_$]*(?:(?:\.|::|#|->|\\)[\p{L}_$][\p{L}\p{N}_$]*)*(?:\(\))?$/u.test(query) && /\p{Lu}|[_$.:#()\\]|->/u.test(query);
export const lastName = (query: string) => query.replace(/\(\)$/, '').split(/\.|::|#|->|\\/).at(-1)!;
export const namesIn = (text: string) => [...new Set(text.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? [])].filter((word) => /\p{Ll}\p{Lu}|\p{Lu}\p{Ll}+\p{Lu}|[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(word));

export function askedWords(query: string): string[] {
  const words = [...new Set(wordsOf(query))];
  const telling = words.filter((word) => !SMALL.has(word));
  return telling.length ? telling : words;
}
