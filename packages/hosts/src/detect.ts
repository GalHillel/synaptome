import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { findProgram as findOnPath, killProcessTree, launchCommand, treeKillable } from '@synaptome/core';
import { type HostEnv, type HostManifest, resolveLocation } from './manifest';

export interface Detection { present: boolean; program: string | null; folder: string | null }

export const findProgram = (name: string, env: HostEnv): string | null => findOnPath(name, { searchPath: env.vars.PATH ?? env.vars.Path, platform: env.platform });

export interface HostRun { status: number | null; timedOut: boolean; output: string }
export function runHost(program: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<HostRun> {
  const limit = opts.timeoutMs ?? 15_000;
  const c = launchCommand(program, args);
  return new Promise((resolve) => {
    const child = spawn(c.file, c.args, { cwd: opts.cwd, env: { ...process.env, ...opts.env, NO_COLOR: '1', CI: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...c.options, ...treeKillable });
    let output = '';
    let timedOut = false;
    const add = (d: string) => (output = (output + d).slice(0, 200_000));
    const end = (status: number | null, note = '') => {
      clearTimeout(timer);
      resolve({ status, timedOut, output: output + note });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      end(null, `\ntimed out after ${limit / 1000} s`);
    }, limit);
    child.stdout.setEncoding('utf8').on('data', add);
    child.stderr.setEncoding('utf8').on('data', add);
    child.on('error', (e) => end(null, e.message));
    child.on('close', (code) => end(code));
  });
}

export function detectHost(m: HostManifest, env: HostEnv): Detection {
  const program = m.detect.programs.map((p) => findProgram(p, env)).find(Boolean) ?? null;
  const folder = [...m.detect.paths.map((p) => resolveLocation(m, p, env)), m.root ? resolveLocation(m, '{root}', env) : null].find((p) => p && fs.existsSync(p)) ?? null;
  return { present: !!(program || folder), program, folder };
}
export async function hostVersion(m: HostManifest, program: string): Promise<string | null> {
  const run = await runHost(program, m.detect.versionArgs, { timeoutMs: 8000 });
  return run.status === 0 ? (/\d+\.\d+(\.\d+)?([-.+][\w.]+)?/.exec(run.output)?.[0] ?? null) : null;
}
