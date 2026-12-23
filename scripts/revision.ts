import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface Revision { vcs: 'deep' | 'git' | 'none'; commit: string | null; dirty: boolean | null }

const run = (root: string, cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, NO_COLOR: '1', PYTHONIOENCODING: 'utf-8' } });

function fromDeep(root: string): Revision | null {
  if (!fs.existsSync(path.join(root, '.deep'))) return null;
  const commit = /\b[0-9a-f]{40}\b/.exec(run(root, 'deep', ['log', '-n', '1']))?.[0] ?? null;
  return { vcs: 'deep', commit, dirty: run(root, 'deep', ['status', '--porcelain']).trim() !== '' };
}

function fromGit(root: string): Revision | null {
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  const commit = run(root, 'git', ['rev-parse', 'HEAD']).trim();
  return { vcs: 'git', commit, dirty: run(root, 'git', ['status', '--porcelain']).trim() !== '' };
}

export function sourceRevision(root: string, stated = process.env.SYNAPTOME_BUILD_COMMIT?.trim() || null): Revision {
  let found: Revision | null = null;
  try {
    found = fromDeep(root) ?? fromGit(root);
  } catch {
  }
  if (!found?.commit) return { vcs: 'none', commit: stated, dirty: null };
  if (stated && stated !== found.commit) throw new Error(`SYNAPTOME_BUILD_COMMIT ${stated} is not this checkout's HEAD ${found.commit}`);
  return found;
}
