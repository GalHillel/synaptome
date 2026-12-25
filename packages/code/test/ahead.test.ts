import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { filesAhead } from '../src/ahead';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'ahead-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const at = (file: string) => path.join(root, file);
const ahead = (tool: string, output: string, { known, sent = {} }: { known?: string[]; sent?: Record<string, string> } = {}) => filesAhead(root, { tool, input: {}, output, known }, sent);
const given = (found: ReturnType<typeof ahead>) => Array.from(found?.text.matchAll(/<project-part file="([^"]+)"/g) ?? [], ([, file]) => file);
const SMALL = { 'src/a.js': 'export const a = 1;\n', 'src/b.js': 'export const b = 2;\n' };

it('gives the small files of a short list with the list', () => {
  write(SMALL);
  const found = ahead('glob', `${at('src/a.js')}\n${at('src/b.js')}`)!;
  expect(given(found)).toEqual(['src/a.js', 'src/b.js']);
  expect(found.text).toContain('lines="1-1">\nexport const a = 1;\n</project-part>');
  expect(given(ahead('glob', 'src/a.js\nsrc/missing.js'))).toEqual(['src/a.js']);
});

it('gives the files in which a text was found', () => {
  write(SMALL);
  expect(given(ahead('grep', `Found 2 matches\n${at('src/a.js')}:\n  Line 1: export const a = 1;\n\n${at('src/b.js')}:\n  Line 1: export const b = 2;\n`))).toEqual(['src/a.js', 'src/b.js']);
});

it('leaves out what the agent has read or received, until it changes', () => {
  write(SMALL);
  const list = `${at('src/a.js')}\n${at('src/b.js')}`;
  expect(given(ahead('glob', list, { known: [at('src/a.js')] }))).toEqual(['src/b.js']);
  const { sent } = ahead('glob', list)!;
  expect(ahead('glob', list, { sent })).toBeNull();
  write({ 'src/b.js': 'export const b = 3;\n' });
  expect(given(ahead('glob', list, { sent }))).toEqual(['src/b.js']);
});

it('gives nothing when the files do not fit together, and leaves out one that is large by itself', () => {
  write({ 'one.md': 'x'.repeat(3500), 'two.md': 'y'.repeat(3500), 'large.md': 'z'.repeat(4001) });
  expect(ahead('glob', 'one.md\ntwo.md')).toBeNull();
  expect(given(ahead('glob', 'one.md\nlarge.md'))).toEqual(['one.md']);
  const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`m/${i}.js`, '1;\n']));
  write(many);
  expect(ahead('glob', Object.keys(many).join('\n'))).toBeNull();
});

it('never gives a file that is hidden, ignored, secret, binary, empty or outside', () => {
  write({
    ...SMALL, '.env': 'A=1\n', '.gitignore': 'private.txt\n', 'private.txt': 'x\n', 'keys.js': `const k = 'sk-${'a1'.repeat(12)}';\n`,
    'data.bin': 'a\0b', 'empty.js': '', 'node_modules/m/index.js': '1;\n',
  });
  const outside = path.join(path.dirname(root), `${path.basename(root)}.txt`);
  fs.writeFileSync(outside, 'outside\n');
  try {
    expect(given(ahead('glob', [at('.env'), 'private.txt', 'keys.js', 'data.bin', 'empty.js', 'node_modules/m/index.js', outside, 'src', 'src/a.js'].join('\n')))).toEqual(['src/a.js']);
  } finally {
    fs.rmSync(outside);
  }
});

it('says nothing beside other tools and empty results', () => {
  write(SMALL);
  expect(ahead('read', 'src/a.js')).toBeNull();
  expect(ahead('bash', 'src/a.js')).toBeNull();
  expect(ahead('glob', 'No files found')).toBeNull();
  expect(ahead('glob', '')).toBeNull();
});
