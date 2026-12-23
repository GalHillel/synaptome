import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { sourceRevision } from '../../../scripts/revision.ts';

const folders: string[] = [];
afterAll(() => folders.forEach((f) => fs.rmSync(f, { recursive: true, force: true })));

const available = (command: string) => spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;

function repository(command: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-revision-'));
  folders.push(dir);
  const run = (...args: string[]) => {
    const r = spawnSync(command, args, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${r.stderr || r.stdout}`);
  };
  run('init');
  run('config', 'user.name', 'demo');
  run('config', 'user.email', 'demo@example.com');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'out/\n');
  fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
  run('add', '.gitignore', 'a.ts');
  run('commit', '-m', 'first');
  return dir;
}

describe.each(['git', 'deep'])('source revision from %s', (command) => {
  it.skipIf(!available(command))('is clean after a commit, and dirty with a new or changed source file', () => {
    const dir = repository(command);
    expect(sourceRevision(dir, null)).toMatchObject({ vcs: command, dirty: false, commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    fs.mkdirSync(path.join(dir, 'out'));
    fs.writeFileSync(path.join(dir, 'out', 'built.js'), '1');
    expect(sourceRevision(dir, null).dirty).toBe(false);
    fs.writeFileSync(path.join(dir, 'b.ts'), 'export const b = 2;\n');
    expect(sourceRevision(dir, null).dirty).toBe(true);
    fs.rmSync(path.join(dir, 'b.ts'));
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 3;\n');
    expect(sourceRevision(dir, null).dirty).toBe(true);
  }, 90_000);
});
