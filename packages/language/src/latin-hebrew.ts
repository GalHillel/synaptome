import fs from 'node:fs';
import { hebrewWordsFile } from './places';

interface Sound {
  kind: string;
  letters: string;
}

const SOUNDS: [RegExp, string, string][] = [
  [/^(tch|tz|ts)/, 'c', 'צץ'], [/^sh/, 's', 'ש'], [/^(ch|kh|x)/, 'x', 'חכך'], [/^ph/, 'p', 'פף'], [/^(ck|[kqc])/, 'k', 'קכך'], [/^[jg]/, 'g', 'ג'],
  [/^[vw]/, 'v', 'בו'], [/^b/, 'b', 'ב'], [/^d/, 'd', 'ד'], [/^z/, 'z', 'ז'], [/^t/, 't', 'תט'], [/^l/, 'l', 'ל'], [/^m/, 'm', 'מם'], [/^n/, 'n', 'נן'],
  [/^s/, 's', 'סש'], [/^[pf]/, 'p', 'פף'], [/^r/, 'r', 'ר'], [/^h/, 'h', 'החא'], [/^y/, 'y', 'י'], [/^i/, 'i', 'י'], [/^[ou]/, 'o', 'ו'], [/^[ae]/, 'a', 'אעהי'],
];
const VOWELS = 'aoi';
const UNHEARD = 'אהויעב';
const SAME_BONE: Record<string, string> = { ח: 'k', כ: 'k', ך: 'k', ק: 'k', ס: 's', ש: 's', ט: 't', ת: 't', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };
const BONE_OF: Record<string, string> = { x: 'k', k: 'k', s: 's', t: 't', c: 'צ', p: 'פ', g: 'ג', d: 'ד', z: 'ז', l: 'ל', m: 'מ', n: 'נ', r: 'ר' };
const NEVER = 9;
const TOO_FAR = 2.2;
const JOINED_WITHIN = 1.6;
const RARER_COSTS = 0.42;
const SHORT_WORD_COSTS = 1.5;
const LETTER_GIVES = 0.15;
const MOST_LETTERS_GIVE = 2;
const UNKNOWN_WORD = 6;
const ENGLISH_WORD = 3;
const WORDS_JUDGED = 40;
const WORDS_READ = 400;
const DOUBT_WITH = { certainSign: 3.6, twoSigns: 3, oneSign: 2.6 };

const SPOKEN: Record<string, string> = {
  et: 'את', li: 'לי', lo: 'לא', ze: 'זה', zeh: 'זה', ma: 'מה', mah: 'מה', eize: 'איזה', eizeh: 'איזה', im: 'אם', efo: 'איפה', eifo: 'איפה', ech: 'איך', eich: 'איך', po: 'פה', ani: 'אני', kol: 'כל', kama: 'כמה', shel: 'של', yesh: 'יש',
  ein: 'אין', od: 'עוד', gam: 'גם', ata: 'אתה', hu: 'הוא', bevakasha: 'בבקשה', achshav: 'עכשיו', machar: 'מחר', hayom: 'היום', tov: 'טוב', oti: 'אותי', sheli: 'שלי', lama: 'למה', matai: 'מתי', aval: 'אבל', rak: 'רק', kmo: 'כמו', al: 'על', mi: 'מי',
};
const IN_OTHER_LANGUAGES = new Set('et li lo ma mah im po od al mi kol ani hu tov gam ata kama lama toda ein eich ze zeh rak bli haze'.split(' '));
const ONLY_HEBREW = new Set([
  ...Object.keys(SPOKEN).filter((word) => !IN_OTHER_LANGUAGES.has(word)),
  ...'zot hazeh hazot shelcha shelach shelanu otcha otach osim oseh ose slicha rotze rotza tzarich tzricha yachol yechola efshar mashehu biglal lifnei acharei harbe ktzat meod betoch leyad etmol kvar adayin boker erev taase tagid tagidi tazkir titen tavi tishlach tiftach tisgor tadlik tafil tachin tazmin tirshom timtza tevatel tasbir tatzig tashmia tagbir tosif'.split(' '),
]);
const PARTICLES = new Map(Object.entries({ le: 'ל', la: 'ל', be: 'ב', ba: 'ב', she: 'ש', ha: 'ה', ve: 'ו', va: 'ו', ke: 'כ', me: 'מ', mi: 'מ', bi: 'ב' }));

