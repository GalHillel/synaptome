import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OwnershipError, Transaction, removeEmptyDirs, writeAtomic } from '../src/index';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-rollback-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});
const at = (...p: string[]) => path.join(dir, ...p);
const read = (f: string) => fs.readFileSync(f, 'utf8');

it('puts back every written and removed file and removes the folders it made', () => {
  fs.writeFileSync(at('a.json'), 'a');
  fs.writeFileSync(at('b.json'), 'b');
  const t = new Transaction();
  t.write(at('a.json'), 'a2');
  t.write(at('a.json'), 'a3');
  t.remove(at('b.json'));
  t.write(at('new', 'deep', 'c.json'), 'c');
  expect(t.createdDirs()).toEqual([at('new', 'deep'), at('new')]);
  expect(t.rollback()).toEqual([]);
  expect([read(at('a.json')), read(at('b.json'))]).toEqual(['a', 'b']);
  expect(fs.readdirSync(dir).sort()).toEqual(['a.json', 'b.json']);
});

it('names a file it could not put back, and leaves an edit another program made meanwhile', () => {
  for (const f of ['held.json', 'edited.json', 'fine.json']) fs.writeFileSync(at(f), 'before');
  const t = new Transaction();
  for (const f of ['held.json', 'edited.json', 'fine.json']) t.write(at(f), 'ours');
  fs.writeFileSync(at('edited.json'), 'theirs');
  const rename = fs.renameSync;
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to).endsWith('held.json')) throw Object.assign(new Error('EIO: held'), { code: 'EIO' });
    rename(from, to);
  });
  const left = t.rollback();
  expect(left).toHaveLength(2);
  expect(left.join('\n')).toMatch(/held\.json/);
  expect(left.join('\n')).toMatch(/edited\.json/);
  expect(read(at('edited.json'))).toBe('theirs');
  expect(read(at('fine.json'))).toBe('before');
});

it('a write that fails leaves the file and no temporary file behind', () => {
  fs.writeFileSync(at('a.json'), 'before');
  vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw Object.assign(new Error('EIO'), { code: 'EIO' });
  });
  expect(() => writeAtomic(at('a.json'), 'after')).toThrow(/EIO/);
  vi.restoreAllMocks();
  expect(read(at('a.json'))).toBe('before');
  expect(fs.readdirSync(dir)).toEqual(['a.json']);
});

it('a refused link is not touched by the rollback', () => {
  const link = at('link.json');
  const lstat = fs.lstatSync;
  vi.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike, o: any) => (String(p) === link ? { isSymbolicLink: () => true } : lstat(p, o))) as any);
  vi.spyOn(fs, 'realpathSync').mockImplementation((() => {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  }) as any);
  const removed = vi.spyOn(fs, 'rmSync');
  const t = new Transaction();
  expect(() => t.write(link, 'x')).toThrow(OwnershipError);
  t.rollback();
  expect(removed.mock.calls.map((c) => c[0])).not.toContain(link);
});

it.skipIf(process.platform === 'win32')('a removed link comes back as a link, and a removed private file stays private', () => {
  fs.writeFileSync(at('real.json'), 'x');
  fs.symlinkSync('real.json', at('link.json'));
  fs.writeFileSync(at('token.json'), 'secret', { mode: 0o600 });
  const t = new Transaction();
  t.remove(at('link.json'));
  t.remove(at('token.json'));
  expect(t.rollback()).toEqual([]);
  expect(fs.readlinkSync(at('link.json'))).toBe('real.json');
  expect(fs.statSync(at('token.json')).mode & 0o777).toBe(0o600);
});

it('a folder on a drive that does not exist is an error, not an endless search', () => {
  const missing = path.join(path.parse(dir).root, 'gone', 'x.json');
  const exists = fs.existsSync;
  let calls = 0;
  vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
    if (++calls > 200) throw new Error('endless');
    return String(p).startsWith(dir) && exists(p);
  });
  expect(() => new Transaction().write(missing, 'x')).toThrow(OwnershipError);
});

it('removes only empty folders, deepest first', () => {
  fs.mkdirSync(at('a', 'b'), { recursive: true });
  fs.mkdirSync(at('kept'));
  fs.writeFileSync(at('kept', 'f'), '');
  expect(removeEmptyDirs([at('a'), at('a', 'b'), at('kept'), at('missing')])).toEqual([at('a', 'b'), at('a')]);
  expect(fs.existsSync(at('kept', 'f'))).toBe(true);
});

it.skipIf(process.platform === 'win32')('a link that was removed and written again comes back as a link', () => {
  fs.writeFileSync(at('target.json'), 'x');
  fs.symlinkSync('target.json', at('again.json'));
  for (const text of ['new', 'x']) {
    const t = new Transaction();
    t.remove(at('again.json'));
    t.write(at('again.json'), text);
    expect(t.rollback()).toEqual([]);
    expect(fs.readlinkSync(at('again.json'))).toBe('target.json');
    expect(read(at('target.json'))).toBe('x');
  }
});
