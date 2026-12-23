import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultHome } from '@synaptome/core';
import { windowsPowerShell } from '@synaptome/core/powershell';
import { dataFolder, fileHashes, folderHash } from '../../../scripts/folder-hash.mjs';
import { npmCli } from '../../../scripts/npm-cli.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-scripts-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};

describe('folder hash', () => {
  it('changes when a file deep inside a folder changes, and ignores times', () => {
    write('a/SKILL.md', 'one');
    write('a/references/deep/guide.md', 'guide');
    const before = folderHash(dir);
    fs.utimesSync(path.join(dir, 'a', 'SKILL.md'), 1, 1);
    expect(folderHash(dir)).toBe(before);
    write('a/references/deep/guide.md', 'changed');
    expect(folderHash(dir)).not.toBe(before);
  });

  it('reads through a linked folder, reports a broken link and ends on a circular one', () => {
    write('real/SKILL.md', 'one');
    write('set/own.md', 'own');
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'set', 'linked'), 'junction');
    fs.symlinkSync(path.join(dir, 'missing'), path.join(dir, 'set', 'broken'), 'junction');
    fs.symlinkSync(path.join(dir, 'set'), path.join(dir, 'set', 'circle'), 'junction');
    const files = fileHashes(path.join(dir, 'set')) as Record<string, string>;
    expect(Object.keys(files).sort()).toEqual(['broken', 'linked/SKILL.md', 'own.md']);
    expect(files.broken).toBe('unreadable');
  });

  it('gives null for a folder that does not exist', () => {
    expect(folderHash(path.join(dir, 'none'))).toBeNull();
  });
});

describe('development scripts', () => {
  it('none of them starts Claude Code', () => {
    const scripts = fs.readdirSync(path.join(ROOT, 'scripts'), { recursive: true }).map(String).filter((f) => /\.(ts|mjs)$/.test(f));
    expect(scripts.length).toBeGreaterThan(15);
    for (const f of scripts) expect(fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8'), f).not.toMatch(/spawn(Sync)?\(\s*\[?['"`]claude\b/);
  });

  it.each([
    ['release-gate.mjs', []],
    ['release-gate-data.mjs', []],
    ['release-smoke.mjs', []],
    ['autonomy-lab/run.mjs', ['--home', 'x']],
    ['forge-lab/run.mjs', ['--work', 'x']],
  ])('%s says how to call it, and chooses no model by itself', (script, args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`usage: node scripts/${script}`);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('npm is found where Windows and where macOS and Linux keep it', () => {
    write('win/node_modules/npm/bin/npm-cli.js', '');
    write('unix/lib/node_modules/npm/bin/npm-cli.js', '');
    expect(npmCli(path.join(dir, 'win', 'node.exe'))).toBe(path.join(dir, 'win', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    expect(npmCli(path.join(dir, 'unix', 'bin', 'node'))).toBe(path.join(dir, 'unix', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    expect(() => npmCli(path.join(dir, 'none', 'node'))).toThrow(/npm was not found/);
  });

  it.runIf(process.platform === 'win32')('a batch file keeps a path that is not ASCII', () => {
    write('שלום é/say.txt', 'read');
    const batch = path.join(dir, 'run.cmd');
    const quoted = (s: string) => `'${s.replace(/'/g, "''")}'`;
    const command = `. ${quoted(path.join(ROOT, 'scripts', 'batch-file.ps1'))}; Write-BatchFile ${quoted(batch)} @(${quoted(`type "${path.join(dir, 'שלום é', 'say.txt')}"`)})`;
    const made = spawnSync(windowsPowerShell(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { encoding: 'utf8' });
    expect(made.status, made.stderr).toBe(0);
    const r = spawnSync(process.env.ComSpec!, ['/d', '/c', batch], { encoding: 'utf8' });
    expect(r.stdout, r.stderr).toBe('read');
  });

  it.runIf(process.platform === 'win32')('a terminal passes only when it painted, fitted, quit and left nothing running', () => {
    const good = { firstDataMs: 300, quitAndRestored: true, processExited: true, leftoverProcesses: 0, widestLine: 80, seenColumns: 80 };
    const rows = [good, { ...good, firstDataMs: null }, { ...good, quitAndRestored: false }, { ...good, processExited: false }, { ...good, leftoverProcesses: 1 }, { ...good, widestLine: 81 }];
    const command = `. '${path.join(ROOT, 'scripts', 'batch-file.ps1').replace(/'/g, "''")}'; (ConvertFrom-Json '${JSON.stringify(rows)}') | ForEach-Object { Test-TerminalRow $_ }`;
    const r = spawnSync(windowsPowerShell(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { encoding: 'utf8' });
    expect(r.stdout.trim().split(/\s+/), r.stderr).toEqual(['True', 'False', 'False', 'False', 'False', 'False']);
  });

  it('the index of hosts in the tree is what its generator writes', () => {
    for (const part of ['manifests', 'evidence']) fs.cpSync(path.join(ROOT, 'packages', 'hosts', part), path.join(dir, part), { recursive: true });
    for (const part of ['manifests', 'evidence']) fs.rmSync(path.join(dir, part, 'index.ts'));
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'host-index.mjs'), dir], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    for (const part of ['manifests', 'evidence']) expect(fs.readFileSync(path.join(dir, part, 'index.ts'), 'utf8')).toBe(fs.readFileSync(path.join(ROOT, 'packages', 'hosts', part, 'index.ts'), 'utf8'));
  });

  it('the scripts are part of the type check', () => {
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'tsconfig.json'), 'utf8')).include).toContain('scripts');
  });

  it('the release check looks at the data folder that the program uses by default', () => {
    expect(dataFolder()).toBe(defaultHome('synaptome'));
    expect(dataFolder('linux', {}, '/home/you')).toBe(path.join('/home/you', '.synaptome'));
    expect(dataFolder('win32', { LOCALAPPDATA: 'L' }, 'H')).toBe(path.join('L', 'synaptome'));
  });

  it('the speed measurement ends with an error and leaves no home behind when the dashboard does not start', () => {
    write('launcher.mjs', '');
    const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(ROOT, 'scripts', 'perf.ts'), '100', path.join(dir, 'launcher.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 100_000, env: { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir } });
    expect(r.stderr).toContain('the dashboard ended before it answered');
    expect(r.status).toBe(1);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('synaptome-perf-'))).toEqual([]);
  }, 120_000);
});
