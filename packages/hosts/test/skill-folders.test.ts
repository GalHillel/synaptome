import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { realPathOf } from '@synaptome/core';
import { hostEnv, skillFolders } from '../src/index';

let home: string;
beforeEach(() => { home = realPathOf(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-skill-folders-'))); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
const folders = () => skillFolders(hostEnv(undefined, { SYNAPTOME_HOST_HOME: home }));
const readers = (...at: string[]) => folders().find((f) => f.dir === path.join(home, ...at))?.hosts;

it('names every folder that an agent reads skills from once, all below the given home', () => {
  const dirs = folders().map((f) => f.dir);
  expect(new Set(dirs).size).toBe(dirs.length);
  expect(dirs.filter((dir) => !dir.startsWith(home + path.sep))).toEqual([]);
  expect(readers('.config', 'opencode', 'skills')).toEqual(['opencode']);
  expect(readers('.agents', 'skills')).toEqual(expect.arrayContaining(['codex', 'gemini-cli', 'opencode']));
  expect(readers('.claude', 'skills')).toEqual(expect.arrayContaining(['claude-code', 'opencode']));
});

it('names first the agents that are on the computer', () => {
  fs.mkdirSync(path.join(home, '.codex'));
  expect(readers('.agents', 'skills')![0]).toBe('codex');
});
