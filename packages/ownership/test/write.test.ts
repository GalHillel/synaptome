import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { OwnershipError, Transaction, writeAtomic } from '../src/index';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-own-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const canLink = (() => {
  try {
    fs.writeFileSync(path.join(dir, 'probe'), '');
    fs.symlinkSync(path.join(dir, 'probe'), path.join(dir, 'probe-link'));
    return true;
  } catch {
    return false;
  }
})();

it.skipIf(process.platform === 'win32')('an existing file keeps its permissions (a configuration with a token stays private)', () => {
  const f = path.join(dir, 'secret.json');
  fs.writeFileSync(f, '{"token":"x"}', { mode: 0o600 });
  const t = new Transaction();
  t.write(f, '{"token":"x","a":1}');
  expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  t.rollback();
  expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  expect(fs.readFileSync(f, 'utf8')).toBe('{"token":"x"}');
});

it.skipIf(!canLink)('a linked configuration stays a link, and the file it points to is the one written and restored', () => {
  const real = path.join(dir, 'dotfiles.json');
  const link = path.join(dir, 'settings.json');
  fs.writeFileSync(real, 'before');
  fs.symlinkSync(real, link);
  const t = new Transaction();
  t.write(link, 'after');
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
  expect(fs.readFileSync(real, 'utf8')).toBe('after');
  t.rollback();
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
  expect(fs.readFileSync(real, 'utf8')).toBe('before');
});

it.skipIf(!canLink)('a link to a missing file is refused, not replaced', () => {
  const link = path.join(dir, 'dangling.json');
  fs.symlinkSync(path.join(dir, 'nowhere.json'), link);
  expect(() => writeAtomic(link, 'x')).toThrow(OwnershipError);
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
});

it('a write that fails half way leaves no temporary file and the old content', () => {
  const f = path.join(dir, 'full.json');
  fs.writeFileSync(f, 'old');
  const write = fs.writeFileSync;
  vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((file, data, options) => {
    write(file, String(data).slice(0, 2), options);
    throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
  });
  expect(() => writeAtomic(f, 'new content')).toThrow('no space');
  expect(fs.readFileSync(f, 'utf8')).toBe('old');
  expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
});

it('a file of the user reaches the disk before it takes the place of the old one', () => {
  const spy = vi.spyOn(fs, 'writeFileSync');
  new Transaction().write(path.join(dir, 'settings.json'), '{}');
  expect(spy.mock.calls.at(-1)?.[2]).toMatchObject({ flush: true });
  spy.mockRestore();
});
