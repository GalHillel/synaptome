import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { isKnownLarge, noteLarge } from '../src/large';

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'large-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

it('remembers for an hour that a project is too large for one step, and for no other step or project', () => {
  const project = path.join(home, 'work');
  expect(isKnownLarge(home, project, 'whole')).toBe(false);
  noteLarge(home, project, 'whole');
  expect(isKnownLarge(home, project, 'whole')).toBe(true);
  expect(isKnownLarge(home, project, 'capsules')).toBe(false);
  expect(isKnownLarge(home, `${project}2`, 'whole')).toBe(false);
  const notes = path.join(home, 'cache', 'large');
  const [note] = fs.readdirSync(notes);
  const longAgo = new Date(Date.now() - 61 * 60_000);
  fs.utimesSync(path.join(notes, note!), longAgo, longAgo);
  expect(isKnownLarge(home, project, 'whole')).toBe(false);
  noteLarge(home, `${project}2`, 'whole');
  expect(fs.readdirSync(notes)).not.toContain(note);
});
