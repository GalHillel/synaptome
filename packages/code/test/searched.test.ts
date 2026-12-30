import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodeIndex } from '../src/index';
import type { Lookup } from '../src/named';
import { scanned } from '../src/scan';
import { besideCall } from '../src/request';
import { besideSearch } from '../src/searched';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'searched-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const PROJECT = {
  'src/config.ts': 'export interface Config { a: string }\nexport function parseConfig(text: string) {\n  return text;\n}\n',
  'src/old/config.ts': "export const parseConfigKey = 'open sesame';\nexport function reparseConfig() {}\n",
  'test/config.test.ts': 'function parseConfig() {}\n',
  'src/retry.ts': 'export function retry() {}\n',
};
const LONG = Array.from({ length: 30 }, (_, i) => `src/x${i}.ts:1: uses parseConfig`).join('\n');
const beside = (tool: string, input: object, output = LONG, lookup: () => Lookup | null = () => scanned(root), sent = {}) => besideSearch(root, { tool, input: input as Record<string, unknown>, output }, { sent, lookup });
const rows = (found: Awaited<ReturnType<typeof beside>>) => found?.text.split('\n').slice(2, -1) ?? [];

describe('a text that was looked for among the names of files', () => {
  const NONE = 'No files found';
  const FILES = { 'src/money.js': 'export const fmt = (n) => n;\n', 'src/user.js': "import { fmt } from './money.js';\nshow(fmt(3));\n", 'docs/money.md': 'Use fmt(value).\n' };

  it('comes back with the lines that hold it', async () => {
    write(FILES);
    const found = (await beside('glob', { pattern: 'fmt(' }, NONE))!;
    expect(rows(found)).toEqual(['docs/money.md:1: Use fmt(value).', 'src/user.js:2: show(fmt(3));']);
    expect(found.text).toContain('lines-with="fmt(" shown="2 of 2"');
    expect(rows(await beside('glob', { pattern: 'fmt', path: 'src' }, NONE))).toHaveLength(3);
    expect(await beside('glob', { pattern: 'fmt(', path: '/' }, NONE)).toEqual(found);
    expect(await beside('glob', { pattern: 'fmt(' }, NONE, undefined, found.sent)).toBeNull();
  });

  it.for([['*.fmt'], ['settings.py'], ['x'], ['nowhere at all']])('is not taken for a text when it is %s', async ([pattern]) => {
    write({ ...FILES, 'docs/names.md': 'settings.py and *.fmt and x\n' });
    expect((await beside('glob', { pattern }, NONE))?.text ?? '').not.toContain('lines-with');
  });

  it('shows eight short lines at most, and nothing hidden, ignored, secret or outside', async () => {
    write({
      'many.txt': 'needle '.repeat(100) + '\n' + 'a needle\n'.repeat(20), '.hidden/a.txt': 'needle hidden\n', '.gitignore': 'left.txt\n', 'left.txt': 'needle left\n',
      'keys.txt': 'needle sk-abcdefghijklmnop1234\n',
    });
    const found = (await beside('glob', { pattern: 'needle' }, NONE))!;
    expect(rows(found)).toHaveLength(8);
    expect(Math.max(...rows(found).map((row) => row.length))).toBe(180);
    expect(found.text).toContain('shown="8 of 21"');
    expect(found.text).not.toMatch(/hidden|left\.txt|sk-/);
    expect(await beside('glob', { pattern: 'needle', path: '..' }, NONE)).toBeNull();
    expect((await beside('glob', { pattern: 'needle' }, '/work/needle'))?.text ?? '').not.toContain('lines-with');
  });
});

it('counts the lines of a text only where it can read every file, so in a folder of a large project but not in all of it', async () => {
  const home = path.join(root, '.home');
  const search = async (folder?: string) => (await besideCall(root, { tool: 'glob', input: { pattern: 'fmt(', path: folder }, output: 'No files found' }, {}, { home, inSearch: true }))?.text ?? '';
  write({ 'a/money.js': 'fmt(1);\n', ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`many/f${i}.js`, 'fmt(2);\n'])) });
  expect(await search()).not.toContain('lines-with');
  expect(await search('a')).toContain('shown="1 of 1"');
  write({ 'b/long.txt': 'x'.repeat(2 * 1024 * 1024), 'b/money.js': 'fmt(1);\n' });
  expect(await search('b')).not.toContain('lines-with');
});

it('does not walk a project with too many files again in the next hour', async () => {
  const home = path.join(root, '.home');
  const search = () => besideCall(root, { tool: 'grep', input: { pattern: 'parseConfig' }, output: LONG }, {}, { home, inSearch: true });
  write({ ...PROJECT, ...Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`many/f${i}.ts`, ''])) });
  expect(await search()).toBeNull();
  fs.rmSync(path.join(root, 'many'), { recursive: true });
  expect(await search()).toBeNull();
  fs.rmSync(path.join(home, 'cache', 'large'), { recursive: true });
  expect((await search())?.text).toContain('src/config.ts:2-4');
});

