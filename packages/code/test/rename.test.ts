import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CannotRename, rename } from '../src/rename';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'rename-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
function changed(from: string, to: string, at?: string) {
  const done = rename(root, from, to, at);
  done.write();
  return done;
}
function refused(from: string, to: string, at?: string): CannotRename {
  try {
    rename(root, from, to, at);
  } catch (error) {
    if (error instanceof CannotRename) return error;
    throw error;
  }
  throw new Error('nothing was refused');
}

const MONEY = 'export function fmt(value) {\n  return `${value} fmt`;\n}\n';

describe('a new name for something in the code', () => {
  it('reaches every file that imports it, also through another file, and nothing else', () => {
    write({
      'src/money.js': MONEY,
      'src/index.js': "export { fmt } from './money.js';\nexport * from './price.js';\n",
      'src/price.js': "import { fmt } from './money.js';\n// fmt writes money\nexport const price = (n) => fmt(n) + 'fmt';\n",
      'src/user.js': "import { fmt } from './index.js';\nimport * as money from './money.js';\nexport const user = (n) => fmt(n) + money.fmt(n);\n",
      'src/other.js': 'export const other = (fmt) => fmt + 1;\n',
      'README.md': 'Use fmt.\n',
    });
    const done = changed('fmt', 'formatMoney');
    expect(done.changed).toEqual([{ file: 'src/index.js', times: 1 }, { file: 'src/money.js', times: 1 }, { file: 'src/price.js', times: 2 }, { file: 'src/user.js', times: 3 }]);
    expect(done.at).toEqual({ file: 'src/money.js', line: 1, text: 'export function formatMoney(value) {' });
    expect(read('src/money.js')).toBe('export function formatMoney(value) {\n  return `${value} fmt`;\n}\n');
    expect(read('src/price.js')).toBe("import { formatMoney } from './money.js';\n// fmt writes money\nexport const price = (n) => formatMoney(n) + 'fmt';\n");
    expect(read('src/user.js')).toBe("import { formatMoney } from './index.js';\nimport * as money from './money.js';\nexport const user = (n) => formatMoney(n) + money.formatMoney(n);\n");
    expect(read('src/other.js')).toBe('export const other = (fmt) => fmt + 1;\n');
    expect(done.left.map(({ file, line }) => `${file}:${line}`)).toEqual(['README.md:1', 'src/money.js:2', 'src/other.js:1', 'src/other.js:1', 'src/price.js:2', 'src/price.js:3']);
  });

  it('reaches a name that is taken out of a file while the program runs', () => {
    write({
      'src/money.ts': 'export const fmt = (n: number) => `${n}`;\nexport const other = 1;\n',
      'src/index.ts': "export { fmt, other } from './money';\n",
      'src/short.ts': "export async function short(n: number) {\n  const { fmt, other } = await import('./index');\n  return { fmt, text: fmt(n + other) };\n}\n",
      'src/named.ts': "export async function named(n: number) {\n  const { fmt: write } = (await import('./index'));\n  return write(n);\n}\n",
      'src/whole.ts': "const money = await import('./index');\nexport const whole = money.fmt(1) + (await import('./index')).fmt(2);\nexport const later = import('./index').then((m) => m.fmt(3));\nexport const [both] = await Promise.all([import('./index')]);\nexport const last = both.fmt(4);\n",
      'src/else.ts': "export async function other(from: { fmt: number }) {\n  const { fmt } = from;\n  return fmt;\n}\n",
    });
    const kept = read('src/else.ts');
    const done = changed('fmt', 'print');
    expect(read('src/short.ts')).toBe("export async function short(n: number) {\n  const { print, other } = await import('./index');\n  return { fmt: print, text: print(n + other) };\n}\n");
    expect(read('src/named.ts')).toBe("export async function named(n: number) {\n  const { print: write } = (await import('./index'));\n  return write(n);\n}\n");
    expect(read('src/whole.ts')).toBe("const money = await import('./index');\nexport const whole = money.print(1) + (await import('./index')).print(2);\nexport const later = import('./index').then((m) => m.print(3));\nexport const [both] = await Promise.all([import('./index')]);\nexport const last = both.print(4);\n");
    expect(read('src/else.ts')).toBe(kept);
    expect(done.changed.map(({ file, times }) => `${file} ${times}`)).toEqual(['src/index.ts 1', 'src/money.ts 1', 'src/named.ts 1', 'src/short.ts 3', 'src/whole.ts 4']);
  });

  it('reaches the links and types of documentation comments, above a definition and inside it', () => {
    write({
      'src/money.ts': '/** Text for {@link fmt}, not fmt. */\nexport function fmt(n: number) {\n  return n;\n}\n',
      'src/user.ts': "import { fmt } from './money';\n\n/** Uses {@link fmt}. */\nexport function user() {\n  /** Again {@link fmt}. */\n  const x = fmt(1);\n  return x;\n}\n",
      'src/typed.js': "import { fmt } from './money';\n/** @param {typeof fmt} how */\nexport const typed = (how) => how(2);\n",
    });
    const done = changed('fmt', 'print');
    expect(read('src/money.ts')).toBe('/** Text for {@link print}, not fmt. */\nexport function print(n: number) {\n  return n;\n}\n');
    expect(read('src/user.ts')).toBe("import { print } from './money';\n\n/** Uses {@link print}. */\nexport function user() {\n  /** Again {@link print}. */\n  const x = print(1);\n  return x;\n}\n");
    expect(read('src/typed.js')).toBe("import { print } from './money';\n/** @param {typeof print} how */\nexport const typed = (how) => how(2);\n");
    expect(done.left).toEqual([{ file: 'src/money.ts', line: 1, text: '/** Text for {@link print}, not fmt. */' }]);
  });

  it('is not written with a small letter when it is the name of a component', () => {
    write({ 'src/box.tsx': 'export const Box = () => null;\nexport const half = 2;\n', 'src/page.tsx': "import { Box, half } from './box';\nexport const Page = () => (\n  <Box>\n    <Box size={half} />\n  </Box>\n);\n" });
    const error = refused('Box', 'box');
    expect(error.message).toBe('"box" begins with a small letter, so it cannot be the name of a component in src/page.tsx');
    expect(error.spots.map(({ line }) => line)).toEqual([3, 4, 5]);
    expect(changed('Box', 'Frame').changed).toEqual([{ file: 'src/box.tsx', times: 1 }, { file: 'src/page.tsx', times: 4 }]);
    expect(changed('half', 'part').changed).toEqual([{ file: 'src/box.tsx', times: 1 }, { file: 'src/page.tsx', times: 2 }]);
  });

  it('keeps the keys of objects and the names that others gave it', () => {
    write({ 'a.js': "export const fmt = 1;\nexport const box = { fmt, twice: fmt * 2 };\nexport { fmt as shown };\n", 'b.js': "import { fmt as f, box } from './a.js';\nexport const sum = f + box.fmt;\n" });
    const done = changed('fmt', 'money');
    expect(read('a.js')).toBe('export const money = 1;\nexport const box = { fmt: money, twice: money * 2 };\nexport { money as shown };\n');
    expect(read('b.js')).toBe("import { money as f, box } from './a.js';\nexport const sum = f + box.fmt;\n");
    expect(done.left.map(({ file, line }) => `${file}:${line}`)).toEqual(['a.js:2', 'b.js:2']);
  });

  it('works for types, for constants taken out of an object and with the paths of the project', () => {
    write({
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@lib/*": ["./lib/*"] } } }',
      'lib/types.ts': 'export interface Row { id: number }\nexport const { x: size } = { x: 1 };\n',
      'app/list.tsx': "import { type Row, size } from '@lib/types';\nexport const List = ({ rows }: { rows: Row[] }) => <p>{rows.length + size}</p>;\n",
    });
    changed('Row', 'Line');
    changed('size', 'width');
    expect(read('lib/types.ts')).toBe('export interface Line { id: number }\nexport const { x: width } = { x: 1 };\n');
    expect(read('app/list.tsx')).toBe("import { type Line, width } from '@lib/types';\nexport const List = ({ rows }: { rows: Line[] }) => <p>{rows.length + width}</p>;\n");
  });

  it('can replace a word that the language uses too, such as get, but not one that it keeps for itself', () => {
    write({ 'a.js': 'export function get(type) {\n  return type;\n}\nexport const box = { get size() { return get(1); } };\n' });
    changed('get', 'fetchOne');
    expect(read('a.js')).toBe('export function fetchOne(type) {\n  return type;\n}\nexport const box = { get size() { return fetchOne(1); } };\n');
    expect(refused('return', 'other').message).toBe('"return" is not defined at the top level of a JavaScript or TypeScript file');
    expect(refused('a.js', 'other').message).toBe('"a.js" cannot be the name of something in the code');
  });

  it('finishes what an agent has begun by hand', () => {
    write({
      'money.js': 'export function formatMoney(value) {\n  return value;\n}\n',
      'price.js': "import { formatMoney } from './money.js';\nexport const price = fmt(1);\nexport const names = { formatMoney: 1 };\n",
      'user.js': "import { fmt } from './money.js';\nexport const user = fmt(1);\n",
    });
    const done = changed('fmt', 'formatMoney');
    expect(done.changed).toEqual([{ file: 'price.js', times: 1 }, { file: 'user.js', times: 2 }]);
    expect(read('price.js')).toBe("import { formatMoney } from './money.js';\nexport const price = formatMoney(1);\nexport const names = { formatMoney: 1 };\n");
    expect(read('user.js')).toBe("import { formatMoney } from './money.js';\nexport const user = formatMoney(1);\n");
    expect(done.left).toEqual([]);
  });

  it('follows a name that is taken out of all names of a file', () => {
    write({ 'a.js': 'export const fmt = 1;\n', 'b.js': "import * as all from './a.js';\nexport function b() {\n  const { fmt } = all;\n  return fmt;\n}\n" });
    changed('fmt', 'money');
    expect(read('b.js')).toBe("import * as all from './a.js';\nexport function b() {\n  const { money } = all;\n  return money;\n}\n");
  });

  it('keeps line ends, a byte order mark and the rest of the bytes', () => {
    write({ 'a.js': '\ufeffexport const fmt = 1;\r\nexport const b = fmt;\r\n' });
    changed('fmt', 'money');
    expect(read('a.js')).toBe('\ufeffexport const money = 1;\r\nexport const b = money;\r\n');
    expect(fs.readdirSync(root)).toEqual(['a.js']);
  });
});

describe('what is refused, with nothing changed', () => {
  it('is a name that is defined twice, until one of the files is chosen', () => {
    write({ 'a.js': 'export const size = 1;\n', 'b.js': 'export const size = 2;\n', 'c.js': "import { size } from './b.js';\nexport const c = size;\n" });
    const { message, spots } = refused('size', 'width');
    expect(message).toBe('"size" is defined in 2 places; choose one with --at FILE');
    expect(spots.map(({ file }) => file)).toEqual(['a.js', 'b.js']);
    expect(changed('size', 'width', 'b.js').changed.map(({ file }) => file)).toEqual(['b.js', 'c.js']);
    expect(read('a.js')).toBe('export const size = 1;\n');
  });

  it('is a new name that the file already uses, but not one that only a comment holds', () => {
    write({ 'a.js': "export const fmt = 1;\n", 'b.js': "import { fmt } from './a.js';\nexport const f = (money) => money + fmt;\n" });
    expect(refused('fmt', 'money')).toMatchObject({ message: '"money" is already used in b.js', spots: [{ line: 2 }, { line: 2 }] });
    write({ 'b.js': "import { fmt } from './a.js';\n// money\nexport const f = fmt;\n" });
    expect(changed('fmt', 'money').changed).toHaveLength(2);
  });

  it('is what is not a definition of the project: a member, a local name, another language, nothing', () => {
    write({ 'a.js': 'export class Box { fmt() { const inner = 1; return inner; } }\n', 'b.py': 'def total():\n    return 1\n', 'c.js': "import { join } from 'node:path';\nexport const c = join('a');\n", 'd.js': 'const { taken } = globalThis;\n' });
    for (const name of ['fmt', 'inner', 'total', 'join', 'taken']) expect(refused(name, 'other')).toMatchObject({ message: `"${name}" is not defined at the top level of a JavaScript or TypeScript file`, spots: [expect.anything(), ...(['inner', 'join'].includes(name) ? [expect.anything()] : [])] });
    expect(refused('gone', 'other').message).toBe('"gone" is nowhere in the project');
  });

  it('is a name that cannot be one, and the same name', () => {
    write({ 'a.js': 'export const fmt = 1;\n' });
    for (const name of ['class', '1a', 'a b', 'a.b', '', 'a;']) expect(refused('fmt', name).message).toBe(`"${name}" cannot be the name of something in the code`);
    expect(refused('fmt', 'fmt').message).toBe('both names are the same');
  });

  it('is a file that changed after the look, and then no other file is written', () => {
    write({ 'a.js': 'export const fmt = 1;\n', 'b.js': "import { fmt } from './a.js';\nexport const b = fmt;\n" });
    const done = rename(root, 'fmt', 'money');
    fs.appendFileSync(path.join(root, 'b.js'), '\n');
    expect(() => done.write()).toThrow('b.js changed in the meantime');
    expect(read('a.js')).toBe('export const fmt = 1;\n');
  });
});
