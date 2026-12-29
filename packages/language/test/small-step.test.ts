import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { learnWeights, smallStepWeights } from '../../../scripts/small-steps';
import { ENCODER_DIMENSIONS, Encoder } from '../src/encoder';
import { ENCODER, WORD_PLACES, encoderFolder, smallness, wordPlaces } from '../src/index';
import { smallStepScore } from '../src/small-step';

const data = (name: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'data', name), 'utf8'));
const stored = data('small-step-weights.json') as { model: string; scale: number; bias: number; weights: number[]; words: number[] };
const examples = data('small-steps.json') as { small: string[]; work: string[] };
const along = (sign: number) => {
  const length = Math.hypot(...stored.weights);
  return Float32Array.from(stored.weights, (w) => (sign * w) / length);
};

describe('a small step', () => {
  it('is told by its meaning, only for the model the weights were learned with, and only when the request is short', () => {
    expect(smallness(ENCODER, 'change the port to 80', along(1))).toBeGreaterThan(0);
    expect(smallness(ENCODER, 'change the port to 80', along(-1))).toBeLessThan(0);
    expect(smallness('another', 'change the port to 80', along(1))).toBeNull();
    expect(smallness(ENCODER, 'change the port to 80 '.repeat(8), along(1))).toBeNull();
  });

  it('is told by its words too', () => {
    const nothing = new Float32Array(ENCODER_DIMENSIONS);
    expect(smallStepScore('תודה רבה', nothing)).toBeGreaterThan(smallStepScore('תעצב לי דף נחיתה', nothing) + 1);
    expect(smallStepScore('run the tests', nothing)).toBeGreaterThan(smallStepScore('review the accessibility', nothing) + 1);
  });

  it('has weights for the model in use', () => {
    expect(stored.model).toBe(ENCODER);
    expect(stored.weights).toHaveLength(ENCODER_DIMENSIONS);
    expect(stored.words).toHaveLength(WORD_PLACES);
  });

  it('is learned from examples that differ, in many scripts', () => {
    const all = [...examples.small, ...examples.work];
    expect(new Set(all).size).toBe(all.length);
    for (const list of [examples.small, examples.work]) {
      expect(list.length).toBeGreaterThan(150);
      const scripts = ['Latin', 'Hebrew', 'Cyrillic', 'Han', 'Arabic', 'Hangul', 'Devanagari', 'Hiragana'];
      expect(scripts.filter((s) => !list.some((text) => new RegExp(`\\p{Script=${s}}`, 'u').test(text)))).toEqual([]);
    }
  });
});

describe('the words of a request', () => {
  it('count the same in any letter case, and also by their parts, their order and their number', () => {
    expect(wordPlaces('Run the Tests')).toEqual(wordPlaces('run the tests'));
    expect(wordPlaces('run the tests')).not.toEqual(wordPlaces('the tests run'));
    expect(wordPlaces('ok')).not.toEqual(wordPlaces('ok?'));
    const shared = (a: string, b: string) => [...wordPlaces(a).keys()].filter((place) => wordPlaces(b).has(place)).length;
    expect(shared('testing', 'tested')).toBeGreaterThan(shared('testing', 'colour') + 2);
    expect(Math.hypot(...wordPlaces('one two two').values())).toBeCloseTo(1, 9);
    expect(wordPlaces('').size).toBe(1);
  });
});

describe('learning the weights', () => {
  it('finds the direction that separates the two kinds', () => {
    const { weights, bias } = learnWeights([[1, 0, 0.2], [0.9, 0.1, 0], [0, 1, 0.1], [0.1, 0.9, 0.2]], [1, 1, 0, 0]);
    const score = (v: number[]) => v.reduce((sum, x, i) => sum + x * weights[i], bias);
    expect(score([1, 0, 0])).toBeGreaterThan(0.6);
    expect(score([0, 1, 0])).toBeLessThan(0.4);
  });

  it.skipIf(!encoderFolder())('gives the stored weights again from the examples and the language model', async () => {
    const encoder = await Encoder.open(encoderFolder()!);
    const learned = await smallStepWeights((text) => encoder.encode(text));
    await encoder.close();
    expect(learned.model).toBe(stored.model);
    expect(Math.abs(learned.bias - stored.bias)).toBeLessThan(0.1);
    expect(Math.max(...learned.weights.map((w, i) => Math.abs(w - stored.weights[i])))).toBeLessThan(120);
    expect(Math.max(...learned.words.map((w, i) => Math.abs(w - stored.words[i])))).toBeLessThan(120);
  }, 240_000);
});
