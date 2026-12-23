#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type Environment = 'clean' | 'crowded';
export interface Session { task: string; type: string; environment: Environment; synaptome: boolean; round: number; solved: boolean; turns: number; seconds: number; total: number; unmetered?: string }
export interface Estimate { value: number; low: number; high: number }
export interface Planned { task: string; type: string }
export interface RoutinePlan { environment: Environment; families: string[]; versions: number; sampled: number }
interface Pair { task: string; type: string; plain: Session[]; with: Session[] }

export const LOOKS = 3;
export const REPEATS = [2, 5, 10, 20, 40];
const LAST_LOOK = 2.004;
const SINGLE_LOOK = 1.96;
const MIXED_SAVING = 0.5;
const ROUTINE_SAVING = 0.9;

export const boundary = (look: number): number => LAST_LOOK * Math.sqrt(LOOKS / look);

export function studentQuantile(z: number, freedom: number): number {
  return z + (z ** 3 + z) / (4 * freedom) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * freedom ** 2);
}

const sum = <T>(list: T[], value: (item: T) => number): number => list.reduce((n, item) => n + value(item), 0);

function leaveOneOut<T>(list: T[], statistic: (items: T[]) => number, z: number): Estimate {
  if (list.length < 3) throw new Error(`${list.length} tasks are too few for an interval`);
  const value = statistic(list);
  const others = list.map((_, i) => statistic(list.toSpliced(i, 1)));
  const middle = sum(others, (x) => x) / list.length;
  const error = Math.sqrt(((list.length - 1) / list.length) * sum(others, (x) => (x - middle) ** 2));
  const reach = studentQuantile(z, list.length - 1) * error;
  return { value, low: value - reach, high: value + reach };
}

const asSaving = (log: Estimate): Estimate => ({ value: 1 - Math.exp(log.value), low: 1 - Math.exp(log.high), high: 1 - Math.exp(log.low) });

function checkComplete(sessions: Session[], planned: Planned[], environment: Environment, rounds: number): Pair[] {
  const problems: string[] = [];
  const pairs = planned.map(({ task, type }) => {
    const find = (synaptome: boolean) => Array.from({ length: rounds }, (_, i) => {
      const found = sessions.filter((s) => s.task === task && s.environment === environment && s.synaptome === synaptome && s.round === i + 1);
      const name = `${task}, ${environment}, ${synaptome ? 'with' : 'without'} Synaptome, round ${i + 1}`;
      if (found.length !== 1) problems.push(`${name}: ${found.length} sessions`);
      else if (found[0].unmetered) problems.push(`${name}: ${found[0].unmetered}`);
      else if (!synaptome && !found[0].total) problems.push(`${name}: no tokens`);
      return found[0];
    });
    return { task, type, plain: find(false), with: find(true) };
  });
  if (problems.length) throw new Error(`${problems.length} sessions are missing or cannot be used:\n${problems.slice(0, 20).join('\n')}`);
  return pairs;
}

const spent = (pairs: Pair[], key: 'total' | 'turns' | 'seconds'): number => Math.log(sum(pairs, (p) => sum(p.with, (s) => s[key])) / sum(pairs, (p) => sum(p.plain, (s) => s[key])));
const solvedMore = (pairs: Pair[]): number => sum(pairs, (p) => sum(p.with, (s) => Number(s.solved)) - sum(p.plain, (s) => Number(s.solved))) / sum(pairs, (p) => p.plain.length);

export function analyseMixed(sessions: Session[], planned: Planned[], environment: Environment, look: number) {
  if (!Number.isInteger(look) || look < 1 || look > LOOKS) throw new Error(`look ${look} is not one of 1 to ${LOOKS}`);
  const pairs = checkComplete(sessions, planned, environment, look);
  const z = boundary(look);
  const saving = asSaving(leaveOneOut(pairs, (p) => spent(p, 'total'), z));
  const solved = leaveOneOut(pairs, solvedMore, z);
  const types = [...Map.groupBy(pairs, (p) => p.type)].map(([type, list]) => {
    const difference = leaveOneOut(list, solvedMore, SINGLE_LOOK);
    return { type, saving: asSaving(leaveOneOut(list, (p) => spent(p, 'total'), SINGLE_LOOK)), solved: difference, harmed: difference.high < 0 };
  });
  const turns = 1 - Math.exp(spent(pairs, 'turns'));
  const seconds = 1 - Math.exp(spent(pairs, 'seconds'));
  return {
    environment, look, z, tasks: pairs.length, sessions: pairs.length * look * 2, saving, solved, turns, seconds, types,
    rates: { plain: sum(pairs, (p) => sum(p.plain, (s) => Number(s.solved))) / (pairs.length * look), with: sum(pairs, (p) => sum(p.with, (s) => Number(s.solved))) / (pairs.length * look) },
    savingPasses: saving.low >= MIXED_SAVING,
    qualityPasses: solved.low > 0 && turns >= 0 && seconds >= 0 && !types.some((t) => t.harmed),
  };
}

