import { crc32 } from 'node:zlib';
import { LONGEST_SMALL_STEP, estimateTokens } from '@synaptome/core';
import { ENCODER } from './places';
import learned from '../data/small-step-weights.json' with { type: 'json' };

export const WORD_PLACES = 4096;
const MOST_WORDS_COUNTED = 14;

export function wordPlaces(text: string): Map<number, number> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const features = new Set([`n${Math.min(words.length, MOST_WORDS_COUNTED)}`, ...(text.trim().endsWith('?') ? ['?'] : [])]);
  words.forEach((word, i) => {
    features.add(`w ${word}`);
    if (i) features.add(`b ${words[i - 1]} ${word}`);
    const whole = `<${word}>`;
    for (let at = 0; at + 3 <= whole.length; at++) features.add(`c ${whole.slice(at, at + 3)}`);
  });
  if (words.length) features.add(`1 ${words[0]}`).add(`z ${words.at(-1)}`);
  const places = new Map<number, number>();
  for (const feature of features) {
    const place = crc32(feature) % WORD_PLACES;
    places.set(place, (places.get(place) ?? 0) + 1);
  }
  const length = Math.hypot(...places.values());
  for (const [place, count] of places) places.set(place, count / length);
  return places;
}

export function smallStepScore(text: string, vector: Float32Array): number {
  let score = 0;
  for (let i = 0; i < learned.weights.length; i++) score += vector[i] * learned.weights[i];
  for (const [place, share] of wordPlaces(text)) score += share * learned.words[place];
  return learned.bias + score / learned.scale;
}

export function smallness(model: string, text: string, vector: Float32Array): number | null {
  return model === learned.model && estimateTokens(text) <= LONGEST_SMALL_STEP ? smallStepScore(text, vector) : null;
}
