import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { PRODUCT } from '@synaptome/core';

export const HOOK_ENTRY = path.resolve(import.meta.dirname, '..', '..', 'bin', `${PRODUCT.bin}.mjs`);

export function runHookWith(home: string, args: string[], payload: object): { code: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [HOOK_ENTRY, '--home', home, 'hook', ...args], { input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: '' } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
