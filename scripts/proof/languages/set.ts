import crypto from 'node:crypto';

export interface Row { id: string; partition: string; intent: string; utt: string; annot_utt: string }
export interface Asked { kind: string; language: string; id: string; intent: string; text: string }

export const PER_SKILL = 4;
const SEED = 'languages-1';
const LONG_WORD = 4;
const LONG_REQUEST = 8;

export const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const number = (text: string) => Number.parseInt(sha256(`${SEED}:${text}`).slice(0, 12), 16);

export function pick(rows: Row[], partition: string): Row[] {
  const bySkill = Map.groupBy(rows.filter((r) => r.partition === partition), (r) => r.intent);
  return [...bySkill.values()].flatMap((of) => of.sort((a, b) => number(a.id) - number(b.id)).slice(0, PER_SKILL));
}

function slipIn(word: string, choice: number): string {
  const letters = [...word];
  const at = 1 + (choice % Math.max(1, letters.length - 2));
  const kind = Math.floor(choice / 64) % 3;
  if (kind === 0 && letters[at] !== letters[at + 1] && letters[at + 1]) [letters[at], letters[at + 1]] = [letters[at + 1], letters[at]];
  else if (kind === 1) letters.splice(at, 0, letters[at]);
  else letters.splice(at, 1);
  return letters.join('');
}

export function withSlips(text: string, id: string): string {
  const words = text.split(' ');
  const long = words.map((w, i) => ({ i, length: [...w].length })).filter((w) => w.length >= LONG_WORD).map((w) => w.i);
  const from = long.length ? long : [words.reduce((best, w, i) => (w.length > words[best].length ? i : best), 0)];
  const slips = words.length >= LONG_REQUEST ? 2 : 1;
  const chosen = from.sort((a, b) => number(`${id}:${a}`) - number(`${id}:${b}`)).slice(0, slips);
  for (const i of chosen) words[i] = slipIn(words[i], number(`${id}:${i}:slip`));
  return words.join(' ');
}

const PART = /\[(\w+) : ([^\]]+)\]/g;

export function mixed(own: Row, english: Row): string | null {
  const parts = (r: Row) => [...r.annot_utt.matchAll(PART)].map((m) => ({ name: m[1], value: m[2].trim() }));
  const once = (of: { name: string; value: string }[], name: string) => (of.filter((p) => p.name === name).length === 1 ? of.find((p) => p.name === name)!.value : null);
  const [mine, theirs] = [parts(own), parts(english)];
  let replaced = 0;
  const text = own.annot_utt.replace(PART, (_, name: string, value: string) => {
    const other = once(mine, name) && once(theirs, name);
    if (other) replaced++;
    return other || value.trim();
  });
  return replaced ? text : null;
}

export function askedFrom(rowsOf: (language: string) => Row[], languages: string[], partition: string): Asked[] {
  const english = rowsOf('en-US');
  const wanted = new Set(pick(english, partition).map((r) => r.id));
  const hebrew = rowsOf('he-IL');
  const inEnglish = new Map(english.map((r) => [r.id, r]));
  const mixable = hebrew.filter((r) => mixed(r, inEnglish.get(r.id)!));
  const asked = (kind: string, language: string, rows: Row[], textOf: (r: Row) => string): Asked[] => rows.map((r) => ({ kind, language, id: r.id, intent: r.intent, text: textOf(r) }));
  const chosen = (rows: Row[]) => rows.filter((r) => wanted.has(r.id));
  return [
    ...languages.flatMap((language) => asked('public', language, chosen(rowsOf(language)), (r) => r.utt)),
    ...asked('mixed', 'he-IL', pick(mixable, partition), (r) => mixed(r, inEnglish.get(r.id)!)!),
    ...asked('slips', 'he-IL', chosen(hebrew), (r) => withSlips(r.utt, r.id)),
    ...asked('slips', 'en-US', chosen(english), (r) => withSlips(r.utt, r.id)),
  ];
}

export function groupsOf(asked: { kind: string; language: string; id: string }[]): Record<string, { requests: number; ids: string }> {
  const groups = Map.groupBy(asked, (a) => `${a.kind} ${a.language}`);
  return Object.fromEntries([...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, of]) => [name, { requests: of.length, ids: sha256(of.map((a) => a.id).sort().join('\n')) }]));
}
