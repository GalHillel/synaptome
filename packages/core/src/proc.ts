import { type ChildProcess, spawnSync } from 'node:child_process';
import path from 'node:path';

const ending = new Set<number>();
const endNow = (pid: number) => {
  ending.delete(pid);
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
  }
};
let onExit = false;

export function killProcessTree(child: ChildProcess | { pid?: number }): boolean {
  const pid = child.pid;
  if (!pid) return false;
  try {
    if (process.platform === 'win32') {
      const r = spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      if (r.status !== 0) return process.kill(pid, 'SIGKILL');
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        process.kill(pid, 'SIGTERM');
      }
      ending.add(pid);
      if (!onExit) process.once('exit', () => ending.forEach(endNow));
      onExit = true;
      setTimeout(() => endNow(pid), 2000).unref();
    }
    return true;
  } catch {
    return false;
  }
}

export function shellArgument(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || /^[\w.:@/\\=,+-]+$/.test(value)) return value;
  if (/["%\r\n]/.test(value)) throw new Error(`The argument ${JSON.stringify(value.slice(0, 80))} cannot be passed safely to a Windows program; refused`);
  return `"${value.replace(/\\+$/, '$&$&')}"`;
}

export function launchCommand(file: string, args: string[]): { file: string; args: string[]; options: { windowsVerbatimArguments?: boolean } } {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args, options: {} };
  return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${[file, ...args].map((a) => (a ? shellArgument(a) : '""')).join(' ')}"`], options: { windowsVerbatimArguments: true } };
}

export const treeKillable = process.platform === 'win32' ? {} : { detached: true };

export function processAlive(pid: number | null | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid < 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === 'EPERM';
  }
}
