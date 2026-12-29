import type { Row, Table } from './rows';

export interface Unlike { why: string; rows: Row[] }

const NUMBER = /^\s*-?(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i;
const MOSTLY = 0.9;
const FEW_VALUES = 12;
const EACH_VALUE_OFTEN = 10;
const RARE = 0.01;
const RARE_AT_MOST = 2;
const FAR = 10;
const LONGEST_VALUE = 40;
const ENOUGH_TO_SEE_A_FORM = 200;

type Counts = [value: string, times: number][];

const short = (value: string) => (value.length > LONGEST_VALUE ? `${value.slice(0, LONGEST_VALUE)}...` : value);
const formOf = (value: string) => value.replace(/\p{L}+|\d+|[^\p{L}\d]+/gu, (part) => {
  if (/\d/.test(part)) return part.length > 4 ? '\\d{5,}' : `\\d{${part.length}}`;
  return /\p{L}/u.test(part) ? '\\p{L}+' : part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
});
const timesOf = (counts: Counts) => counts.reduce((sum, [, times]) => sum + times, 0);

function counted(values: string[]): Counts {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function apart(counts: Counts, form: RegExp): [Counts, Counts] {
  const [alike, others]: [Counts, Counts] = [[], []];
  for (const one of counts) (form.test(one[0]) ? alike : others).push(one);
  return [alike, others];
}

function ends<T>(values: T[]): [T, T] {
  let [first, last] = [values[0], values[0]];
  for (const value of values) {
    if (value < first) first = value;
    if (value > last) last = value;
  }
  return [first, last];
}

function farFrom(numbers: Counts): (value: string) => boolean {
  const sorted = Float64Array.from(numbers.flatMap(([value, times]) => Array<number>(times).fill(Number(value)))).sort();
  const at = (share: number) => sorted[Math.floor((sorted.length - 1) * share)];
  const [low, high] = [at(0.25), at(0.75)];
  const room = FAR * (high - low);
  return (value) => room > 0 && (Number(value) > high + room || Number(value) < low - room);
}

function column(name: string, values: string[], rows: Row[]): { about: string; unlike: Unlike[] } {
  const all = counted(values);
  const counts = all.filter(([value]) => value.trim());
  const [full, empty] = [timesOf(counts), values.length - timesOf(counts)];
  const without = empty ? `, ${empty} empty` : '';
  if (!full) return { about: `${name}: always empty`, unlike: [] };
  const unlike: Unlike[] = [];
  const add = (why: string, some: Counts) => {
    const wanted = new Set(some.map(([value]) => value));
    if (wanted.size) unlike.push({ why: `${name} ${why}`, rows: rows.filter((_, i) => wanted.has(values[i])) });
  };
  if (empty <= values.length * (1 - MOSTLY)) add('is empty', all.filter(([value]) => !value.trim()));

  const [numbers, others] = apart(counts, NUMBER);
  const isNumbers = timesOf(numbers) >= full * MOSTLY;
  const [form] = isNumbers ? [''] : counted(counts.slice(0, ENOUGH_TO_SEE_A_FORM).map(([value]) => formOf(value)))[0];
  const [alike, unlikeForm] = form.includes('\\d') ? apart(counts, new RegExp(`^${form}$`, 'u')) : [[], []];
  const isOneForm = !!alike.length && timesOf(alike) >= full * MOSTLY;
  if (isNumbers) {
    add('is not a number', others);
    const isFar = farFrom(numbers);
    add('is far from the others', numbers.filter(([value]) => isFar(value)));
  } else if (isOneForm) add('is written differently', unlikeForm);

  if (counts.length > 1 && full >= counts.length * EACH_VALUE_OFTEN) {
    add('has a value that is rare', counts.filter(([, times]) => times <= Math.max(RARE_AT_MOST, full * RARE) && times * EACH_VALUE_OFTEN < counts[0][1]));
  }
  if (counts.length <= FEW_VALUES) return { about: `${name}: ${counts.map(([value, times]) => `${short(value)} (${times})`).join(', ')}${without}`, unlike };
  const like = isNumbers ? `numbers, ${ends(numbers.map(([value]) => Number(value))).join(' to ')}`
    : isOneForm ? ends(alike.map(([value]) => value)).map(short).join(' to ')
    : `such as ${counts.slice(0, 3).map(([value]) => short(value)).join(', ')}`;
  return { about: `${name}: ${like}, ${counts.length} different${without}`, unlike };
}

function repeated(rows: Row[]): Row[] {
  const seen = new Set<string>();
  return rows.filter(({ text }) => seen.has(text) || !seen.add(text));
}

export function lookAt({ names, rows, broken, unit }: Table): { about: string[]; unlike: Unlike[] } {
  const columns = names.map((name, i) => column(name, rows.map(({ cells }) => cells[i]), rows));
  return {
    about: columns.map(({ about }) => about),
    unlike: [
      { why: unit === 'item' ? 'not in the form of the others' : 'not the columns of the others', rows: broken },
      ...columns.flatMap(({ unlike }) => unlike),
      { why: 'the same as an earlier one', rows: repeated(rows) },
    ].filter(({ rows: some }) => some.length),
  };
}
