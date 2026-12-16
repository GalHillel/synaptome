import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// D-070 through the real CLI: a non-interactive shell (a script or an agent) can review a host install but never approve it.
vi.setConfig({ testTimeout: 90_000 });
const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'synaptome.mjs');
let root: string;
let home: string;
let claudeRoot: string;

function cli(...args: string[]): Promise<{ code: number; json: any; out: string; err: string }> {
  return new Promise((resolve) =>
    execFile(process.execPath, [BIN, '--home', home, ...args], { encoding: 'utf8', maxBuffer: 32 << 20, env: { ...process.env, SYNAPTOME_CLAUDE_ROOT: claudeRoot } }, (e: any, stdout, stderr) => {
      let json: any = null;
      try {
        json = JSON.parse(stdout);
      } catch {
        /* not JSON */
      }
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, json, out: stdout, err: stderr });
    }),
  );
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-review-'));
  home = path.join(root, 'home');
  claudeRoot = path.join(root, 'claude');
  const dir = path.join(claudeRoot, 'skills', 'release-notes');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: release-notes\ndescription: Write clear release notes from merged changes. Use when asked for a changelog.\nlicense: MIT\n---\n# Release notes\n\n${'Group changes by type and lead with user-visible impact. '.repeat(12)}`);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('synaptome review / approve / revoke for host installs (D-070)', () => {
  it('reviews read-only, refuses approval without a person at a terminal, and refuses the generic path', async () => {
    expect((await cli('--json', 'inventory')).code).toBe(0);
    const id = 'local.release-notes';
    const before = fs.readFileSync(path.join(claudeRoot, 'skills', 'release-notes', 'SKILL.md'));

    const human = await cli('review', id);
    expect(human.code).toBe(0);
    expect(human.out).toMatch(/fingerprint\s+[0-9a-f]{64}/);
    expect(human.out).toMatch(/approval does NOT permit:/);
    expect(human.out).toMatch(/to approve \(you, at an interactive terminal\): synaptome approve local\.release-notes --fingerprint/);
    const r = (await cli('--json', 'review', id)).json;
    expect(r).toMatchObject({ capabilityId: id, approval: { approvable: true } });

    const noFp = await cli('--json', 'approve', id);
    expect(noFp.code).not.toBe(0);
    expect(noFp.err + noFp.out).toMatch(/review it first/);
    const agent = await cli('approve', id, '--fingerprint', r.fingerprint); // stdin is not a terminal here
    expect(agent.code).not.toBe(0);
    expect(agent.err + agent.out).toMatch(/needs a person at an interactive terminal; nothing was approved/);
    expect((await cli('--json', 'inspect', id)).json.capability.status).toBe('registered');
    expect((await cli('--json', 'revoke', id, '--reason', 'x')).code).not.toBe(0); // nothing to revoke
    expect((await cli('--json', 'review')).json).toEqual({ checked: [] });
    expect(fs.readFileSync(path.join(claudeRoot, 'skills', 'release-notes', 'SKILL.md'))).toEqual(before);
  });
});
