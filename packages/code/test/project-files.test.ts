import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectFiles } from '../src/index';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-files-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
}
const names = (most = 100) => projectFiles(root, most).files;

describe('the files of a project', () => {
  it('are code and text, without packages, hidden folders, keys and pictures', () => {
    write({ 'a.ts': '', 'docs/b.md': '', 'Dockerfile': '', '.env': 'KEY=1', 'server.pem': '', 'c.png': '', 'node_modules/x/i.js': '', '.git/config.txt': '', '.idea/w.xml': '' });
    expect(projectFiles(root, 100)).toEqual({ files: ['Dockerfile', 'a.ts', 'docs/b.md'], all: true, closed: 0 });
  });

  it('leave out what each ignore file names, the closest one last', () => {
    write({
      '.gitignore': 'secret*\n/made/\n*.log.txt\n', 'secret.ts': '', 'made/a.ts': '', 'src/made/a.ts': '', 'src/x.log.txt': '',
      'src/.gitignore': '!secret-not.ts\n/only-here.ts\n', 'src/secret-not.ts': '', 'src/only-here.ts': '', 'only-here.ts': '', '.ignore': 'big.json', 'src/big.json': '',
    });
    expect(names().sort()).toEqual(['only-here.ts', 'src/made/a.ts', 'src/secret-not.ts']);
  });

  it('leave out usual output folders only when no ignore file says what is output', () => {
    write({ 'dist/a.js': '', 'build/b.ts': '', 'src/c.ts': '' });
    expect(names()).toEqual(['src/c.ts']);
    write({ '.gitignore': 'dist\n' });
    expect(names()).toEqual(['build/b.ts', 'src/c.ts']);
  });

  it('stop at the most and say so', () => {
    write({ 'a.ts': '', 'b.ts': '', 'c.ts': '' });
    expect(projectFiles(root, 2)).toEqual({ files: ['a.ts', 'b.ts'], all: false, closed: 0 });
    expect(projectFiles(root, 3)).toEqual({ files: ['a.ts', 'b.ts', 'c.ts'], all: true, closed: 0 });
  });

  it('are none in a folder that is missing, and those that can be read when an ignore file cannot', () => {
    expect(projectFiles(path.join(root, 'missing'), 10)).toEqual({ files: [], all: true, closed: 0 });
    fs.mkdirSync(path.join(root, '.gitignore'));
    write({ 'a.ts': '' });
    expect(names()).toEqual(['a.ts']);
  });

  it('never follow a link out of the project', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'private.ts'), '');
      fs.symlinkSync(outside, path.join(root, 'linked'), 'junction');
      expect(names()).toEqual([]);
    } finally {
      fs.rmSync(path.join(root, 'linked'), { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
