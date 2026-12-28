import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, inject } from 'vitest';

const NO_NETWORK = pathToFileURL(path.join(import.meta.dirname, '..', 'setup', 'no-network.mjs')).href;
const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

export function tempDir(label: string) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `synaptome-bb-${label}-`));
  made.push(d);
  return d;
}

export function cleanEnv(extra: Record<string, string> = {}) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v != null && !/^(SYNAPTOME_|DRELQAVO_|TSX|NODE_OPTIONS$)/.test(k)) env[k] = v;
  return { ...env, NODE_OPTIONS: `--import=${NO_NETWORK}`, ...extra };
}

export interface Run { code: number; out: string; err: string; json: any }

export function syn(home: string, args: string[], opts: { input?: string; env?: Record<string, string>; cwd?: string; claudeRoot?: string } = {}): Run {
  const bin = path.join(inject('dist'), 'synaptome.mjs');
  const env = cleanEnv({ SYNAPTOME_RANKER: 'off', SYNAPTOME_HOST_HOME: path.join(home, 'no-person'), SYNAPTOME_CLAUDE_ROOT: opts.claudeRoot ?? path.join(home, 'no-claude'), ...(opts.env ?? {}) });
  const r = spawnSync(process.execPath, [bin, '--home', home, ...args], { encoding: 'utf8', input: opts.input, env, cwd: opts.cwd ?? os.tmpdir(), maxBuffer: 64 << 20, timeout: 120_000 });
  let json: any = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
  }
  return { code: r.status ?? -1, out: r.stdout ?? '', err: r.stderr ?? '', json };
}

export function fakeClaudeRoot(skills: { name: string; description: string; body?: string }[]) {
  const root = tempDir('claude');
  for (const s of skills) {
    const dir = path.join(root, 'skills', s.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${s.name}\ndescription: ${JSON.stringify(s.description)}\nlicense: MIT\n---\n\n# ${s.name}\n\n${s.body ?? s.description}\n`);
  }
  return root;
}

export const read = (f: string) => fs.readFileSync(f, 'utf8');
export const readJson = (f: string) => JSON.parse(read(f));
export const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n');
};
