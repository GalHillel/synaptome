#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const LEVELS = {
  51: { z: 0, t: 0.7, c: 0.7 },
  75: { z: 0, t: 0.5, c: 0.5 },
  90: { z: 0.5, t: 0.5, c: 0.4, p: 0.6, n: 20, h: 0.92, s: 0.95 },
  95: { z: 0.7, t: 0.45, c: 0.37, p: 0.8, n: 30, h: 0.95, s: 0.96 },
  97: { z: 0.8, t: 0.45, c: 0.33 },
  99: { z: 0.92, t: 0.4, c: 0.3, p: 0.95, n: 100, h: 0.99, s: 0.99 },
};
const NAMES = {
  z: 'work done without the model', t: 'turns that are left', c: 'context of a turn that is left',
  p: 'share of work that repeats', n: 'times a task repeats', h: 'repeats that are recognised', s: 'recognised repeats that succeed',
};
const byCode = (run) => run.turns === 0 || Boolean(run.capsule && run.solved && run.turns === 1);
const LOWER_IS_BETTER = new Set(['t', 'c']);

export const saving = ({ z, t, c }) => 1 - (1 - z) * t * c;
export const withoutModel = ({ p, n, h, s }) => (n > 0 ? p * (1 - 1 / n) * h * s : 0);
const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
const ratio = (a, b, none) => (b > 0 ? a / b : none);

export function measure(rows) {
  for (const [arm, name] of [['plain', 'without'], ['with', 'with']]) {
    const tasks = rows.filter((r) => r.arm === arm).map((r) => r.task);
    const twice = [...new Set(tasks.filter((task, i) => tasks.indexOf(task) !== i))];
    if (twice.length) throw new Error(`more than one run ${name} Synaptome for: ${twice.slice(0, 5).join(', ')}`);
  }
  const plain = new Map(rows.filter((r) => r.arm === 'plain').map((r) => [r.task, r]));
  const pairs = rows.filter((r) => r.arm === 'with').map((r) => ({ after: r, before: plain.get(r.task) }));
  const missing = pairs.filter((x) => !x.before).map((x) => x.after.task);
  if (missing.length) throw new Error(`no run without Synaptome for: ${missing.slice(0, 5).join(', ')}`);
  const alone = [...plain.keys()].filter((task) => !pairs.some((x) => x.after.task === task));
  if (alone.length) throw new Error(`no run with Synaptome for: ${alone.slice(0, 5).join(', ')}`);
  const before = sum(pairs, (x) => x.before.total);
  const removed = Math.max(0, sum(pairs.filter((x) => byCode(x.after)), (x) => x.before.total - x.after.total));
  const left = pairs.filter((x) => !byCode(x.after));
  const turnsBefore = sum(left, (x) => x.before.turns);
  const turnsAfter = sum(left, (x) => x.after.turns);
  const turnsLeft = ratio(turnsAfter, turnsBefore, 1);
  const families = Map.groupBy(pairs.filter((x) => x.after.family), (x) => x.after.family);
  const repeating = [...families.values()].filter((list) => list.length > 1);
  const repeats = repeating.reduce((total, list) => total + list.length - 1, 0);
  const recognised = repeating.flat().filter((x) => x.after.capsule);
  return {
    z: ratio(removed, before, 0),
    t: turnsLeft,
    c: ratio(sum(pairs, (x) => x.after.total), (before - removed) * turnsLeft, 1),
    p: ratio(sum(repeating.flat(), (x) => x.before.total), before, 0),
    n: ratio(repeating.flat().length, repeating.length, 0),
    h: ratio(recognised.length, repeats, 0),
    s: ratio(recognised.filter((x) => x.after.solved && byCode(x.after)).length, recognised.length, 0),
    tokens: before,
    measured: ratio(before - sum(pairs, (x) => x.after.total), before, 0),
  };
}

export function gaps(factors, level) {
  const target = LEVELS[level];
  if (!target) throw new Error(`no level ${level}; one of ${Object.keys(LEVELS).join(', ')}`);
  const now = saving(factors);
  const rows = Object.keys(target).filter((key) => (LOWER_IS_BETTER.has(key) ? factors[key] > target[key] : factors[key] < target[key])).map((key) => {
    const better = { ...factors, [key]: target[key] };
    if ('pnhs'.includes(key)) better.z = Math.max(factors.z, withoutModel(better));
    return { key, name: NAMES[key], now: factors[key], needed: target[key], points: (saving(better) - now) * 100 };
  });
  return rows.sort((a, b) => b.points - a.points);
}

export function report(rows, level) {
  const types = Map.groupBy(rows, (r) => r.type);
  const measured = [...types].map(([type, list]) => ({ type, ...measure(list) }));
  const all = sum(measured, (m) => m.tokens);
  return measured.map((m) => ({ ...m, share: ratio(m.tokens, all, 0), model: saving(m), gaps: gaps(m, level) }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, level = '90'] = process.argv.slice(2);
  if (!file) throw new Error('usage: node scripts/savings-model.mjs <results.jsonl> [51|75|90|95|97|99]; each line: {type, task, arm: "plain" or "with", total, turns, solved, family?, capsule?}');
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const percent = (x) => `${(x * 100).toFixed(1)}%`;
  for (const r of report(rows, level)) {
    process.stdout.write(`${r.type}: saved ${percent(r.measured)} of all tokens (measured), ${percent(r.share)} of the work\n`);
    for (const g of r.gaps) process.stdout.write(`  ${g.name}: ${g.now.toFixed(2)}, needed ${g.needed}; alone it adds ${g.points.toFixed(1)} points (computed)\n`);
  }
}
