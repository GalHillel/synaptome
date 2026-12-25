import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodeIndex } from '../src/index';

let folder: string;
let root: string;
let db: string;
let index: CodeIndex | undefined;
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'code-index-'));
  root = path.join(folder, 'project');
  db = path.join(folder, 'cache', 'code.db');
  fs.mkdirSync(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  index?.close();
  index = undefined;
  fs.rmSync(folder, { recursive: true, force: true });
});

const PROJECT = {
  'src/http/retry.ts': 'export function retryRequest(times: number) {\n  return times;\n}\n',
  'src/user/login.ts': "import { retryRequest } from '../http/retry';\n\nexport class LoginForm {\n  submit() {\n    return retryRequest(3);\n  }\n}\n",
  'test/login.test.ts': "it('logs in with the login form', () => {\n  new LoginForm().submit();\n});\nfunction LoginForm() {}\n",
  'docs/login.md': 'The login form sends the request when the network is slow.\n',
  'data.json': '{"form": "login"}',
};
type Files = Record<string, string | Buffer>;
function write(files: Files): string[] {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return Object.keys(files);
}
async function indexed(files: Files = PROJECT) {
  index = new CodeIndex(db, root);
  await index.update(write(files));
  return index;
}

describe('the index of a project', () => {
  it('finds a definition by its name, code before tests, and shows the outline of a file', async () => {
    const code = await indexed();
    expect(code.define('loginform').map((d) => [d.path, d.kind, d.start, d.end, d.signature])).toEqual([['src/user/login.ts', 'class', 3, 7, 'export class LoginForm'], ['test/login.test.ts', 'function', 4, 4, 'function LoginForm()']]);
    expect(code.outline('src/user/login.ts').map((d) => [d.name, d.depth, d.exported])).toEqual([['LoginForm', 0, true], ['submit', 1, true]]);
    expect(code.define('missing')).toEqual([]);
    expect(code.outline('missing.ts')).toEqual([]);
  });

  it('puts the file that defines before those that use, describe or test', async () => {
    const code = await indexed();
    expect(code.search('the login form').map((f) => f.path)[0]).toBe('src/user/login.ts');
    expect(code.search('retryRequest')[0]).toMatchObject({ path: 'src/http/retry.ts', name: 'retryRequest', start: 1 });
    expect(code.search('why does LoginForm call it again')[0]).toMatchObject({ path: 'src/user/login.ts', start: 3 });
    expect(code.search('test of the login form')[0].path).toBe('test/login.test.ts');
    expect(code.search('request', 1)).toHaveLength(1);
  });

  it('finds nothing for words that are nowhere, and takes any text as words', async () => {
    const code = await indexed();
    expect(code.search('zebra')).toEqual([]);
    for (const text of ['', '"', 'a" OR "b', 'body : login', 'login*', 'NEAR(login form)', '-- ; {}', 'NOT']) expect(() => code.search(text), text).not.toThrow();
    expect(code.search('login" OR "zebra').length).toBeGreaterThan(0);
  });

  it('reads again only what changed, and forgets what is gone', async () => {
    const code = await indexed();
    const files = Object.keys(PROJECT);
    const old = new Date(Date.now() - 60_000);
    for (const file of files) fs.utimesSync(path.join(root, file), old, old);
    expect(await code.update(files)).toEqual({ read: 0, gone: 0 });
    write({ 'src/http/retry.ts': 'export function askTwice() {}\n' });
    expect(await code.update(files)).toEqual({ read: 1, gone: 0 });
    expect([code.define('retryRequest').length, code.define('askTwice').length]).toEqual([0, 1]);
    fs.rmSync(path.join(root, 'src/http/retry.ts'));
    expect(await code.update(files)).toEqual({ read: 1, gone: 0 });
    expect(code.search('askTwice')).toEqual([]);
    expect(await code.update(['data.json'])).toEqual({ read: 0, gone: 3 });
    expect(code.search('login').map((f) => f.path)).toEqual(['data.json']);
  });

  it('sees a change of one file, also one that keeps the size and the time', async () => {
    const code = await indexed();
    const file = 'src/http/retry.ts';
    const { mtime } = fs.statSync(path.join(root, file));
    write({ [file]: PROJECT[file].replace('retryRequest', 'retryReqwest') });
    fs.utimesSync(path.join(root, file), mtime, mtime);
    expect(code.updateOne(file)).toBe(true);
    expect(code.define('retryReqwest')).toHaveLength(1);
    expect(code.updateOne(file)).toBe(false);
    fs.rmSync(path.join(root, file));
    expect([code.updateOne(file), code.updateOne(file)]).toEqual([true, false]);
    expect(code.define('retryReqwest')).toEqual([]);
  });

  it('leaves out what is not text and what is very large', async () => {
    const code = await indexed({ 'a.ts': Buffer.from([0x66, 0x00, 0x6f]), 'b.ts': `function wide() {}\n${'//x\n'.repeat(140_000)}`, 'c.ts': 'function fine() {}' });
    expect([code.define('wide').length, code.define('fine').length]).toEqual([0, 1]);
  });

  it('lets others run after every step of a build, and answers them from what it has read', async () => {
    const files = write(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`src/f${i}.ts`, `export function made${i}() {\n  call(one, two);\n}\n`])));
    index = new CodeIndex(db, root);
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 25));
    const known: number[] = [];
    let isBuilding = true;
    const answer = () => {
      known.push(files.filter((_, i) => index!.define(`made${i}`).length).length);
      if (isBuilding) setImmediate(answer);
    };
    setImmediate(answer);
    expect(await index.update(files)).toEqual({ read: 50, gone: 0 });
    isBuilding = false;
    expect(known.length).toBeGreaterThanOrEqual(20);
    expect(known).toEqual(known.toSorted((x, y) => x - y));
    expect(known.some((n) => n > 0 && n < 50)).toBe(true);
    expect(index.search('made1 call')[0].path).toBe('src/f1.ts');
  });

  it('takes a change of one file in the middle of an update of all', async () => {
    const files = write(Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`src/f${i}.ts`, `export function made${i}() {\n${'  call(one, two);\n'.repeat(60)}}\n`])));
    index = new CodeIndex(db, root);
    const building = index.update(files);
    write({ 'src/f0.ts': 'export function first() {}', 'src/f299.ts': 'export function last() {}' });
    expect([index.updateOne('src/f0.ts'), index.updateOne('src/f299.ts')]).toEqual([true, true]);
    await building;
    expect(['first', 'last', 'made0', 'made299'].map((name) => index!.define(name).length)).toEqual([1, 1, 0, 0]);
    write({ 'src/f299.ts': 'export function lastAgain() {}' });
    fs.rmSync(path.join(root, 'src/f0.ts'));
    const again = index.update(files.slice(1));
    index.updateOne('src/f0.ts');
    await again;
    expect(['first', 'last', 'lastAgain'].map((name) => index!.define(name).length)).toEqual([0, 0, 1]);
  });

  it('is kept between runs, and is made new when it is broken or of another version', async () => {
    (await indexed()).close();
    index = new CodeIndex(db, root);
    expect(index.define('LoginForm')).toHaveLength(2);
    index.close();
    const raw = new DatabaseSync(db);
    raw.exec('PRAGMA user_version = 99');
    raw.close();
    index = new CodeIndex(db, root);
    expect(index.define('LoginForm')).toEqual([]);
    index.close();
    fs.writeFileSync(db, 'this is no database, and it is long enough to be read as one'.repeat(40));
    index = new CodeIndex(db, root);
    expect(await index.update(Object.keys(PROJECT))).toEqual({ read: 5, gone: 0 });
  });

  it('keeps nothing of an update that failed, and works on', async () => {
    const code = await indexed();
    const files = write({ 'src/new.ts': 'export function fresh() {}' });
    const broken = { [Symbol.iterator]: undefined, entries: function* () { yield [0, files[0]]; throw new Error('stopped'); } } as unknown as string[];
    await expect(code.update(broken)).rejects.toThrow('stopped');
    expect(code.define('fresh')).toEqual([]);
    expect(await code.update([...Object.keys(PROJECT), ...files])).toEqual({ read: 1, gone: 0 });
    expect(code.define('fresh')).toHaveLength(1);
  });
});
