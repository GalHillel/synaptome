import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Db, PRODUCT, openSystem } from '@synaptome/core';

vi.setConfig({ testTimeout: 60_000 });
const BIN = path.resolve(import.meta.dirname, '..', 'bin', `${PRODUCT.bin}.mjs`);
const LINE = '"skillListingBudgetFraction": 0.0001';
let base: string;
let home: string;
let project: string;
let settings: string;
let env: Record<string, string | undefined>;

const run = (args: string[], input = '') => {
  const r = spawnSync(process.execPath, args, { input, encoding: 'utf8', env, cwd: project });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const syn = (...args: string[]) => run([BIN, '--home', home, ...args]);
const text = () => fs.readFileSync(settings, 'utf8');
const ask = (input = JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', cwd: project, prompt: 'Write integration tests for the payment webhook handler' })) => run([path.join(home, 'launch.mjs'), 'hook', 'user-prompt', '--host', 'claude-code'], input);

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-names-'));
  [home, project] = [path.join(base, 'home'), path.join(base, 'project')];
  settings = path.join(project, '.claude', 'settings.local.json');
  for (const dir of ['tmp', 'person', 'project']) fs.mkdirSync(path.join(base, dir));
  env = { ...process.env, SYNAPTOME_HOST_HOME: path.join(base, 'person'), SYNAPTOME_CLAUDE_ROOT: path.join(base, 'no-claude'), CLAUDE_CONFIG_DIR: path.join(base, 'person', '.claude'), CLAUDE_PROJECT_DIR: project, TMPDIR: path.join(base, 'tmp'), TEMP: path.join(base, 'tmp'), TMP: path.join(base, 'tmp') };
  openSystem(home)!.close();
  expect(syn('hosts', 'connect', 'claude-code', '--yes').code).toBe(0);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

it('is one command each way, and the way back leaves the settings as they were', () => {
  const before = text();
  const on = syn('hosts', 'names-only', 'claude-code', 'on');
  expect([on.code, on.err]).toEqual([0, '']);
  expect(on.out).toMatch(/by name only.*names-only claude-code off/s);
  expect(text()).toContain(LINE);
  expect(fs.readdirSync(path.join(base, 'person'))).toEqual([]);
  expect(syn('hosts', 'status').code).toBe(0);
  const off = syn('hosts', 'names-only', 'claude-code', 'off');
  expect([off.code, off.err]).toEqual([0, '']);
  expect(off.out).toMatch(/listed again/);
  expect(text()).toBe(before);
});

it('stays while Synaptome answers', () => {
  syn('hosts', 'names-only', 'claude-code', 'on');
  const on = text();
  const said = ask();
  expect(said.code).toBe(0);
  expect(JSON.parse(said.out).systemMessage).toMatch(/^Synaptome: /);
  expect(text()).toBe(on);
});

const program = (code: string) => {
  const file = path.join(base, 'program.mjs');
  fs.writeFileSync(file, code);
  const launch = path.join(home, 'launch.mjs');
  fs.writeFileSync(launch, fs.readFileSync(launch, 'utf8').replace(/^const program = .*$/m, `const program = ${JSON.stringify(file)};`));
  return file;
};
const database = () => path.join(home, PRODUCT.dbFile);
const BROKEN: Record<string, () => unknown> = {
  'the data is missing': () => fs.rmSync(database()),
  'the database is damaged': () => fs.writeFileSync(database(), 'not a database'),
  'the data is from a newer version': () => {
    const db = new Db(database());
    db.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'later', '2030-01-01')");
    db.close();
  },
  'the program is gone': () => fs.rmSync(program('')),
  'the program does not start': () => program('throw new Error("broken")'),
  'the program refuses this Node.js': () => program('process.exit(1)'),
};

describe('the descriptions are listed again, and the message goes on,', () => {
  it.each(Object.entries(BROKEN))('when %s', (name, breakIt) => {
    const before = JSON.parse(text());
    syn('hosts', 'names-only', 'claude-code', 'on');
    breakIt();
    const said = ask();
    expect(said.code).not.toBe(2);
    if (!/start|refuses/.test(name)) expect(JSON.parse(said.out).systemMessage).toMatch(/descriptions are listed again$/);
    expect(text()).not.toContain(LINE);
    const { hooks, ...rest } = JSON.parse(text());
    expect({ ...rest, hooks: { ...hooks, SessionStart: before.hooks.SessionStart } }).toEqual(before);
    expect(said.out).not.toContain('"decision"');
  });

  it('when the hook gets something it cannot read', () => {
    syn('hosts', 'names-only', 'claude-code', 'on');
    env.SYNAPTOME_HOOK_INPUT_MS = '300';
    expect(JSON.parse(ask('{ broken').out).systemMessage).toMatch(/descriptions are listed again$/);
    expect(text()).not.toContain(LINE);
  });

  it('when the database is held by another program', () => {
    syn('hosts', 'names-only', 'claude-code', 'on');
    const db = new Db(database());
    db.raw.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('x', '1', '2030-01-01')");
    db.raw.exec('COMMIT');
    db.seize();
    try {
      expect(JSON.parse(ask().out).systemMessage).toMatch(/busy.*descriptions are listed again$/);
    } finally {
      db.close();
    }
    expect(text()).not.toContain(LINE);
    const status = syn('hosts', 'status');
    expect(status.out).toMatch(/missing +names.*names-only claude-code on/);
    expect(syn('hosts', 'names-only', 'claude-code', 'on').code).toBe(0);
    expect(text()).toContain(LINE);
  });
});

it('refuses where its hook would not run, and another host, and changes nothing', () => {
  const before = text();
  fs.writeFileSync(path.join(project, '.claude', 'settings.json'), '{ "disableAllHooks": true }');
  const off = syn('hosts', 'names-only', 'claude-code', 'on');
  expect(off.code).not.toBe(0);
  expect(off.err).toMatch(/disableAllHooks/);
  fs.rmSync(path.join(project, '.claude', 'settings.json'));
  expect(syn('hosts', 'names-only', 'codex', 'on').code).not.toBe(0);
  expect(syn('hosts', 'names-only', 'claude-code', 'maybe').code).not.toBe(0);
  expect(text()).toBe(before);
});
