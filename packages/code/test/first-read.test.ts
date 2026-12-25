import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { firstRead } from '../src/first-read';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'first-read-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const code = (functions: number) => Array.from({ length: functions }, (_, i) => `export function step${i}(value: number): number {\n${`  value += ${i};\n`.repeat(12)}  return value;\n}\n`).join('\n');
const asRead = (text: string) => `<content>\n${text.split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n')}\n</content>`;
function read(file: string, text: string, more: object = {}, sent: Record<string, string> = {}) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
  return firstRead(root, { tool: 'read', input: { filePath: path.join(root, file), ...more }, output: asRead(text) }, sent);
}

it('gives the first lines and every definition with its lines instead of a large file', () => {
  const found = read('src/steps.ts', code(40))!;
  expect(found.text).toContain('\n60: ');
  expect(found.text).not.toContain('\n61: ');
  expect(found.text).toContain('first 60 of 639 lines');
  expect(found.text).toContain('\n625-639 export function step39(value: number): number\n');
  expect(found.text.length).toBeLessThan(asRead(code(40)).length * 0.6);
});

it('gives the whole file when it is read a second time', () => {
  const { sent } = read('steps.ts', code(40))!;
  expect(read('steps.ts', code(40), {}, sent)).toBeNull();
  expect(read('other.ts', code(40), {}, sent)).not.toBeNull();
});

it.each([
  ['a part of it', { offset: 200, limit: 80 }], ['its first lines', { limit: 100 }], ['the rest of it', { offset: 300 }],
])('changes nothing when the agent asks for %s', (_, more) => {
  expect(read('steps.ts', code(40), more)).toBeNull();
});

it('takes a limit that covers the file as a read of all of it', () => {
  expect(read('steps.ts', code(40), { offset: 1, limit: 2000 })).not.toBeNull();
});

it.each([
  ['a short file', 'steps.ts', code(20)], ['a document', 'notes.md', '# Notes\n'.repeat(900)], ['data', 'rows.json', `[\n${'1,\n'.repeat(900)}1]`],
  ['a file with few definitions', 'table.ts', `export const rows = [\n${"  'one',\n".repeat(900)}];\n`], ['a file with a key', 'steps.ts', `${code(40)}// sk-${'a1'.repeat(12)}\n`],
  ['a hidden file', '.cache/steps.ts', code(40)], ['a file of a package', 'node_modules/a/steps.ts', code(40)],
])('leaves %s as it is', (_, file, text) => {
  expect(read(file, text)).toBeNull();
});

it('leaves other tools, other places and other forms of output alone', () => {
  read('steps.ts', code(40));
  const call = (more: object) => firstRead(root, { tool: 'read', input: { filePath: 'steps.ts' }, output: asRead(code(40)), ...more }, {});
  expect(call({})).not.toBeNull();
  expect(call({ tool: 'bash' })).toBeNull();
  expect(call({ input: { filePath: path.join('..', path.basename(root), '..', 'steps.ts') } })).toBeNull();
  expect(call({ input: {} })).toBeNull();
  expect(call({ output: code(40) })).toBeNull();
});
