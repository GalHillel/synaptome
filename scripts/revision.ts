import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Which source revision a build comes from, whatever version control the checkout uses: Deep (this project's own),
 * Git (CI checkouts) or none (an export; SYNAPTOME_BUILD_COMMIT names the commit). `dirty` is null when unknown.
 */
export interface Revision { vcs: 'deep' | 'git' | 'none'; commit: string | null; dirty: boolean | null }

const run = (root: string, cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, NO_COLOR: '1', PYTHONIOENCODING: 'utf-8' } });

function fromDeep(root: string): Revision | null {
  if (!fs.existsSync(path.join(root, '.deep'))) return null;
  const commit = /\b[0-9a-f]{40}\b/.exec(run(root, 'deep', ['log', '-n', '1']))?.[0] ?? null;
  // Tracked content only: an untracked scratch file does not change what is built from the commit.
  const dirty = /^\s+(modified|new file|deleted|renamed):/m.test(run(root, 'deep', ['status']));
  return { vcs: 'deep', commit, dirty };
}

function fromGit(root: string): Revision | null {
  if (!fs.existsSync(path.join(root, '.git'))) return null;
  const commit = run(root, 'git', ['rev-parse', 'HEAD']).trim();
  // Content, not file status: `npm ci` rewrites the workspace launchers' line endings, which status reports as a change.
  return { vcs: 'git', commit, dirty: spawnSync('git', ['diff', '--quiet', 'HEAD', '--'], { cwd: root, stdio: 'ignore' }).status !== 0 };
}

export function sourceRevision(root: string, stated = process.env.SYNAPTOME_BUILD_COMMIT?.trim() || null): Revision {
  let found: Revision | null = null;
  try {
    found = fromDeep(root) ?? fromGit(root);
  } catch {
    /* the tool is not installed here: fall back to what the environment states */
  }
  if (!found?.commit) return { vcs: 'none', commit: stated, dirty: null };
  if (stated && stated !== found.commit) throw new Error(`SYNAPTOME_BUILD_COMMIT ${stated} is not this checkout's HEAD ${found.commit}`);
  return found;
}
