import { createHash } from 'node:crypto';
import type { Environment } from './analyse.ts';
import { mixedTasks } from './mixed/index.ts';
import { simpleTasks } from './mixed/simple.ts';
import { FAMILIES, VERSIONS } from './routine-tasks.ts';

export interface PlannedSession { task: string; environment: Environment; synaptome: boolean; round: number }

export const SEED = '2026-12-24';
export const SETTINGS = {
  agent: 'opencode-ai@1.19.6',
  runtime: { url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13368/llama-b13368-bin-ubuntu-x64.tar.gz', sha256: '20bc773e5520fd593df1cd7f51d9845f4b7e565296fbda940db739727358ba83' },
  model: { name: 'gpt-oss-20b', url: 'https://huggingface.co/ggml-org/gpt-oss-20b-GGUF/resolve/41e8a94d15d62070b36cf4553a0250717ecf46b8/gpt-oss-20b-MXFP4.gguf', sha256: '27cd6c432c7672cb812a92f611cf3ba7bbc35928262bb1e1253ff4ee6ae35901' },
  context: 65536,
  minutes: 120,
  crowd: { skills: 200, sha256: 'e357b62a94750fbb67c4befc4b87cb6d67beb0bfb72638733a73dcb7d96334f2' },
  pilotStopsBelow: 0.4,
  sampledVersions: 10,
};
const PILOT_TASKS = 12;
const PER_TYPE = 2;

const place = (key: string) => createHash('sha256').update(`${SEED}|${key}`).digest('hex');
export const shuffled = <T>(list: T[], key: (item: T) => string): T[] => list.map((item) => [place(key(item)), item] as const).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item);

const name = (s: PlannedSession) => `${s.task}|${s.environment}|${s.synaptome}|${s.round}`;
const everyArm = (tasks: string[], round: number): PlannedSession[] =>
  tasks.flatMap((task) => (['clean', 'crowded'] as const).flatMap((environment) => [false, true].map((synaptome) => ({ task, environment, synaptome, round }))));

export function pilotTasks(): string[] {
  const mixed = shuffled(mixedTasks, (t) => `pilot|${t.id}`);
  const taken = new Map<string, number>();
  const first = mixed.filter((t) => {
    const n = taken.get(t.type) ?? 0;
    taken.set(t.type, n + 1);
    return n < PER_TYPE;
  });
  return [...first, ...mixed.filter((t) => !first.includes(t))].slice(0, PILOT_TASKS).map((t) => t.id);
}

export const pilot = (): PlannedSession[] => shuffled(everyArm(pilotTasks(), 1), (s) => `pilot|${name(s)}`);
export const mixedRound = (round: number): PlannedSession[] => shuffled(everyArm([...mixedTasks, ...(round === 1 ? simpleTasks : [])].map((t) => t.id), round), name);

export function sampledVersions(family: string): number[] {
  return shuffled(Array.from({ length: VERSIONS }, (_, i) => i + 1), (n) => `sample|${family}|${n}`).slice(0, SETTINGS.sampledVersions).sort((a, b) => a - b);
}

export function routine(): { family: string; environment: Environment; synaptome: boolean; versions: number[] }[] {
  const all = Array.from({ length: VERSIONS }, (_, i) => i + 1);
  const families = Object.keys(FAMILIES);
  const both = (family: string, environment: Environment) => [
    { family, environment, synaptome: true, versions: all },
    { family, environment, synaptome: false, versions: sampledVersions(family) },
  ];
  return [...families.flatMap((family) => both(family, 'crowded')), ...both(families[0], 'clean')];
}
