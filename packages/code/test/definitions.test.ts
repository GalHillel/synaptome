import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { definitionsIn, languageOf } from '../src/index';

const folder = path.join(import.meta.dirname, 'samples');
const expected = fs.readFileSync(path.join(folder, 'expected.txt'), 'utf8').replaceAll('\r\n', '\n').split(/\n(?=\S)/).map((part) => part.trimEnd().split('\n'));
const found = (text: string, language = 'javascript') => definitionsIn(text, language).map((d) => `${d.kind} ${d.name} ${d.start}-${d.end}`);

describe('the definitions of a file', () => {
  it.each(expected)('are those a person marked in %s', (file, ...lines) => {
    const definitions = definitionsIn(fs.readFileSync(path.join(folder, `${file}.txt`), 'utf8'), languageOf(file)!);
    expect(definitions.map((d) => `${'  '.repeat(d.depth + 1)}${d.kind} ${d.name} ${d.start}-${d.end}`)).toEqual(lines);
  });

  it('are the same with Windows line ends and a byte order mark', () => {
    const text = fs.readFileSync(path.join(folder, 'api.ts.txt'), 'utf8').replaceAll('\r\n', '\n');
    const lines = (definitions: ReturnType<typeof definitionsIn>) => definitions.map((d) => `${d.name} ${d.start}-${d.end} ${d.signature}`);
    expect(lines(definitionsIn(`\uFEFF${text.replaceAll('\n', '\r\n')}`, 'javascript'))).toEqual(lines(definitionsIn(text, 'javascript')));
  });

  it('end where a string, a comment, a pattern or a nested template ends, whatever they hold', () => {
    expect(found('const a = `{ ${b ? `}${"{"}` : /[/}]{2}/} `;\nfunction b() {\n  // }\n  return "\\"}";\n}\nconst c = 1;')).toEqual(['constant a 1-1', 'function b 2-5', 'constant c 6-6']);
    expect(found('const css = `\nclass Fake {\n`;\nclass Real {}')).toEqual(['constant css 1-3', 'class Real 4-4']);
    expect(found("const page = () => (\n  <p>don't {name}</p>\n);\nconst next = 1;")).toEqual(['constant page 1-3', 'constant next 4-4']);
    expect(found('#\n#\n\nrun() {\n  :\n}\n', 'shell')).toEqual(['function run 4-6']);
  });

  it('carry a signature on one line that ends before the body and is never long', () => {
    const [wide, long] = definitionsIn(`export async function find(\n  name: string,\n): Promise<{ id: string }> {\n  return x;\n}\nfunction many(${'argument, '.repeat(80)}) {}`, 'javascript');
    expect(wide).toMatchObject({ signature: 'export async function find( name: string, ): Promise<{ id: string }>', exported: true });
    expect([...long.signature]).toHaveLength(160);
    expect(long).toMatchObject({ exported: false });
  });

  it('end at the line that closes them when the brackets inside do not match', () => {
    expect(found('a() {\n  case "$1" in\n    x) b ;;\n    {) c ;;\n  esac\n}\nd() { :; }\n', 'shell')).toEqual(['function a 1-6', 'function d 7-7']);
    expect(found('int a() {\n#if X\n  if (b) {\n#else\n  if (c) {\n#endif\n  }\n}\nint d() {\n}\n', 'c')).toEqual(['function a 1-8', 'function d 9-10']);
    expect(found('function a() {\n  b(]);\n}\nfunction c() {}')).toEqual(['function a 1-3', 'function c 4-4']);
  });

  it('do not end early or late when a file is cut or broken', () => {
    expect(found('function a() {\n  if (x) {\n')).toEqual(['function a 1-3']);
    expect(found('class A {\n  b() {}\n}}\nfunction c() {}')).toEqual(['class A 1-3', 'method b 2-2', 'function c 4-4']);
    expect(found('const text = `never closed\nfunction a() {}')).toEqual(['constant text 1-2']);
    expect(found('')).toEqual([]);
  });

  it.each([
    ['classes that never end', 'class a {\n'.repeat(20_000), 'javascript'],
    ['statements that never end', 'create table a (\n'.repeat(20_000), 'sql'],
    ['one line without a break', `function a(${'b '.repeat(200_000)}`, 'javascript'],
    ['open strings', '"\n'.repeat(100_000), 'javascript'],
    ['spaces after a word', `public ${' '.repeat(900)}\n`.repeat(400), 'java'],
    ['words before a bracket', `${'a b, '.repeat(190)}\n`.repeat(400), 'csharp'],
  ])('are found in a bounded time in a file with %s', (_, text, language) => {
    const started = performance.now();
    definitionsIn(text, language);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
