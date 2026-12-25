import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { windowsPowerShell } from '@synaptome/core/powershell';

function personShell(): string[] {
  if (process.platform !== 'win32') return ['/bin/sh', '-c'];
  const beside = (process.env.PATH ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d) && fs.existsSync(path.join(d, 'git.exe'))).flatMap((d) => [path.join(d, '..', 'bin', 'bash.exe'), path.join(d, '..', '..', 'bin', 'bash.exe')]);
  const usual = [process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter((d): d is string => !!d).map((d) => path.join(d, 'Git', 'bin', 'bash.exe'));
  const bash = [process.env.CLAUDE_CODE_GIT_BASH_PATH, ...beside, ...usual].find((f) => f && path.isAbsolute(f) && fs.existsSync(f));
  return bash ? [bash, '-c'] : [windowsPowerShell(), '-NoProfile', '-Command'];
}

export function personStatus(wrap: string, input: string): { lines: string[]; problem?: string } {
  const [file, ...args] = personShell();
  const { stdout, stderr, status, error } = spawnSync(file, [...args, Buffer.from(wrap, 'base64url').toString('utf8')], { input, encoding: 'utf8', timeout: 3000, windowsHide: true });
  const lines = (stdout ?? '').replace(/\s+$/, '').split(/\r?\n/);
  return error || status !== 0 ? { lines, problem: `your status line command ended with ${error ? error.message : `code ${status}`}: ${(stderr ?? '').slice(0, 200)}` } : { lines };
}
