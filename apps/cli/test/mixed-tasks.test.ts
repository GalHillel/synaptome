import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tasks as developTasks } from '../../../scripts/proof/mixed/develop';
import { tasks as builtTasks } from '../../../scripts/proof/mixed/develop-built';
import { tasks as checkedTasks } from '../../../scripts/proof/mixed/develop-checked';
import { tasks as dataTasks } from '../../../scripts/proof/mixed/develop-data';
import { tasks as largeTasks } from '../../../scripts/proof/mixed/develop-large';
import { tasks as openTasks } from '../../../scripts/proof/mixed/develop-open';
import { tasks as outputTasks } from '../../../scripts/proof/mixed/develop-output';
import { tasks as renameTasks } from '../../../scripts/proof/mixed/develop-renames';
import { routineTask, tasks as repeated } from '../../../scripts/proof/mixed/develop-routine';
import { tasks as untestedTasks } from '../../../scripts/proof/mixed/develop-untested';
import { tasks as wishTasks } from '../../../scripts/proof/mixed/develop-wishes';
import { mixedTasks, tasks } from '../../../scripts/proof/mixed/index';
import type { MixedTask } from '../../../scripts/proof/mixed/kit';
import type { PackedTask } from '../../../scripts/proof/mixed/packed';

const TYPES = ['understand', 'fix', 'build', 'operate', 'repeat', 'simple'] as const;
const developed: MixedTask[] = [...developTasks, ...outputTasks, ...checkedTasks, ...builtTasks, ...dataTasks, ...largeTasks, ...renameTasks, ...wishTasks, ...openTasks, ...untestedTasks];
const python = ['python3', 'python'].some((name) => spawnSync(name, ['-c', 'pass']).status === 0);
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-mixed-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

function passes(task: MixedTask, name: string, files: Record<string, string>): Promise<boolean> {
  const cwd = path.join(root, `${task.id}-${name}`);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  }
  return new Promise((resolve) => execFile(process.execPath, ['-e', task.check], { cwd }, (error) => resolve(!error)));
}

async function forEach(set: MixedTask[], look: (task: MixedTask) => Promise<void>): Promise<void> {
  const left = set.filter((t) => python || t.language !== 'python');
  const worker = async () => {
    for (let t = left.shift(); t; t = left.shift()) await look(t);
  };
  await Promise.all([worker(), worker(), worker()]);
}