function soundsOf(word: string): Sound[] | null {
  const sounds: Sound[] = [];
  for (let rest = word.toLowerCase().replace(/['’`-]/g, ''); rest; ) {
    const heard = SOUNDS.find(([spelling]) => spelling.test(rest));
    if (!heard) return null;
    const [spelling, kind, letters] = heard;
    rest = rest.slice(spelling.exec(rest)![0].length);
    if (sounds.at(-1)?.kind !== kind || VOWELS.includes(kind)) sounds.push({ kind, letters });
  }
  return sounds;
}

const bonesOf = (word: string) => [...word].map((letter) => (UNHEARD.includes(letter) ? '' : (SAME_BONE[letter] ?? letter))).join('');

let read: { words: string[]; places: Map<string, number>; byBones: Map<string, number[]> } | undefined;
function wordList() {
  if (read) return read;
  const file = hebrewWordsFile();
  const words = file ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
  const byBones = new Map<string, number[]>();
  words.forEach((word, place) => {
    const bones = bonesOf(word);
    const same = byBones.get(bones);
    if (same) same.push(place);
    else byBones.set(bones, [place]);
  });
  return (read = { words, places: new Map(words.map((word, place) => [word, place])), byBones });
}

function unheardCost(letter: string, last: boolean): number {
  if (!UNHEARD.includes(letter) || letter === 'ב') return NEVER;
  if (letter === 'א' || letter === 'ע') return 0.5;
  if (letter === 'ה') return last ? 0.6 : 1.2;
  return 1.4;
}

function unwrittenCost(kind: string, atEdge: boolean): number {
  if (kind === 'a') return 0.1;
  if (kind === 'h') return 0.8;
  return VOWELS.includes(kind) ? (atEdge ? 1.5 : 0.7) : NEVER;
}

function writtenCost({ kind, letters }: Sound, letter: string, first: boolean, last: boolean): number {
  if (!letters.includes(letter)) return Infinity;
  if (kind === 'a') return letter === 'י' ? 0.9 : last && letter === 'ה' ? -0.4 : first && letter !== 'ה' ? -0.2 : 0.3;
  if (kind === 'h') return letter === 'ה' ? 0 : letter === 'ח' ? 0.7 : 1.5;
  if (kind === 's') return letter === 'ש' && letters.length > 1 ? 0.8 : 0;
  if (kind === 'k') return letter === 'ק' || first ? 0 : 0.3;
  return (kind === 'v' && letter === 'ו') || (kind === 't' && letter === 'ט') ? 0.3 : kind === 'x' && letter !== 'ח' ? 0.2 : 0;
}

function distance(sounds: Sound[], word: string): number {
  let row = [0];
  for (let j = 1; j <= word.length; j++) row[j] = row[j - 1] + unheardCost(word[j - 1], j === word.length);
  sounds.forEach((sound, i) => {
    const first = i === 0;
    const last = i === sounds.length - 1;
    const unwritten = unwrittenCost(sound.kind, first || last);
    const next = [row[0] + unwritten];
    for (let j = 1; j <= word.length; j++)
      next[j] = Math.min(row[j - 1] + writtenCost(sound, word[j - 1], first, last), row[j] + unwritten, next[j - 1] + unheardCost(word[j - 1], j === word.length));
    row = next;
  });
  return row[word.length];
}

interface Found {
  word: string;
  cost: number;
  total: number;
}

function closestWord(latin: string): Found | null {
  const sounds = soundsOf(latin);
  if (!sounds) return null;
  const { words, byBones } = wordList();
  const found = (byBones.get(sounds.map(({ kind }) => BONE_OF[kind] ?? '').join('')) ?? [])
    .map((place) => ({ word: words[place], place, cost: distance(sounds, words[place]) }))
    .filter(({ cost }) => cost < TOO_FAR)
    .map((c) => ({ ...c, total: c.cost + RARER_COSTS * Math.log(c.place + 3) }));
  return found.length ? found.reduce((best, c) => (c.total < best.total ? c : best)) : null;
}

function doubtAbout(latin: string, found: Found | null): number {
  if (!found) return UNKNOWN_WORD;
  return found.total + (latin.length < 3 ? SHORT_WORD_COSTS : 0) - Math.min(MOST_LETTERS_GIVE, latin.length * LETTER_GIVES);
}

interface Read {
  latin: string;
  after: string;
  found: Found | null;
  doubt: number;
}

type IsEnglish = (word: string) => boolean;

function wordsOf(pieces: string[][], isEnglish: IsEnglish): Read[] {
  const words: Read[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const [, latin, after] = pieces[i];
    const next = pieces[i + 1];
    const particle = after === ' ' && next ? PARTICLES.get(latin.toLowerCase()) : undefined;
    const beforeEnglish = particle && isEnglish(next[1]);
    const joined = particle && !beforeEnglish ? closestWord(latin + next[1]) : null;
    if (beforeEnglish) {
      words.push({ latin, after: '-', found: { word: particle, cost: 0, total: 0 }, doubt: 0 });
      continue;
    }
    if (joined && joined.cost < JOINED_WITHIN) {
      words.push({ latin: latin + next[1], after: next[2], found: joined, doubt: joined.total });
      i++;
      continue;
    }
    const spoken = SPOKEN[latin.toLowerCase()];
    if (!spoken && isEnglish(latin)) {
      words.push({ latin, after, found: null, doubt: ENGLISH_WORD });
      continue;
    }
    const found = spoken ? { word: spoken, cost: 0, total: RARER_COSTS * Math.log((wordList().places.get(spoken) ?? 0) + 3) } : closestWord(latin);
    words.push({ latin, after, found, doubt: doubtAbout(latin, found) });
  }
  return words;
}

export function inHebrewLetters(text: string, isEnglish: IsEnglish = () => false): string | null {
  if (/(?![A-Za-z])\p{L}/u.test(text)) return null;
  const written = new Set(text.toLowerCase().match(/[a-z][a-z'’]*/g));
  const certain = [...written].filter((word) => ONLY_HEBREW.has(word)).length;
  const signs = [...written].filter((word) => IN_OTHER_LANGUAGES.has(word)).length;
  if (!certain && !signs) return null;

  const pieces = [...text.matchAll(/([A-Za-z][A-Za-z'’]*)([^A-Za-z]*)/g)];
  const judged = wordsOf(pieces.slice(0, WORDS_JUDGED), isEnglish);
  const doubt = judged.reduce((sum, word) => sum + word.doubt, 0) / judged.length;
  const allowed = certain ? DOUBT_WITH.certainSign : signs > 1 ? DOUBT_WITH.twoSigns : DOUBT_WITH.oneSign;
  if (doubt >= allowed) return null;
  const isName = ({ latin }: Read, place: number) => place > 0 && /^[A-Z][a-z]/.test(latin);
  const read = wordsOf(pieces.slice(0, WORDS_READ), isEnglish).map((word, place) => (isName(word, place) || !word.found ? word.latin : word.found.word) + word.after);
  return text.slice(0, text.search(/[A-Za-z]/)) + read.join('') + pieces.slice(WORDS_READ).map(([piece]) => piece).join('');
}
