import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type RouteDecision, type Sys, env, envPath } from '@synaptome/core';
import { similarityGate } from '@synaptome/router';
import { wordsIn } from './hook-text';

export const SEMANTIC_MODEL = 'Xenova/all-MiniLM-L6-v2';
export const semanticPaths = (home: string) => ({
  addon: path.join(home, 'addons', 'semantic'),
  runtime: envPath('SEMANTIC_RUNTIME') ?? path.join(home, 'addons', 'semantic', 'node_modules', '@xenova', 'transformers'),
  models: envPath('SEMANTIC_MODELS') ?? path.join(home, 'models'),
});

export const testEmbedder = () => env('SEMANTIC_TEST_EMBEDDER') === '1';
function hashedVector(text: string): Float32Array {
  const v = new Float32Array(64);
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []) {
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
    v[(h >>> 0) % 64] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

export interface Embedder { model: string; embed(text: string): Promise<Float32Array> }

const loaded = new Map<string, Promise<Embedder>>();
export function loadEmbedder(home: string): Promise<Embedder> {
  if (!loaded.has(home)) {
    const p = loadEmbedderNow(home);
    loaded.set(home, p);
    p.catch(() => loaded.delete(home));
  }
  return loaded.get(home)!;
}

async function loadEmbedderNow(home: string): Promise<Embedder> {
  if (testEmbedder()) return { model: SEMANTIC_MODEL, embed: async (t) => hashedVector(t) };
  const p = semanticPaths(home);
  const entry = path.join(p.runtime, 'src', 'transformers.js');
  if (!fs.existsSync(entry)) throw new Error('semantic add-on runtime is not installed (run: synaptome semantic enable)');
  const tx = await import(pathToFileURL(entry).href);
  tx.env.allowRemoteModels = false;
  tx.env.localModelPath = p.models.endsWith(path.sep) ? p.models : p.models + path.sep;
  const extract = await tx.pipeline('feature-extraction', SEMANTIC_MODEL, { quantized: true });
  return { model: SEMANTIC_MODEL, embed: async (t) => Float32Array.from((await extract(t, { pooling: 'mean', normalize: true })).data as Float32Array) };
}

export async function gateFor(sys: Sys, task: string): Promise<{ filter: (d: RouteDecision) => RouteDecision; ms: number } | null> {
  const gate = (sys.settings() as any).routing?.semanticGate ?? {};
  if (!gate.enabled) return null;
  if (wordsIn(task) < (gate.minWords ?? 60)) return null;
  const t0 = performance.now();
  const embedder = await loadEmbedder(sys.home);
  const v = await embedder.embed(task);
  const ms = Number((performance.now() - t0).toFixed(1));
  return { filter: (d) => similarityGate(sys, d, v, { model: embedder.model, minSimilarity: gate.minSimilarity ?? 0.35 }).decision, ms };
}