describe('the mixed workload', { timeout: 90_000 }, () => {
  it('has twelve tasks of each type, in several languages', () => {
    expect(new Set(tasks.map((t) => t.id)).size).toBe(72);
    expect(mixedTasks).toHaveLength(60);
    for (const type of TYPES) expect(tasks.filter((t) => t.type === type), type).toHaveLength(12);
    expect(mixedTasks.filter((t) => /[\u0590-\u05ff]/.test(t.prompt)).length).toBeGreaterThanOrEqual(6);
    expect(new Set(mixedTasks.map((t) => t.language)).size).toBeGreaterThanOrEqual(6);
  });

  it('keeps a set for development apart from the proof, three tasks of each type', () => {
    for (const type of TYPES.slice(0, 5)) expect(developTasks.filter((t) => t.type === type), type).toHaveLength(3);
    expect(developTasks.every((t) => t.id.startsWith('develop-'))).toBe(true);
    const proof = new Set(tasks.flatMap((t) => [t.id, t.prompt, t.check]));
    expect([outputTasks.length, checkedTasks.length, builtTasks.length, untestedTasks.length, dataTasks.length, largeTasks.length, renameTasks.length, wishTasks.length]).toEqual([8, 24, 24, 24, 8, 10, 6, 10]);
    expect(checkedTasks.filter((t) => t.language === 'python')).toHaveLength(12);
    expect(developed.filter((t) => [t.id, t.prompt, t.check].some((x) => proof.has(x)))).toEqual([]);
  });

  it('keeps jobs that repeat for development too: four kinds, eight versions, two of them with something new', () => {
    const kinds = Map.groupBy(repeated, (t) => t.family);
    expect([kinds.size, repeated.length, new Set(repeated.map((t) => t.id)).size]).toEqual([4, 32, 32]);
    for (const versions of kinds.values()) expect(versions.filter((t) => t.drift).map((t) => t.drift!.split(':')[0]).sort()).toEqual(['input', 'rules']);
    expect(new Set(repeated.map((t) => t.prompt)).size).toBe(32);
    expect(() => routineTask('pickup', 8)).toThrow('unknown routine task pickup 8');
  });

  it('accepts the right result of a job that repeats, and refuses what was there before and the result of another version', async () => {
    const wrong: string[] = [];
    for (const task of repeated) {
      const { expected } = routineTask(task.family, task.version);
      const other = routineTask(task.family, (task.version + 1) % 8).expected;
      const said = await Promise.all([passes(task as never, 'right', { ...task.files, ...expected }), passes(task as never, 'before', task.files), passes(task as never, 'other', { ...task.files, ...other })]);
      if (said.join() !== 'true,false,false') wrong.push(`${task.id} ${said}`);
      for (const text of Object.values(expected)) if (text.length > 60 && [task.prompt, ...Object.values(task.files)].some((seen) => seen.includes(text))) wrong.push(`${task.id} shows its result`);
    }
    expect(wrong).toEqual([]);
  });

  it('never shows the agent how a task is checked or solved', () => {
    for (const t of [...tasks, ...developed]) {
      const seen = (moved = '') => [t.prompt, ...Object.entries(t.files).filter(([file, text]) => !moved || !text.includes(moved) || (t.solution[file] ?? text).includes(moved)).map(([, text]) => text)].join('\n');
      expect(seen(), t.id).not.toContain(t.check);
      for (const [file, text] of Object.entries(t.solution)) if (text.length > 40 && text !== t.files[file]) expect(seen(text), `${t.id} ${file}`).not.toContain(text);
    }
  });

  it('accepts an answer with its keys in another order, except where the order is part of the task', async () => {
    const turned = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(turned) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v;
    const refused: string[] = [];
    await forEach([...mixedTasks, ...developed], async (t) => {
      const answers = Object.entries(t.solution).filter(([file, text]) => file.endsWith('.json') && JSON.stringify(turned(JSON.parse(text))) !== JSON.stringify(JSON.parse(text)));
      if (!answers.length) return;
      if (!(await passes(t, 'turned', { ...t.files, ...t.solution, ...Object.fromEntries(answers.map(([file, text]) => [file, JSON.stringify(turned(JSON.parse(text)))])) }))) refused.push(t.id);
    });
    expect(refused).toEqual(['operate-translations']);
  });

  it('refuses the likely mistake in a task that came with one', async () => {
    const passed: string[] = [];
    await forEach([...builtTasks, ...untestedTasks, ...dataTasks, ...largeTasks, ...renameTasks, ...wishTasks], async (t) => {
      if (await passes(t, 'mistaken', { ...t.files, ...(t as PackedTask).wrong })) passed.push(t.id);
    });
    expect(passed).toEqual([]);
  });

  it.each([...TYPES.map((type) => [type, 'in the proof', tasks] as const), ...TYPES.slice(0, 5).map((type) => [type, 'for development', developed.filter((t) => !/^(?:built|untested)-/.test(t.id))] as const), ...[0, 1, 2].map((part) => ['build', `that is new, part ${part + 1} of 3`, builtTasks.filter((_, i) => i % 3 === part)] as const), ...['build', 'fix'].map((type) => [type, 'in projects without tests', untestedTasks] as const)])('%s %s: the check refuses the untouched project and accepts a right one', async (type, _, set) => {
    const wrong: string[] = [];
    await forEach(set.filter((t) => t.type === type), async (t) => {
      if (await passes(t, 'untouched', t.files)) wrong.push(`${t.id} passes untouched`);
      if (!(await passes(t, 'solved', { ...t.files, ...t.solution }))) wrong.push(`${t.id} refuses its solution`);
    });
    expect(wrong).toEqual([]);
  });
});
