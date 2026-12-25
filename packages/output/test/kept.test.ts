import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { keepOutput, keptOutput } from '../src/index';

let home: string;
const folder = () => path.join(home, 'cache', 'output');
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-output-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

it('gives back exactly what was kept, under one key for the same command and text', () => {
  const text = 'שורה ראשונה\r\n\u001b[31mred\u001b[0m\n';
  const key = keepOutput(home, 'npm test', text)!;
  expect(keptOutput(home, key)).toBe(text);
  expect(keepOutput(home, 'npm test', text)).toBe(key);
  expect(keepOutput(home, 'npm run test', text)).not.toBe(key);
  expect(fs.readdirSync(folder())).toHaveLength(2);
});

it('gives nothing for a key that is not one of its own', () => {
  fs.writeFileSync(path.join(home, 'secret.txt'), 'private');
  expect(keptOutput(home, '../../secret')).toBeNull();
  expect(keptOutput(home, '0123456789abcdef')).toBeNull();
});

it('does not keep more than 10 MB of one command', () => {
  expect(keepOutput(home, 'x', 'a'.repeat(10 * 1024 * 1024 + 1))).toBeNull();
  expect(fs.existsSync(folder())).toBe(false);
});

it('keeps the newest 200, and none for more than 30 days', () => {
  fs.mkdirSync(folder(), { recursive: true });
  const put = (name: string, days: number) => {
    fs.writeFileSync(path.join(folder(), name), 'x');
    const at = Date.now() / 1000 - days * 86400;
    fs.utimesSync(path.join(folder(), name), at, at);
  };
  for (let i = 0; i < 205; i++) put(`new-${i}.txt`, 1 + i / 100);
  put('old.txt', 31);
  keepOutput(home, 'x', 'y');
  const left = fs.readdirSync(folder());
  expect(left).toHaveLength(200);
  expect(left).toContain('new-0.txt');
  expect(left).not.toContain('new-204.txt');
  expect(left).not.toContain('old.txt');
});

it.skipIf(process.platform === 'win32')('is readable only by its owner', () => {
  const key = keepOutput(home, 'x', 'y')!;
  expect(fs.statSync(path.join(folder(), `${key}.txt`)).mode & 0o077).toBe(0);
});
