import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findProgram, isInside, purgeHistory, storageProblem, tempSystem } from '../src/index';

let dir: string;
let before: string;
beforeEach(() => {
  before = process.cwd();
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-paths-')));
});
afterEach(() => {
  process.chdir(before);
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('finding a program', () => {
  const plant = (folder: string, name: string) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, name), '');
    return path.join(folder, name);
  };

  it('never takes one from the current folder or from a relative entry of PATH', () => {
    for (const n of ['docker', 'docker.exe']) plant(dir, n), plant(path.join(dir, 'bin'), n);
    process.chdir(dir);
    for (const search of ['', '.', 'bin', ['', '.', 'bin'].join(path.delimiter)]) expect(findProgram('docker', { searchPath: search }), search).toBeNull();
  });

  it('goes on when the system does not let it look at an entry', () => {
    const first = path.join(dir, 'closed');
    const found = plant(path.join(dir, 'open'), 'docker');
    const real = fs.statSync;
    const stat = vi.spyOn(fs, 'statSync').mockImplementation(((p: string, o: any) => {
      if (String(p).startsWith(first)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return real(p, o);
    }) as any);
    try {
      expect(findProgram('docker', { searchPath: [first, path.dirname(found)].join(path.delimiter), platform: 'linux' })).toBe(found);
      expect(findProgram('docker', { searchPath: first })).toBeNull();
    } finally {
      stat.mockRestore();
    }
  });

  it('returns the full path of the first match, with the endings Windows starts', () => {
    const first = path.join(dir, 'one');
    const second = path.join(dir, 'two');
    fs.mkdirSync(path.join(first, 'docker'), { recursive: true });
    const exe = plant(second, 'docker.exe');
    const plain = plant(second, 'docker');
    const searchPath = [`"${first}"`, second].join(path.delimiter);
    expect(findProgram('docker', { searchPath, platform: 'win32' })).toBe(exe);
    expect(findProgram('docker', { searchPath, platform: 'linux' })).toBe(plain);
    expect(findProgram('podman', { searchPath })).toBeNull();
  });
});

describe('starting a program', () => {
  const root = path.resolve(import.meta.dirname, '..', '..', '..');
  const sources = ['packages', 'apps'].flatMap((d) => fs.readdirSync(path.join(root, d)).map((n) => path.join(root, d, n, 'src'))).filter((d) => fs.existsSync(d))
    .flatMap((d) => fs.readdirSync(d, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(d, f)));

  it('no source starts one by its bare name, which Windows would take from the current folder first', () => {
    expect(sources.length).toBeGreaterThan(50);
    const bare = sources.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*(?:['"][\w.-]+['"]|process\.platform[^,]*\?\s*['"][\w.-]+['"]\s*:)/g)].map((m) => `${path.relative(root, f)}: ${m[0]}`));
    expect(bare).toEqual([]);
  });
});

describe('a folder inside another', () => {
  it('includes the folder itself and a drive, and is not fooled by a common beginning', () => {
    expect(isInside(dir, dir)).toBe(true);
    expect(isInside(path.join(dir, 'a'), dir + path.sep)).toBe(true);
    expect(isInside(dir, path.parse(dir).root)).toBe(true);
    expect(isInside(`${dir}-other`, dir)).toBe(false);
    expect(isInside(path.dirname(dir), dir)).toBe(false);
    expect(isInside(path.join(dir, '..a'), dir)).toBe(true);
  });
});

describe('names that every system can store', () => {
  it.each([
    [['SKILL.md:x']], [['notes.md::$DATA']], [['a/trailing./x.md']], [['trailing ']], [['nul.md']], [['a/COM1']], [['README.md', 'readme.md']], [['Docs/a.md', 'docs/b.md']], [['docs', 'docs/a.md']], [['.synaptome-manifest.json']], [['x/.quarantine.json']], [['tab\t.md']],
  ])('refuses %j', (names) => expect(storageProblem(names)).toEqual(expect.any(String)));

  it('accepts ordinary packages, also with other alphabets', () => {
    expect(storageProblem(['SKILL.md', 'LICENSE', 'docs/a.md', 'docs/b.md', '.upstream/LICENSE', 'מדריך/הוראות.md', '.github/x.yml', 'console.md'])).toBeNull();
  });
});

describe('purging backups', () => {
  it('also removes the copies of host files that installs replaced', () => {
    const sys = tempSystem();
    try {
      const copy = path.join(sys.paths.backups, 'installs', 'i-1-replaced');
      fs.mkdirSync(copy, { recursive: true });
      fs.writeFileSync(path.join(copy, 'config'), 'token');
      fs.writeFileSync(`${copy}.sha256`, 'x');
      expect(purgeHistory(sys, { kinds: ['routing'] }).backups).toBe(0);
      expect(fs.existsSync(copy)).toBe(true);
      expect(purgeHistory(sys, { kinds: ['routing'], backups: true }).backups).toBe(1);
      expect(fs.readdirSync(path.join(sys.paths.backups, 'installs'))).toEqual([]);
    } finally {
      sys.dispose();
    }
  });
});
