import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodeIndex } from '../src/index';
import { type Lookup, besideSearch, scanned } from '../src/request';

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
const rows = (found: ReturnType<typeof beside>) => found?.text.split('\n').slice(2, -1) ?? [];

describe('definitions beside a search', () => {
  it('stand in the order: same name, other case, starts with it, holds it; code before tests', () => {
    write({ ...PROJECT, 'src/upper.ts': 'export function PARSECONFIG() {}\n' });
    const found = beside('grep', { pattern: 'parseConfig' })!;
    expect(rows(found)).toEqual(['src/config.ts:2-4 export function parseConfig(text: string)', 'test/config.test.ts:1-1 function parseConfig()', 'src/upper.ts:1-1 export function PARSECONFIG()', 'src/old/config.ts:1-1 export const parseConfigKey', 'src/old/config.ts:2-2 export function reparseConfig()']);
    expect(found.text).toContain('definitions="parseConfig" shown="5 of 5"');
  });

  it('are the same from the index of a large project', async () => {
    write(PROJECT);
    const index = new CodeIndex(path.join(root, '.cache', 'code.db'), root);
    try {
      await index.update(Object.keys(PROJECT));
      const fromIndex = () => beside('grep', { pattern: 'parseConfig' }, LONG, () => index);
      expect(fromIndex()).toEqual(beside('grep', { pattern: 'parseConfig' }));
      write({ 'src/config.ts': 'export function other() {}\n' });
      fs.rmSync(path.join(root, 'test/config.test.ts'));
      expect(rows(fromIndex()).map((row) => row.split(':')[0])).toEqual(['src/old/config.ts', 'src/old/config.ts']);
    } finally {
      index.close();
    }
  });

  it.for([
    ['grep', { pattern: String.raw`function\s+parseConfig\b` }], ['grep', { pattern: 'retry|parseConfig\\(' }], ['Grep', { pattern: 'parseConfig', path: 'src' }],
    ['bash', { command: 'cd src && grep -rn --include="*.ts" -A 3 "parseConfig" .' }], ['bash', { command: 'rg -t ts parseConfig src | head -20' }], ['bash', { command: 'git grep -n parseConfig' }],
    ['bash', { command: "grep -e 'parseConfig' src" }], ['PowerShell', { command: 'Select-String -Path src/*.ts -Pattern parseConfig' }],
  ] as [string, object][])('are found for %s %o', ([tool, input]) => {
    write(PROJECT);
    expect(rows(beside(tool, input))[0]).toBe('src/config.ts:2-4 export function parseConfig(text: string)');
  });

  it.for([
    ['bash', { command: 'npm test 2>&1 | grep parseConfig' }], ['bash', { command: 'echo parseConfig' }], ['grep', { pattern: 'abc' }], ['grep', { pattern: '^\\s*$' }], ['grep', { pattern: 'return function' }],
    ['grep', { pattern: 'parseConfig', path: '..' }], ['grep', { pattern: 'nothingLikeThis' }], ['read', { filePath: 'parseConfig' }], ['grep', {}], ['bash', { command: 'grep' }],
  ] as [string, object][])('are not added for %s %o', ([tool, input]) => {
    write(PROJECT);
    expect(beside(tool, input)).toBeNull();
  });

  it('are left out when the short result already shows them', () => {
    write(PROJECT);
    const output = 'Found 1 matches\nsrc/config.ts:\n  Line 2: export function parseConfig(text: string) {';
    expect(rows(beside('grep', { pattern: 'parseConfig' }, output)).join()).not.toContain('src/config.ts:2-4');
    expect(beside('grep', { pattern: 'parseConfig(text' }, output)?.text).toContain('test/config.test.ts');
  });

  it('are given once, and never with a value that may be a key', () => {
    write({ ...PROJECT, 'src/key.ts': "export function parseConfigWith(key = 'sk-abcdefghijklmnop1234') {}\n" });
    const found = beside('grep', { pattern: 'parseConfig' })!;
    expect(found.text).not.toMatch(/sesame|sk-abc/);
    expect(beside('grep', { pattern: 'parseConfig' }, LONG, undefined, found.sent)).toBeNull();
  });

  it('are at most five in little room', () => {
    write(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/${i}.ts`, `export function parseConfig(${'wide: string, '.repeat(20)}) {}\n`])));
    const found = beside('grep', { pattern: 'parseConfig' })!;
    expect(rows(found)).toHaveLength(5);
    expect(found.text).toContain('shown="5 of 12"');
    expect(found.text.length).toBeLessThan(1700);
  });
});

describe('a search for files that found nothing', () => {
  it.for([['glob', { pattern: 'store', path: 'src' }], ['glob', { pattern: '', path: '' }], ['glob', { pattern: '**/*.sql' }], ['bash', { command: "find . -name '*.sql'" }]] as [string, object][])('brings the files that are there: %s %o', ([tool, input]) => {
    write(PROJECT);
    expect(beside(tool, input, 'No files found')!.text).toContain('src/config.ts\n');
  });

  it('brings nothing when it found something, in a folder that is not there, or when the name is defined elsewhere', () => {
    write(PROJECT);
    expect(beside('glob', { pattern: '**/*.ts' }, 'src/config.ts')).toBeNull();
    expect(beside('glob', { pattern: '*.sql', path: 'gone' }, 'No files found')).toBeNull();
    expect(rows(beside('glob', { pattern: '**/parseConfig.ts' }, 'No files found'))[0]).toContain('src/config.ts:2-4');
  });
});
