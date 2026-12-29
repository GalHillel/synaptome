import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENCODER, WORD_PLACES, encoderFolder, wordPlaces } from '@synaptome/language';
import { Encoder } from '@synaptome/language/encoder';

const DATA = path.resolve(import.meta.dirname, '..', 'packages', 'language', 'data');
const SCALE = 1000;
const ENOUGH_STEPS = 400;
const PARTS = 5;
const LOOSE_MEANING = 3;
const LOOSE_WORDS = 1;
const WORK_LOST = 0.08;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};
const meanOf = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

export function learnWeights(vectors: ArrayLike<number>[], wanted: number[], loose = 1): { weights: number[]; bias: number } {
  const size = vectors[0].length;
  const centre = Array.from({ length: size }, (_, i) => meanOf(vectors.map((v) => v[i])));
  const rows = vectors.map((v) => centre.map((c, i) => v[i] - c));
  const middle = meanOf(wanted);
  const across = (values: number[]) => centre.map((_, i) => rows.reduce((sum, row, k) => sum + row[i] * values[k], 0));
  const applied = (w: number[]) => across(rows.map((row) => dot(row, w))).map((x, i) => x + loose * w[i]);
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

const row = (text: string) => {
  const places = new Float64Array(WORD_PLACES);
  for (const [place, share] of wordPlaces(text)) places[place] = share;
  return places;
};

function weighBoth(meaning: number[], words: number[], wanted: number[]): [number, number, number] {
  let mix: [number, number, number] = [0, 0, 0];
  for (let step = 0; step < 4000; step++) {
    const slope = [0, 0, 0];
    wanted.forEach((y, i) => {
      const miss = 1 / (1 + Math.exp(-(mix[0] * meaning[i] + mix[1] * words[i] + mix[2]))) - y;
      [meaning[i], words[i], 1].forEach((x, k) => (slope[k] += (miss * x) / wanted.length));
    });
    mix = mix.map((m, k) => m - 4 * slope[k]) as typeof mix;
  }
  return mix;
}

export async function smallStepWeights(encode: (text: string) => Promise<ArrayLike<number>>) {
  const { small, work } = JSON.parse(fs.readFileSync(path.join(DATA, 'small-steps.json'), 'utf8')) as Record<'small' | 'work', string[]>;
  const texts = [...small, ...work];
  const wanted = texts.map((_, i) => (i < small.length ? 1 : 0));
  const vectors: ArrayLike<number>[] = [];
  for (const text of texts) vectors.push(await encode(text));
  const rows = texts.map(row);
  const unseen = (all: ArrayLike<number>[], loose: number) => {
    const scores = texts.map(() => 0);
    for (let part = 0; part < PARTS; part++) {
      const others = texts.map((_, i) => i).filter((i) => i % PARTS !== part);
      const { weights, bias } = learnWeights(others.map((i) => all[i]), others.map((i) => wanted[i]), loose);
      for (let i = part; i < texts.length; i += PARTS) scores[i] = dot(weights, all[i]) + bias;
    }
    return scores;
  };
  const byMeaning = unseen(vectors, LOOSE_MEANING);
  const byWords = unseen(rows, LOOSE_WORDS);
  const [ofMeaning, ofWords, start] = weighBoth(byMeaning, byWords, wanted);
  const scores = texts.map((_, i) => ofMeaning * byMeaning[i] + ofWords * byWords[i] + start);
  const forWork = scores.slice(small.length).sort((a, b) => a - b);
  const limit = forWork[Math.floor(forWork.length * (1 - WORK_LOST))];
  const meaning = learnWeights(vectors, wanted, LOOSE_MEANING);
  const words = learnWeights(rows, wanted, LOOSE_WORDS);
  const scaled = (weights: number[], share: number) => weights.map((w) => Math.round(w * share * SCALE));
  return {
    model: ENCODER,
    scale: SCALE,
    bias: Number((ofMeaning * meaning.bias + ofWords * words.bias + start - limit).toFixed(4)),
    weights: scaled(meaning.weights, ofMeaning),
    words: scaled(words.weights, ofWords),
  };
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
