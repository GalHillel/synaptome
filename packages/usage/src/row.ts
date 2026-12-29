export interface Tokens { input: number; cacheRead: number; cacheWrite: number; output: number }

export interface Call extends Tokens {
  host: string;
  session: string;
  project: string | null;
  at: string;
  model: string | null;
  longWrite: number | null;
  reasoning: number | null;
  helper: boolean;
  cost: number | null;
}

export interface Reading { calls: Call[]; files: number; skippedLines: number; warnings: string[] }

export const KINDS = ['input', 'cacheRead', 'cacheWrite', 'output'] as const;
export const totalOf = (tokens: Tokens) => KINDS.reduce((sum, kind) => sum + tokens[kind], 0);

export function count(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(`${JSON.stringify(value)} is not a number of tokens`);
  return value;
}
