import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'synaptome.mjs');
let folder: string;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-rename-'));
  fs.writeFileSync(path.join(folder, 'money.js'), 'export const fmt = (n) => n;\n');
  fs.writeFileSync(path.join(folder, 'user.js'), "import { fmt } from './money.js';\nexport const user = fmt(1);\n");
  fs.writeFileSync(path.join(folder, 'notes.md'), 'Use fmt.\n');
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

function renamed(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, '--home', path.join(folder, '.data'), 'rename', ...args], { encoding: 'utf8', cwd: folder });
  return { status, stdout, stderr };
}
const user = () => fs.readFileSync(path.join(folder, 'user.js'), 'utf8');

it('shows first, writes when asked, and says what it left', () => {
  const before = user();
  const looked = renamed('fmt', 'formatMoney');
  expect(looked).toMatchObject({ status: 0, stdout: 'fmt would become formatMoney, 3 times in 2 files:\n  money.js 1\n  user.js 2\nfmt stays in 1 place, such as comments, texts, documents, keys and other things of that name. Change those that are meant:\n  notes.md:1 Use fmt.\nNothing was written. Add --write to do it.\n' });
  expect(user()).toBe(before);
  expect(renamed('fmt', 'formatMoney', '--write').stdout).toContain('fmt is now formatMoney, 3 times in 2 files:');
  expect(user()).toBe("import { formatMoney } from './money.js';\nexport const user = formatMoney(1);\n");
});

it('says why nothing can be done, and where the name stands', () => {
  const refused = renamed('gone', 'other', '--write');
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain('"gone" is nowhere in the project');
  fs.writeFileSync(path.join(folder, 'other.js'), 'export const fmt = 2;\n');
  expect(renamed('fmt', 'money').stderr).toMatch(/defined in 2 places; choose one with --at FILE[^]*money\.js:1[^]*other\.js:1/);
  expect(renamed('fmt', 'money', '--at', 'other.js').stdout).toContain('1 time in 1 file:');
});
