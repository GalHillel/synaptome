import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Sample } from '../src/samples';
import { undo, writeAll } from '../src/write';

let home: string;
let project: string;
const sample = (files: Record<string, string> = {}) => ({ id: '1', before: { files, closed: [] } }) as unknown as Sample;
const all = () => fs.readdirSync(project, { recursive: true }).map((name) => String(name).replaceAll('\\', '/')).sort();
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-write-'));
  project = path.join(home, 'work');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'a.txt'), 'one\r\ntwo\r\n');
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the files of a program', () => {
  it.each(['../out.txt', 'src/../../out.txt', '/out.txt', 'C:\\out.txt', '.git/hooks/pre-commit', 'src/.env', 'src', 'src/a.txt/b', ''])('are not written to %s, and nothing else is', (name) => {
    expect(() => writeAll(project, path.join(home, 'kept'), sample(), { 'fine.txt': 'x', [name]: 'x' })).toThrow();
    expect(all()).toEqual(['src', 'src/a.txt']);
    expect(fs.readdirSync(home)).toEqual(['work']);
  });

  it('are not written through a linked folder', () => {
    fs.mkdirSync(path.join(home, 'outside'));
    fs.symlinkSync(path.join(home, 'outside'), path.join(project, 'linked'), 'junction');
    expect(() => writeAll(project, path.join(home, 'kept'), sample(), { 'linked/a.txt': 'x' })).toThrow('there is something else in its place');
    expect(fs.readdirSync(path.join(home, 'outside'))).toEqual([]);
  });

  it('keep the line ends that a file had, and go back to it', () => {
    const kept = path.join(home, 'kept');
    writeAll(project, kept, sample({ 'src/a.txt': 'one\ntwo' }), { 'src/a.txt': 'one\nthree\n', 'new/b.txt': 'b\n' });
    expect(fs.readFileSync(path.join(project, 'src/a.txt'), 'utf8')).toBe('one\r\nthree\r\n');
    writeAll(project, kept, sample({ 'src/a.txt': 'one\ntwo' }), { 'src/a.txt': 'four\n' });
    expect(all()).toEqual(['new', 'src', 'src/a.txt']);
    expect(undo(kept, '1').sort()).toEqual(['new/b.txt', 'src/a.txt']);
    expect(fs.readFileSync(path.join(project, 'src/a.txt'), 'utf8')).toBe('one\r\ntwo\r\n');
  });

  it('are put back when one of them cannot be written', () => {
    fs.mkdirSync(path.join(project, `taken.txt.${process.pid}.part`));
    expect(() => writeAll(project, path.join(home, 'kept'), sample({ 'src/a.txt': 'one\ntwo' }), { 'src/a.txt': 'x\n', 'taken.txt': 'y\n' })).toThrow();
    expect(fs.readFileSync(path.join(project, 'src/a.txt'), 'utf8')).toBe('one\r\ntwo\r\n');
  });
});
