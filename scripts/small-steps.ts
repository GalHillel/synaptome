import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENCODER, encoderFolder } from '@synaptome/language';
import { Encoder } from '@synaptome/language/encoder';

const DATA = path.resolve(import.meta.dirname, '..', 'packages', 'language', 'data');
const SCALE = 1000;
const ENOUGH_STEPS = 400;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};
const meanOf = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

export function learnWeights(vectors: ArrayLike<number>[], wanted: number[]): { weights: number[]; bias: number } {
  const size = vectors[0].length;
  const centre = Array.from({ length: size }, (_, i) => meanOf(vectors.map((v) => v[i])));
  const rows = vectors.map((v) => centre.map((c, i) => v[i] - c));
  const middle = meanOf(wanted);
  const across = (values: number[]) => centre.map((_, i) => rows.reduce((sum, row, k) => sum + row[i] * values[k], 0));
  const applied = (w: number[]) => across(rows.map((row) => dot(row, w))).map((x, i) => x + w[i]);
  let weights = centre.map(() => 0);
  let rest = across(wanted.map((y) => y - middle));
  let direction = rest;
  let left = dot(rest, rest);
  for (let step = 0; step < ENOUGH_STEPS && left > 1e-12; step++) {
    const moved = applied(direction);
    const length = left / dot(direction, moved);
    weights = weights.map((w, i) => w + length * direction[i]);
    rest = rest.map((r, i) => r - length * moved[i]);
    const next = dot(rest, rest);
    direction = rest.map((r, i) => r + (next / left) * direction[i]);
    left = next;
  }
  return { weights, bias: middle - dot(centre, weights) };
}

export async function smallStepWeights(encode: (text: string) => Promise<ArrayLike<number>>) {
  const { small, work } = JSON.parse(fs.readFileSync(path.join(DATA, 'small-steps.json'), 'utf8')) as Record<'small' | 'work', string[]>;
  const vectors: ArrayLike<number>[] = [];
  for (const text of [...small, ...work]) vectors.push(await encode(text));
  const { weights, bias } = learnWeights(vectors, [...small.map(() => 1), ...work.map(() => 0)]);
  return { model: ENCODER, scale: SCALE, bias: Number(bias.toFixed(4)), weights: weights.map((w) => Math.round(w * SCALE)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = encoderFolder();
  if (!folder) throw new Error('the language model is not here');
  const encoder = await Encoder.open(folder);
  const learned = await smallStepWeights((text) => encoder.encode(text));
  await encoder.close();
  fs.writeFileSync(path.join(DATA, 'small-step-weights.json'), `${JSON.stringify(learned)}\n`);
  console.log(`learned from ${path.join(DATA, 'small-steps.json')}`);
}
