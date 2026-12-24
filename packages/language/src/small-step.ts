import { estimateTokens } from '@synaptome/core';
import { ENCODER } from './places';
import learned from '../data/small-step-weights.json' with { type: 'json' };

const LONGEST_SMALL_STEP = 24;
const SURELY_SMALL = 0.6;

export function smallStepScore(vector: Float32Array): number {
  let score = learned.bias;
  for (let i = 0; i < learned.weights.length; i++) score += (vector[i] * learned.weights[i]) / learned.scale;
  return score;
}

export function isSmallStep(model: string, text: string, vector: Float32Array): boolean {
  return model === learned.model && estimateTokens(text) <= LONGEST_SMALL_STEP && smallStepScore(vector) >= SURELY_SMALL;
}
