import os from 'node:os';
import path from 'node:path';
import { readClaude } from './claude';
import { readCodex } from './codex';
import { type Call, KINDS, type Reading, type Tokens, totalOf } from './row';

export { type Call, KINDS, type Reading, type Tokens, totalOf } from './row';
export { readClaude } from './claude';
export { readCodex } from './codex';

const listed = (value: string | undefined, fallback: string[]) => {
  const named = (value ?? '').split(',').map((folder) => folder.trim()).filter(Boolean);
  return [...new Set((named.length ? named : fallback).map((folder) => path.resolve(folder)))];
};

export async function readUsage(env: NodeJS.ProcessEnv = process.env, personHome = env.SYNAPTOME_HOST_HOME ?? os.homedir()): Promise<Reading> {
  const claude = listed(env.CLAUDE_CONFIG_DIR, [path.join(personHome, '.config', 'claude'), path.join(personHome, '.claude')]);
  const codex = listed(env.CODEX_HOME, [path.join(personHome, '.codex')]);
  const [a, b] = await Promise.all([readClaude(claude.map((folder) => path.join(folder, 'projects'))), readCodex(codex)]);
  return { calls: [...a.calls, ...b.calls], files: a.files + b.files, skippedLines: a.skippedLines + b.skippedLines, warnings: [...a.warnings, ...b.warnings] };
}

export const GROUPS = {
  day: (call: Call) => call.at.slice(0, 10),
  session: (call: Call) => `${call.host} ${call.session}`,
  model: (call: Call) => call.model ?? 'unknown',
  host: (call: Call) => call.host,
  project: (call: Call) => call.project ?? 'unknown',
};
export type GroupName = keyof typeof GROUPS;
export interface Sum extends Tokens { name: string; calls: number; byHelpers: number; total: number }

export function sumBy(calls: Call[], group: GroupName): Sum[] {
  const sums = [...Map.groupBy(calls, GROUPS[group])].map(([name, some]) => {
    const tokens = Object.fromEntries(KINDS.map((kind) => [kind, some.reduce((sum, call) => sum + call[kind], 0)])) as unknown as Tokens;
    return { name, calls: some.length, ...tokens, byHelpers: some.filter((call) => call.helper).reduce((sum, call) => sum + totalOf(call), 0), total: totalOf(tokens) };
  });
  return sums.sort((a, b) => (group === 'day' ? (a.name < b.name ? 1 : -1) : b.total - a.total));
}
