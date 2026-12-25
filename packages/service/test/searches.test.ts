import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { isBroken, mendSearch } = await import(pathToFileURL(path.join(import.meta.dirname, '../plugin/searches.js')).href);
let project: string;
beforeEach(() => {
  project = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'searches-')), 'work');
  fs.mkdirSync(path.join(project, 'src', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'lib', 'money.js'), '');
  fs.writeFileSync(path.join(project, 'top.js'), '');
  fs.writeFileSync(path.join(path.dirname(project), 'outside.js'), '');
  vi.stubEnv('SYNAPTOME_SEARCH', 'mended');
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(path.dirname(project), { recursive: true, force: true });
});
const mended = (tool: string, args: object) => {
  const asked = { ...args };
  mendSearch(tool, asked, project);
  return asked;
};
const at = (...names: string[]) => path.join(project, ...names);

describe('a search for files', () => {
  it.each<[object, () => object]>([
    [{ pattern: '.' }, () => ({ pattern: '**/*', path: project })],
    [{ pattern: 'src' }, () => ({ pattern: '**/*', path: at('src') })],
    [{ pattern: 'lib/', path: 'src' }, () => ({ pattern: '**/*', path: at('src', 'lib') })],
    [{ pattern: 'src/lib', path: 'src/lib' }, () => ({ pattern: '**/*', path: at('src', 'lib') })],
    [{ pattern: 'src/lib/money.js', path: '/' }, () => ({ pattern: 'money.js', path: at('src', 'lib') })],
    [{ pattern: 'src/lib/money' }, () => ({ pattern: 'money.*', path: at('src', 'lib') })],
  ])('that names a folder or a path is asked in a form that finds it: %o', (args, expected) => {
    expect(mended('glob', args)).toEqual(expected());
  });

  it.each([
    [{ pattern: '' }], [{ pattern: '', path: '/' }], [{ pattern: 'src', path: '/' }], [{ pattern: 'src/other' }], [{ pattern: '**/*.js' }], [{ pattern: 'src/{a,b}' }], [{ pattern: 'money.js' }], [{ pattern: 'top.js', path: '/' }], [{ pattern: 'src/lib/money.js' }], [{ pattern: 'fmt(' }],
    [{ pattern: 'missing.js' }], [{ pattern: '../outside.js' }], [{ pattern: '..' }], [{ pattern: '', path: '..' }], [{ pattern: 3 }], [{}],
  ])('stays as it is: %o', (args) => {
    expect(mended('glob', args)).toEqual(args);
  });
});

describe('a search in files', () => {
  it.each([['box(', 'box\\('], ['import { fmt }', 'import \\{ fmt \\}'], ['fmt\\(a(', 'fmt\\(a\\('], ['a)', 'a\\)'], ['*.js', '\\*\\.js'], ['list[', 'list\\[']])(
    'with the broken pattern %s looks for the same text', (pattern, expected) => {
      expect(mended('grep', { pattern, path: 'src' })).toEqual({ pattern: expected, path: 'src' });
    });

  it.each([
    'box\\(', '(a|b)+', '[(]', '[]a]', '[^]a]+', 'a{2}', 'a{2,}', 'x{ 1 }', '\\p{L}+', '\\x{41}', '(?i)a', '(?:a)?', 'a}', '^\\s*$', '[[:alpha:](]', 'a||b', '(?x) a ( b', '\\bbox(', '',
  ])('keeps the pattern %s', (pattern) => {
    expect(mended('grep', { pattern })).toEqual({ pattern });
  });

  it('knows an unfinished class, and leaves alone what the search program may accept', () => {
    expect(['[a', '[a\\]', '[[:alpha:]', 'a\\', ')(', 'a)|(b'].map(isBroken)).toEqual([true, true, true, false, false, false]);
  });
});

it('changes nothing until it is asked to, and never another tool', () => {
  expect(mended('read', { pattern: 'src' })).toEqual({ pattern: 'src' });
  expect(() => mendSearch('grep', undefined, project)).not.toThrow();
  vi.stubEnv('SYNAPTOME_SEARCH', '');
  expect(mended('glob', { pattern: 'src' })).toEqual({ pattern: 'src' });
});
