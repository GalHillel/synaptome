import os from 'node:os';
import path from 'node:path';
import { readClaude } from './claude';
import { readCodex } from './codex';
import { openCodeFiles, readOpenCode } from './opencode';
import { type Call, KINDS, type Reading, type Tokens, totalOf } from './row';
import { type Sources, sourcesOfClaude } from './sources';

export { type Call, KINDS, type Reading, type Tokens, totalOf } from './row';
export { readClaude } from './claude';
export { readCodex } from './codex';
export { readOpenCode } from './opencode';
export { PRICE_LISTS, PRICES_AS_OF } from './prices';
export { type Carried, type Sources, sourcesOfClaude } from './sources';

const listed = (value: string | undefined, fallback: string[]) => {
  const named = (value ?? '').split(',').map((folder) => folder.trim()).filter(Boolean);
  return [...new Set((named.length ? named : fallback).map((folder) => path.resolve(folder)))];
};

const claudeLogs = (env: NodeJS.ProcessEnv, personHome: string) =>
  listed(env.CLAUDE_CONFIG_DIR, [path.join(personHome, '.config', 'claude'), path.join(personHome, '.claude')]).map((folder) => path.join(folder, 'projects'));

export async function readSources(since: string, env: NodeJS.ProcessEnv = process.env, personHome = env.SYNAPTOME_HOST_HOME ?? os.homedir()): Promise<Sources> {
  return sourcesOfClaude(claudeLogs(env, personHome), since);
}

export async function readUsage(env: NodeJS.ProcessEnv = process.env, personHome = env.SYNAPTOME_HOST_HOME ?? os.homedir()): Promise<Reading> {
  const codex = listed(env.CODEX_HOME, [path.join(personHome, '.codex')]);
  const read = [...(await Promise.all([readClaude(claudeLogs(env, personHome)), readCodex(codex)])), readOpenCode(openCodeFiles(env, personHome))];
  const sum = (part: 'files' | 'skippedLines') => read.reduce((all, one) => all + one[part], 0);
  return { calls: read.flatMap((one) => one.calls), files: sum('files'), skippedLines: sum('skippedLines'), warnings: read.flatMap((one) => one.warnings) };
}

export const GROUPS = {
  day: (call: Call) => call.at.slice(0, 10),
  session: (call: Call) => `${call.host} ${call.session}`,
  model: (call: Call) => call.model ?? 'unknown',
  host: (call: Call) => call.host,
  project: (call: Call) => call.project ?? 'unknown',
};
export type GroupName = keyof typeof GROUPS;
export interface Sum extends Tokens { name: string; calls: number; byHelpers: number; total: number; cost: number; unpriced: number }

export function sumBy(calls: Call[], group: GroupName): Sum[] {
  const sums = [...Map.groupBy(calls, GROUPS[group])].map(([name, some]) => {
    const tokens = Object.fromEntries(KINDS.map((kind) => [kind, some.reduce((sum, call) => sum + call[kind], 0)])) as unknown as Tokens;
    const byHelpers = some.filter((call) => call.helper).reduce((sum, call) => sum + totalOf(call), 0);
    return { name, calls: some.length, ...tokens, byHelpers, total: totalOf(tokens), cost: some.reduce((sum, call) => sum + (call.cost ?? 0), 0), unpriced: some.filter((call) => call.cost === null).length };
  });
  return sums.sort((a, b) => (group === 'day' ? (a.name < b.name ? 1 : -1) : b.total - a.total));
}