describe('definitions beside a search', () => {
  it('stand in the order: same name, other case, starts with it, holds it; code before tests', async () => {
    write({ ...PROJECT, 'src/upper.ts': 'export function PARSECONFIG() {}\n' });
    const found = (await beside('grep', { pattern: 'parseConfig' }))!;
    expect(rows(found)).toEqual(['src/config.ts:2-4 export function parseConfig(text: string)', 'test/config.test.ts:1-1 function parseConfig()', 'src/upper.ts:1-1 export function PARSECONFIG()', 'src/old/config.ts:1-1 export const parseConfigKey', 'src/old/config.ts:2-2 export function reparseConfig()']);
    expect(found.text).toContain('definitions="parseConfig" shown="5 of 5"');
  });

  it('are the same from the index of a large project', async () => {
    write(PROJECT);
    const index = new CodeIndex(path.join(root, '.cache', 'code.db'), root);
    try {
      await index.update(Object.keys(PROJECT));
      const fromIndex = () => beside('grep', { pattern: 'parseConfig' }, LONG, () => index);
      expect(await fromIndex()).toEqual(await beside('grep', { pattern: 'parseConfig' }));
      write({ 'src/config.ts': 'export function other() {}\n' });
      fs.rmSync(path.join(root, 'test/config.test.ts'));
      expect(rows(await fromIndex()).map((row) => row.split(':')[0])).toEqual(['src/old/config.ts', 'src/old/config.ts']);
    } finally {
      index.close();
    }
  });

  it.for([
    ['grep', { pattern: String.raw`function\s+parseConfig\b` }], ['grep', { pattern: 'retry|parseConfig\\(' }], ['Grep', { pattern: 'parseConfig', path: 'src' }],
    ['bash', { command: 'cd src && grep -rn --include="*.ts" -A 3 "parseConfig" .' }], ['bash', { command: 'rg -t ts parseConfig src | head -20' }], ['bash', { command: 'git grep -n parseConfig' }],
    ['bash', { command: "grep -e 'parseConfig' src" }], ['PowerShell', { command: 'Select-String -Path src/*.ts -Pattern parseConfig' }],
  ] as [string, object][])('are found for %s %o', async ([tool, input]) => {
    write(PROJECT);
    expect(rows(await beside(tool, input))[0]).toBe('src/config.ts:2-4 export function parseConfig(text: string)');
  });

  it.for([
    ['bash', { command: 'npm test 2>&1 | grep parseConfig' }], ['bash', { command: 'echo parseConfig' }], ['grep', { pattern: 'abc' }], ['grep', { pattern: '^\\s*$' }], ['grep', { pattern: 'return function' }],
    ['grep', { pattern: 'parseConfig', path: '..' }], ['grep', { pattern: 'nothingLikeThis' }], ['read', { filePath: 'parseConfig' }], ['grep', {}], ['bash', { command: 'grep' }],
  ] as [string, object][])('are not added for %s %o', async ([tool, input]) => {
    write(PROJECT);
    expect(await beside(tool, input)).toBeNull();
  });

  it('are left out when the short result already shows them', async () => {
    write(PROJECT);
    const output = 'Found 1 matches\nsrc/config.ts:\n  Line 2: export function parseConfig(text: string) {';
    expect(rows(await beside('grep', { pattern: 'parseConfig' }, output)).join()).not.toContain('src/config.ts:2-4');
    expect((await beside('grep', { pattern: 'parseConfig(text' }, output))?.text).toContain('test/config.test.ts');
  });

  it('are given once, and never with a value that may be a key', async () => {
    write({ ...PROJECT, 'src/key.ts': "export function parseConfigWith(key = 'sk-abcdefghijklmnop1234') {}\n" });
    const found = (await beside('grep', { pattern: 'parseConfig' }))!;
    expect(found.text).not.toMatch(/sesame|sk-abc/);
    expect(await beside('grep', { pattern: 'parseConfig' }, LONG, undefined, found.sent)).toBeNull();
  });

  it('are at most five in little room', async () => {
    write(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/${i}.ts`, `export function parseConfig(${'wide: string, '.repeat(20)}) {}\n`])));
    const found = (await beside('grep', { pattern: 'parseConfig' }))!;
    expect(rows(found)).toHaveLength(5);
    expect(found.text).toContain('shown="5 of 12"');
    expect(found.text.length).toBeLessThan(1700);
  });
});

describe('a search for files that found nothing', () => {
  it.for([['glob', { pattern: 'store', path: 'src' }], ['glob', { pattern: '', path: '' }], ['glob', { pattern: '**/*.sql' }], ['bash', { command: "find . -name '*.sql'" }]] as [string, object][])('brings the files that are there: %s %o', async ([tool, input]) => {
    write(PROJECT);
    expect((await beside(tool, input, 'No files found'))!.text).toContain('src/config.ts\n');
  });

  it('brings nothing when it found something, in a folder that is not there, or when the name is defined elsewhere', async () => {
    write(PROJECT);
    expect(await beside('glob', { pattern: '**/*.ts' }, 'src/config.ts')).toBeNull();
    expect(await beside('glob', { pattern: '*.sql', path: 'gone' }, 'No files found')).toBeNull();
    expect(rows(await beside('glob', { pattern: '**/parseConfig.ts' }, 'No files found'))[0]).toContain('src/config.ts:2-4');
  });
});
