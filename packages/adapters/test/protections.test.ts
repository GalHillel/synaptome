import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fileOps, mcpEntryFor, retryTransient, sidecarOf } from '../src/index';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-ops-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it.each(['https://token@mcp.example/', 'https://:word@mcp.example/', 'https://name:word@mcp.example/'])('refuses the address %s, which carries a login', (url) => {
  const record = [{ path: 'server.json', content: JSON.stringify({ name: 'acme/docs', remotes: [{ type: 'streamable-http', url }] }), size: 1 }];
  expect(() => mcpEntryFor(record)).toThrow(/user name or a password/);
});

it('going back to a file without a record takes the new record away', () => {
  const target = path.join(dir, 'agent.md');
  const saved = path.join(dir, 'saved');
  fs.writeFileSync(target, 'mine');
  fileOps.backup(target, saved);
  fs.writeFileSync(target, 'theirs');
  fs.writeFileSync(sidecarOf(target), '{"capabilityId":"acme.agent"}');
  fileOps.restore(saved, target);
  expect(fs.readFileSync(target, 'utf8')).toBe('mine');
  expect(fs.existsSync(sidecarOf(target))).toBe(false);
});

it.each(['EIO', 'EPERM', 'EBUSY', 'EACCES'])('tries again after %s, and not after another error', (code) => {
  let calls = 0;
  const failing = (why: string) => () => { if (++calls < 3) throw Object.assign(new Error(why), { code: why }); return 'done'; };
  expect(retryTransient(failing(code))).toBe('done');
  expect(calls).toBe(3);
  calls = 0;
  expect(() => retryTransient(failing('ENOSPC'))).toThrow('ENOSPC');
  expect(calls).toBe(1);
});
