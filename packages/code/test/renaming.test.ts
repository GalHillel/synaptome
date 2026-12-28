import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askedRename, begunRename } from '../src/renaming';

let root: string;
const HOME = path.join('home', 'data');
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'renaming-'));
  write({ 'src/money.js': 'export function fmt(value) {\n  return value;\n}\n\nexport const tax = 2;\n', 'src/a.js': "import { fmt } from './money.js';\nexport const a = fmt(1);\n", 'src/b.js': "import { fmt } from './money.js';\nexport const b = fmt(2);\n" });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
function edited(file: string, before: string, after: string, sent = {}) {
  const at = path.join(root, file);
  fs.writeFileSync(at, fs.readFileSync(at, 'utf8').replace(before, () => after));
  return begunRename(root, HOME, { tool: 'edit', input: { filePath: at, oldString: before, newString: after } }, sent);
}
const command = (from: string, to: string) => `this command changes every use and lists what it left: node "${path.join(HOME, 'launch.mjs')}" rename ${from} ${to} --write`;

describe('after an edit', () => {
  it('that gave a definition another name, the command that finishes it is named once', () => {
    const said = edited('src/money.js', 'function fmt(value)', 'function formatMoney(value)')!;
    expect(said.text).toBe(`fmt still stands 4 times in 2 files; ${command('fmt', 'formatMoney')}`);
    expect(begunRename(root, HOME, { tool: 'edit', input: { file_path: 'src/money.js', old_string: 'function fmt(value)', new_string: 'function formatMoney(value)' } }, said.sent)).toBeNull();
  });

  it('that did something else, nothing is said', () => {
    expect(edited('src/money.js', 'return value;', 'return value + 1;')).toBeNull();
    expect(edited('src/money.js', 'export const tax = 2;', 'export const rate = 2;')).toBeNull();
    expect(edited('src/a.js', 'const a = fmt(1);', 'const a = fmt(1);\nexport const c = 1;')).toBeNull();
    expect(edited('src/money.js', 'export function fmt(value) {\n  return value;\n}\n', '')).toBeNull();
    write({ 'src/other.js': 'export const fmt = 1;\n' });
    write({ 'src/money.js': 'export function fmt(value) {\n  return value;\n}\n' });
    expect(edited('src/money.js', 'function fmt(', 'function formatMoney(')).toBeNull();
    for (const input of [{}, { filePath: 'src/a.js' }, { filePath: '../a.js', oldString: 'a', newString: 'b' }, { filePath: 'notes.md', oldString: 'a', newString: 'b' }]) expect(begunRename(root, HOME, { tool: 'edit', input }, {})).toBeNull();
  });
});

describe('at a request', () => {
  const asked = (text: string, sent = {}) => askedRename(root, HOME, text, sent)?.text;

  it('that holds a name of the project and next to it one that is not there, the command is named, in any language', () => {
    const line = `If fmt is to become formatMoney (5 times in 3 files): ${command('fmt', 'formatMoney')}`;
    expect(asked('Rename `fmt` to `formatMoney` everywhere.')).toBe(line);
    expect(asked('שנה את השם של `fmt()` ל-`formatMoney` בכל הקבצים')).toBe(line);
    expect(asked('Rename `fmt` to formatMoney', { 'rename="fmt:formatMoney"': '1' })).toBeUndefined();
  });

  it('that holds other names, nothing is said', () => {
    expect(asked('Rename `fmt` to `tax`')).toBeUndefined();
    expect(asked('Add `newOne` and `otherOne`')).toBeUndefined();
    expect(asked('Why does `fmt` fail?')).toBeUndefined();
    expect(asked(`Use \`fmt\`. ${'x '.repeat(40)} Add \`formatMoney\`.`)).toBeUndefined();
    expect(asked('Change `tax` to `taxRate`')).toBeUndefined();
  });
});
