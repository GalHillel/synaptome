import type { Sample } from './samples';
import type { Files, Values } from './sandbox';
import { hasWord, placeOf, shapeOf } from './request';
import { cellsOf, comparable, newShape } from './shape';

const LITERAL = /(['"`])((?:\\.|(?!\1)[^\\\n]){1,60})\1/g;
const BROKEN = /undefined|NaN|\bInfinity|Invalid Date|\[object Object\]/;
const FEWEST_EQUAL = 3;

export interface Known { sample: Sample; values: Values; read: string[]; write: Files }

function newWord(literals: Set<string>, file: string, text: string, seen: string[]): string | null {
  const before = Map.groupBy(seen.flatMap((one) => cellsOf(file, one)), ([column]) => column);
  for (const [column, cell] of cellsOf(file, text)) {
    const cells = (before.get(column) ?? []).map(([, one]) => one).filter(Boolean);
    const known = new Set(cells);
    const isChecked = [...known].some((one) => literals.has(one)) || (known.size === 1 && cells.length >= FEWEST_EQUAL);
    if (cell && isChecked && !known.has(cell) && !/\d/.test(cell)) return cell;
  }
  return null;
}

const isRead = (value: unknown, read: string[], files: Files) => typeof value !== 'string' || read.some((file) => hasWord(file, value) || hasWord(files[file], value));

function changedInput({ sample: { before: { files } }, values, read }: Known, known: Known[], code: string): string | null {
  const inputs = Map.groupBy(known.flatMap((k) => k.read.map((file) => ({ place: placeOf(file, k.values), text: k.sample.before.files[file] }))), ({ place }) => place);
  const places = new Set(read.map((file) => placeOf(file, values)));
  const ownValues = known.flatMap((k) => Object.values(k.values).map(String));
  const literals = new Set([...code.matchAll(LITERAL)].map((m) => m[2]).filter((word) => !ownValues.includes(word)));
  const missing = [...inputs.keys()].find((place) => !places.has(place) && known.every((k) => k.read.some((file) => placeOf(file, k.values) === place)));
  if (missing) return `a file like ${missing} is not there`;
  for (const file of read) {
    const seen = inputs.get(placeOf(file, values))?.map(({ text }) => text);
    if (!seen) return `${file} was not used before`;
    const found = newShape(file, files[file], seen)?.trim() ?? newWord(literals, file, files[file], seen);
    if (found) return `${file} has something new: ${found.slice(0, 100)}`;
  }
  const absent = Object.entries(values).find(([name, value]) => !isRead(value, read, files) && known.every((k) => isRead(k.values[name], k.read, k.sample.before.files)));
  return absent ? `"${absent[1]}" is in none of the files that were read` : null;
}

function changedBeside({ sample: { before: { files, closed } }, read, write }: Known, known: Known[]): string | null {
  const ofRequests = new Set(known.flatMap((k) => [...k.read, ...Object.keys(k.write)].filter((file) => placeOf(file, k.values).includes('{')).map(shapeOf)));
  const others = Map.groupBy(known.flatMap(({ sample }) => [...Object.entries(sample.before.files), ...Object.entries(sample.after ?? {})].map(([file, text]) => ({ file, text }))), ({ file }) => shapeOf(file));
  for (const [file, text] of Object.entries(files)) {
    if (read.includes(file)) continue;
    const alike = others.get(shapeOf(file)) ?? [];
    if (alike.some((one) => one.file === file && comparable(file, one.text) === comparable(file, text))) continue;
    const isExpected = file in write || ofRequests.has(shapeOf(file));
    if (!isExpected || !alike.length || newShape(file, text, alike.map((one) => one.text))) return known.some(({ sample }) => file in sample.before.files) ? `${file} was changed` : `${file} is new`;
  }
  const [{ sample: { before } }] = known;
  const gone = Object.keys(before.files).find((file) => !(file in files) && known.every(({ sample }) => file in sample.before.files));
  if (gone) return `${gone} is not there any more`;
  const other = closed.find((one) => !known.some(({ sample }) => sample.before.closed.includes(one))) ?? before.closed.find((one) => !closed.includes(one) && known.every(({ sample }) => sample.before.closed.includes(one)));
  return other ? `${other.replace(/ \d+$/, '')} was changed` : null;
}

export const changedSince = (now: Known, known: Known[], code: string): string | null => changedInput(now, known, code) ?? changedBeside(now, known);

export function wrongOutput(write: Files, values: Values, known: Known[]): string | null {
  const wanted = new Set(known.flatMap((k) => Object.keys(k.write).map((file) => placeOf(file, k.values))));
  const given = new Set(Object.keys(write).map((file) => placeOf(file, values)));
  const every = [...wanted].filter((place) => known.every((k) => Object.keys(k.write).some((file) => placeOf(file, k.values) === place)));
  const lacking = every.find((place) => !given.has(place)) ?? [...given].find((place) => !wanted.has(place));
  if (lacking) return `the files to write are not the usual ones: ${lacking}`;
  for (const [file, text] of Object.entries(write)) {
    if (!text.trim()) return `${file} would be empty`;
    const broken = BROKEN.exec(text)?.[0];
    const place = placeOf(file, values);
    if (broken && !known.some((k) => Object.entries(k.write).some(([other, seen]) => placeOf(other, k.values) === place && seen.includes(broken)))) return `${file} would hold "${broken}"`;
  }
  return null;
}
