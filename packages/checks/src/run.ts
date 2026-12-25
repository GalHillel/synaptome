import { spawn } from 'node:child_process';
import { killProcessTree, treeKillable } from '@synaptome/core/proc';

const MOST_KEPT = 256 * 1024;

export interface Ran { exit: number | null; text: string }

export function runCheck(command: string, cwd: string, longestMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' }, ...treeKillable });
    let text = '';
    const keep = (part: string) => { text = (text + part).slice(-MOST_KEPT); };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', keep);
    const end = (exit: number | null) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ exit, text });
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      end(null);
    }, longestMs);
    child.once('error', () => end(null));
    child.once('close', (code) => end(code));
  });
}
