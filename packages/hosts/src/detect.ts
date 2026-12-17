import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type HostEnv, type HostManifest, resolveLocation } from './manifest';

export interface Detection { present: boolean; program: string | null; folder: string | null; version: string | null }

/** Looks a program up on PATH without running anything. */
export function findProgram(name: string, env: HostEnv): string | null {
  const vars = env.vars.PATH ?? env.vars.Path ?? process.env.PATH ?? process.env.Path ?? '';
  const exts = env.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of vars.split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** Runs the host's own program with fixed arguments: no shell, no input, a time limit, output capped. */
export function runHost(program: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): { status: number | null; output: string } {
  // npm installs hosts as .cmd files on Windows, which only cmd.exe can start; the arguments come from a checked manifest.
  const viaCmd = /\.(cmd|bat)$/i.test(program);
  const r = viaCmd
    ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${program}" ${args.join(' ')}"`], { ...common(opts), windowsVerbatimArguments: true })
    : spawnSync(program, args, common(opts));
  return { status: r.status, output: `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(0, 200_000) };
}
const common = (o: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => ({ cwd: o.cwd, env: { ...process.env, ...o.env, NO_COLOR: '1', CI: '1' }, encoding: 'utf8' as const, timeout: o.timeoutMs ?? 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'] });

export function detectHost(m: HostManifest, env: HostEnv, opts: { version?: boolean } = {}): Detection {
  const program = m.detect.programs.map((p) => findProgram(p, env)).find(Boolean) ?? null;
  const folder = [...m.detect.paths.map((p) => resolveLocation(m, p, env)), m.root ? resolveLocation(m, '{root}', env) : null].find((p) => p && fs.existsSync(p)) ?? null;
  const version = opts.version && program ? (/\d+\.\d+(\.\d+)?([-.+][\w.]+)?/.exec(runHost(program, m.detect.versionArgs, { timeoutMs: 8000 }).output)?.[0] ?? null) : null;
  return { present: !!(program || folder), program, folder, version };
}
