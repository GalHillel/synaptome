import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { defaultClaudeRoot } from '@synaptome/core';
import { findLocalSkills } from '@synaptome/connectors';
import { claudeCodeAdapter } from '../src/index';

const NAMES = ['CLAUDE_CONFIG_DIR', 'SYNAPTOME_CLAUDE_ROOT', 'SYNAPTOME_HOST_HOME'];
let before: (string | undefined)[];
let folder: string;
beforeEach(() => {
  before = NAMES.map((n) => process.env[n]);
  for (const n of NAMES) delete process.env[n];
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-folder-'));
  fs.mkdirSync(path.join(folder, 'skills', 'mine'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: d\n---\nx');
});
afterEach(() => {
  NAMES.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i])));
  fs.rmSync(folder, { recursive: true, force: true });
});

it('skills are found in and installed to the folder that the host was told to use', () => {
  process.env.CLAUDE_CONFIG_DIR = folder;
  expect(findLocalSkills().map((s) => s.dir)).toEqual([path.join(folder, 'skills', 'mine')]);
  const target = claudeCodeAdapter().targetFor({ id: 'a.b', name: 'b', kind: 'skill' } as any, 'real', folder);
  expect(JSON.stringify(target)).toContain(JSON.stringify(folder).slice(1, -1));
});

it('the folder of the person that every other agent uses is used for Claude Code too', () => {
  process.env.SYNAPTOME_HOST_HOME = folder;
  expect(defaultClaudeRoot()).toBe(path.join(folder, '.claude'));
  process.env.CLAUDE_CONFIG_DIR = path.resolve('elsewhere');
  expect(defaultClaudeRoot()).toBe(path.resolve('elsewhere'));
});

it('its own setting comes first, and a relative folder is not used', () => {
  process.env.CLAUDE_CONFIG_DIR = 'relative/folder';
  expect(defaultClaudeRoot()).toBe(path.join(os.homedir(), '.claude'));
  process.env.CLAUDE_CONFIG_DIR = path.resolve('elsewhere');
  process.env.SYNAPTOME_CLAUDE_ROOT = folder;
  expect(defaultClaudeRoot()).toBe(folder);
});
