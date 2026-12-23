import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAMILIES, VERSIONS, routineTask, tasks } from '../../../scripts/proof/routine-tasks';

type Files = Record<string, string>;
const only = (files: Files, pattern: RegExp) => Object.entries(files).find(([name]) => pattern.test(name))!;
const lines = (text: string) => text.trim().split('\n');
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const LEARNED_ONCE: Record<string, (files: Files) => Files> = {
  sales(files) {
    const [name, csv] = only(files, /\.csv$/);
    const when = /(\d{4}-\d\d)\.csv$/.exec(name)![1];
    const groups = new Map<string, [number, number]>();
    for (const line of lines(csv).slice(1)) {
      const [, region, , amount] = line.split(',');
      const [sum, orders] = groups.get(region) ?? [0, 0];
      groups.set(region, [sum + Math.round(Number(amount) * 100), orders + (Number(amount) > 0 ? 1 : 0)]);
    }
    const rows = [...groups].sort((a, b) => b[1][0] - a[1][0] || (a[0] < b[0] ? -1 : 1));
    const total = rows.reduce((n, r) => n + r[1][0], 0);
    return { [`reports/${when}.md`]: `# Sales ${when}\n\n| Region | Total | Orders |\n|---|---|---|\n${rows.map(([r, [c, o]]) => `| ${r} | ${(c / 100).toFixed(2)} | ${o} |`).join('\n')}\n\nTotal: ${(total / 100).toFixed(2)}\n` };
  },
  errors(files) {
    const [name, log] = only(files, /\.log$/);
    const counts: Record<string, number> = {};
    for (const line of lines(log)) {
      const m = /service=(\w+) status=(\d+)/.exec(line);
      if (m && Number(m[2]) >= 500) counts[m[1]] = (counts[m[1]] ?? 0) + 1;
    }
    return { [`summary/${/(\d{4}-\d\d-\d\d)\.log$/.exec(name)![1]}.json`]: pretty(Object.fromEntries(Object.entries(counts).sort())) };
  },
  release(files) {
    const [name, commits] = only(files, /commits/);
    const manifest = JSON.parse(files['package.json']);
    const take = (type: string) => lines(commits).filter((l) => l.startsWith(`${type}:`)).map((l) => l.slice(type.length + 2));
    const [added, repaired] = [take('feat'), take('fix')];
    const [major, minor, patch] = manifest.version.split('.').map(Number);
    manifest.version = added.length ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
    const section = (title: string, items: string[]) => (items.length ? `### ${title}\n\n${items.map((i) => `- ${i}\n`).join('')}\n` : '');
    const fresh = `## ${manifest.version} (${/(\d{4}-\d\d-\d\d)/.exec(name)![1]})\n\n${section('Added', added)}${section('Fixed', repaired)}`;
    return { 'package.json': pretty(manifest), 'CHANGELOG.md': files['CHANGELOG.md'].replace('# Changelog\n\n', `# Changelog\n\n${fresh}`) };
  },
  contacts(files) {
    const [name, text] = only(files, /import\//);
    const unique = new Map<string, string>();
    for (const r of JSON.parse(text)) unique.set(String(r.email).toLowerCase(), [r.name, String(r.email).toLowerCase(), `+${String(r.phone).replace(/\D/g, '')}`].join(','));
    return { [name.replace('import/', 'clean/').replace('.json', '.csv')]: `name,email,phone\n${[...unique].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row).join('\n')}\n` };
  },
  locales(files) {
    const [name, text] = only(files, /en\.json$/);
    const english = JSON.parse(text);
    return Object.fromEntries(['de', 'fr'].map((code) => {
      const file = name.replace('en.json', `${code}.json`);
      const old = JSON.parse(files[file]);
      return [file, pretty(Object.fromEntries(Object.keys(english).map((k) => [k, old[k] ?? english[k]])))];
    }));
  },
};

let folder = '';
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'routine-')); });
afterEach(() => { fs.rmSync(folder, { recursive: true, force: true }); });
function put(files: Files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), text);
  }
}
const same = (file: string, a: string | undefined, b: string) => a !== undefined && (file.endsWith('.json') ? JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b)) : a.trim() === b.trim());
const passes = (check: string) => spawnSync(process.execPath, ['-e', check], { cwd: folder }).status === 0;

describe('routine workload', () => {
  it('has five families of forty versions, eight of them changed, and no two alike', () => {
    expect(tasks).toHaveLength(Object.keys(FAMILIES).length * VERSIONS);
    expect(Object.keys(FAMILIES)).toHaveLength(5);
    for (const [family, { drifts }] of Object.entries(FAMILIES)) {
      const changed = tasks.filter((t) => t.family === family && t.drift);
      expect(changed).toHaveLength(8);
      expect(new Set(changed.map((t) => t.drift))).toEqual(new Set(drifts));
      expect(tasks.filter((t) => t.family === family).slice(0, 6).every((t) => !t.drift)).toBe(true);
    }
    expect(new Set(tasks.map((t) => JSON.stringify([t.prompt, t.files]))).size).toBe(tasks.length);
  });

  it('gives the same tasks each time', () => {
    const again = Object.keys(FAMILIES).flatMap((family) => Array.from({ length: VERSIONS }, (_, v) => routineTask(family, v).check));
    expect(crypto.hash('sha256', again.join())).toBe(crypto.hash('sha256', tasks.map((t) => t.check).join()));
  });

  it.each(Object.keys(FAMILIES))('%s: a solution learned once solves each usual version and no changed one', (family) => {
    const wrong = Array.from({ length: VERSIONS }, (_, v) => routineTask(family, v)).filter((t) => {
      const made = LEARNED_ONCE[family](t.files);
      const solved = Object.entries(t.expected).every(([file, text]) => same(file, made[file], text));
      return solved === Boolean(t.drift);
    });
    expect(wrong.map((t) => `${t.id} ${t.drift}`)).toEqual([]);
  });

  it.each(Object.keys(FAMILIES))('%s: the check accepts the right files and refuses untouched and wrong ones', (family) => {
    const task = routineTask(family, 3);
    put(task.files);
    expect(passes(task.check)).toBe(false);
    put(task.expected);
    expect(passes(task.check)).toBe(true);
    const [file, text] = Object.entries(task.expected)[0];
    put({ [file]: text.replace(/[1-9a-z](?=[^1-9a-z]*$)/, 'X') });
    expect(passes(task.check)).toBe(false);
  });
});

it('neighbouring versions do not repeat the first choices of a family', () => {
  const firstChoice: Record<string, (files: Files) => string> = {
    sales: (files) => only(files, /\.csv$/)[0].split('/')[0],
    errors: (files) => /logs\/(\w+)-/.exec(only(files, /\.log$/)[0])![1],
    release: (files) => JSON.parse(files['package.json']).name,
    contacts: (files) => /import\/(\w+)-/.exec(only(files, /import\//)[0])![1],
    locales: (files) => only(files, /en\.json$/)[0].replace(/\/?en\.json$/, ''),
  };
  for (const [family, choice] of Object.entries(firstChoice)) {
    const made = tasks.filter((t) => t.family === family).map((t) => choice(t.files));
    const longest = made.reduce((best, x, i) => { const run = x === made[i - 1] ? best.run + 1 : 1; return { run, most: Math.max(best.most, run) }; }, { run: 0, most: 0 }).most;
    expect(new Set(made).size, family).toBeGreaterThanOrEqual(3);
    expect(longest, family).toBeLessThan(9);
  }
});
