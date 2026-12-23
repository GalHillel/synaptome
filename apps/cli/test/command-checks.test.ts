import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Sys, emit, openSystem } from '@synaptome/core';
import { scanHistory } from '@synaptome/discovery';
import { loadedInRun } from '../src/commands/routing';

vi.setConfig({ testTimeout: 60_000 });
const BIN = path.resolve(import.meta.dirname, '../bin/synaptome.mjs');
let home: string;
const withSys = <T>(fn: (sys: Sys) => T): T => {
  const sys = openSystem(home)!;
  try {
    return fn(sys);
  } finally {
    sys.close();
  }
};
const syn = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, '--home', home, '--json', ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, SYNAPTOME_HOME: home, SYNAPTOME_CLAUDE_ROOT: home } });
  return { code: r.status, all: r.stdout + r.stderr };
};

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-checks-'));
  withSys((sys) => {
    for (const id of ['aaaaaaaa-1111', 'aaaaaaaa-2222', 'bbbbbbbb-3333']) sys.db.run("INSERT INTO host_sessions (id, host, last_seen_at) VALUES (?, 'claude-code', '2026-01-01T00:00:00.000Z')", id);
  });
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

it.each([
  ['scheduler', 'run', '--interval', '40000'],
  ['discover', 'watch', '--tick', '2147484'],
  ['service', 'run', '--no-web', '--tick', '2147484'],
])('%s %s refuses a wait that a timer cannot hold', (...args) => {
  expect(syn(...args)).toMatchObject({ code: 2, all: expect.stringContaining('must be a whole number from') });
});

it('refuses a scan mode that a single repository cannot have', () => {
  for (const mode of ['full', 'broad', 'nonsense']) expect(syn('scan', '--repo', 'o/r', '--mode', mode), mode).toMatchObject({ code: 2, all: expect.stringContaining('--mode') });
});

it('checks every source before it scans the first one', () => {
  expect(syn('scan', '-s', 'local-claude', 'no-such-source').all).toContain('no-such-source');
  expect(withSys((sys) => scanHistory(sys, 5))).toEqual([]);
});

it('takes only yes or no for the inventory of the host', () => {
  for (const word of ['enable', 'on', 'nope', '']) expect(syn('autonomy', 'set', '--local-inventory', word), word).toMatchObject({ code: 2, all: expect.stringContaining('--local-inventory') });
  expect(syn('autonomy', 'set', '--local-inventory', 'No').code).toBe(3);
});

it('suggests a rollback that works for a folder with a space in its name', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-moved-'));
  const [from, to] = [path.join(base, 'old'), path.join(base, 'My Home')];
  openSystem(from)!.close();
  expect(syn('migrate', '--from', from, '--to', to).code).toBe(0);
  const sys = openSystem(to)!;
  emit(sys.db, 'work.after.migration', 'x', {});
  sys.close();
  const { hint } = JSON.parse(syn('migrate', '--to', to, '--rollback').all).error;
  fs.rmSync(base, { recursive: true, force: true });
  expect(hint).toContain('--confirm "My Home"');
});

it('does not take --install and --remove together', () => {
  expect(syn('schedule', '--install', '--remove')).toMatchObject({ code: 2, all: expect.stringContaining('Choose one') });
});

describe('a session', () => {
  it('is found by the short id that the list shows', () => {
    expect(syn('sessions', 'bbbbbbbb')).toMatchObject({ code: 0, all: expect.stringContaining('bbbbbbbb-3333') });
    expect(syn('sessions', 'aaaaaaaa-1111').code).toBe(0);
  });
  it('is not guessed when the short id fits more than one', () => {
    expect(syn('sessions', 'aaaaaaaa')).toMatchObject({ code: 2, all: expect.stringContaining('aaaaaaaa-2222') });
    expect(syn('sessions', 'b%').code).not.toBe(0);
  });
});

it('counts only what was offered and loaded in the checked run', () => {
  const load = (capability_id: string, decision_id: number | null) => ({ capability_id, decision_id });
  const loads = [load('a.one', 7), load('a.one', 3), load('a.two', 7), load('a.one', null)];
  expect(loadedInRun([{ id: 7, offered: ['a.one'] }], loads)).toEqual([loads[0]]);
  expect(loadedInRun([], loads)).toEqual([]);
});