export function analyseRoutine(sessions: Session[], { environment, families: wanted, versions, sampled }: RoutinePlan) {
  const of = sessions.filter((s) => s.environment === environment);
  const unusable = of.filter((s) => s.unmetered);
  if (unusable.length) throw new Error(`${unusable.length} sessions cannot be used, for example ${unusable[0].task}: ${unusable[0].unmetered}`);
  const strange = of.find((s) => !wanted.includes(s.type));
  if (strange) throw new Error(`${strange.task} is not part of the ${environment} plan`);
  const families = wanted.map((family) => {
    const list = of.filter((s) => s.type === family);
    const order = (a: Session, b: Session) => a.round - b.round;
    const after = list.filter((s) => s.synaptome).sort(order);
    const before = list.filter((s) => !s.synaptome).sort(order);
    if (after.length !== versions || new Set(after.map((s) => s.round)).size !== versions) throw new Error(`${family}: ${after.length} sessions with Synaptome instead of ${versions}`);
    if (before.length !== sampled || new Set(before.map((s) => s.round)).size !== sampled) throw new Error(`${family}: ${before.length} sessions without Synaptome instead of ${sampled}`);
    return { family, after, before };
  });
  const mean = (list: Session[]) => sum(list, (s) => s.total) / list.length;
  const spread = (list: Session[]) => sum(list, (s) => (s.total - mean(list)) ** 2) / (list.length - 1);
  const afterRepeats = REPEATS.filter((n) => n <= versions).map((n) => ({ repeats: n, saving: 1 - sum(families, (f) => sum(f.after.slice(0, n), (s) => s.total)) / sum(families, (f) => n * mean(f.before)) }));
  const used = sum(families, (f) => sum(f.after, (s) => s.total));
  const usual = sum(families, (f) => versions * mean(f.before));
  const error = Math.sqrt(sum(families, (f) => versions * spread(f.after)) / Math.max(used, 1) ** 2 + sum(families, (f) => (versions ** 2 * spread(f.before)) / sampled) / usual ** 2);
  const reach = studentQuantile(SINGLE_LOOK, families.length * (sampled - 1)) * error;
  const log = Math.log(Math.max(used, 1) / usual);
  const saving = asSaving({ value: log, low: log - reach, high: log + reach });
  const rate = (list: Session[]) => sum(list, (s) => Number(s.solved)) / list.length;
  const [before, after] = [families.flatMap((f) => f.before), families.flatMap((f) => f.after)];
  const all = rate([...before, ...after]);
  const doubt = SINGLE_LOOK * Math.sqrt(all * (1 - all) * (1 / before.length + 1 / after.length));
  return {
    environment, families: families.map((f) => ({ family: f.family, saving: 1 - mean(f.after) / mean(f.before), solvedPlain: rate(f.before), solvedWith: rate(f.after) })),
    afterRepeats, saving, kind: 'computed' as const, savingPasses: saving.low >= ROUTINE_SAVING, qualityPasses: rate(after) - rate(before) >= -doubt,
  };
}

export function analyse(sessions: Session[], plan: { mixed: Planned[]; look: number; routine: RoutinePlan[] }) {
  const isRoutine = (s: Session) => !plan.mixed.some((p) => p.task === s.task);
  const mixed = (['clean', 'crowded'] as const).map((environment) => analyseMixed(sessions.filter((s) => !isRoutine(s)), plan.mixed, environment, plan.look));
  const routine = plan.routine.map((r) => analyseRoutine(sessions.filter(isRoutine), r));
  return { mixed, routine, G1: [...mixed, ...routine].every((r) => r.savingPasses), G2: [...mixed, ...routine].every((r) => r.qualityPasses) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, look] = process.argv.slice(2);
  if (!file || !look) throw new Error('usage: node scripts/proof/analyse.ts <sessions.jsonl> <look 1 to 3>');
  const { mixedTasks } = await import('./mixed/index.ts');
  const { FAMILIES, VERSIONS } = await import('./routine-tasks.ts');
  const sessions = fs.readFileSync(path.resolve(file), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Session);
  const mixed = mixedTasks.map((t) => ({ task: t.id, type: t.type }));
  const families = Object.keys(FAMILIES);
  const routine: RoutinePlan[] = [{ environment: 'crowded', families, versions: VERSIONS, sampled: 10 }, { environment: 'clean', families: families.slice(0, 1), versions: VERSIONS, sampled: 10 }];
  console.log(JSON.stringify(analyse(sessions, { mixed, look: Number(look), routine }), null, 2));
}
