import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { learnWeights, smallStepWeights } from '../../../scripts/small-steps';
import { ENCODER_DIMENSIONS, Encoder } from '../src/encoder';
import { ENCODER, encoderFolder, isSmallStep } from '../src/index';

const data = (name: string) => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'data', name), 'utf8'));
const stored = data('small-step-weights.json') as { model: string; scale: number; bias: number; weights: number[] };
const examples = data('small-steps.json') as { small: string[]; work: string[] };
const along = (sign: number) => {
  const length = Math.hypot(...stored.weights);
  return Float32Array.from(stored.weights, (w) => (sign * w) / length);
};

describe('a small step', () => {
  it('is told by its meaning, only for the model the weights were learned with, and only when the request is short', () => {
    expect(isSmallStep(ENCODER, 'change the port to 80', along(1))).toBe(true);
    expect(isSmallStep(ENCODER, 'change the port to 80', along(-1))).toBe(false);
    expect(isSmallStep('another', 'change the port to 80', along(1))).toBe(false);
    expect(isSmallStep(ENCODER, 'change the port to 80 '.repeat(8), along(1))).toBe(false);
  });

  it('has weights for the model in use', () => {
    expect(stored.model).toBe(ENCODER);
    expect(stored.weights).toHaveLength(ENCODER_DIMENSIONS);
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
    expect(Math.abs(learned.bias - stored.bias)).toBeLessThan(0.01);
    expect(Math.max(...learned.weights.map((w, i) => Math.abs(w - stored.weights[i])))).toBeLessThan(20);
  }, 60_000);
});
