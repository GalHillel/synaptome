import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { storeAudit } from '@synaptome/acquisition';
import { openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { auditPackage } from '@synaptome/security';

vi.setConfig({ testTimeout: 60_000 });

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'synaptome.mjs');
const ID = 'acme.release-notes';
let home: string;
const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, '--home', home, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const everything = () => [home, ...fs.readdirSync(home, { recursive: true }).map((f) => path.join(home, String(f)))];

function lock(on: boolean) {
  if (process.platform === 'win32') {
    const r = spawnSync('icacls', on ? [home, '/deny', '*S-1-1-0:(OI)(CI)(WD,AD,WA,WEA,DE,DC)'] : [home, '/remove:d', '*S-1-1-0'], { encoding: 'utf8' });
    if (r.status) throw new Error(r.stderr);
  } else for (const f of on ? everything().reverse() : everything()) fs.chmodSync(f, fs.statSync(f).isDirectory() ? (on ? 0o555 : 0o755) : on ? 0o444 : 0o644);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-home-'));
  const sys = openSystem(home);
  const content = '---\nname: release-notes\ndescription: Write release notes\n---\n# Release notes\nSay what changed.';
  const files = [{ path: 'SKILL.md', content, size: content.length }];
  const snapshot = writeSnapshot(sys, ID, files);
  upsertCapability(sys, { id: ID, name: 'release-notes', description: 'Write release notes', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved', ...snapshot });
  storeAudit(sys, 'capability', ID, snapshot.contentHash, auditPackage({ kind: 'skill', files, skipped: [], declaredLicence: { spdx: 'MIT', evidence: null }, publisher: 'acme', codeHolder: null, provenanceVerified: true, settings: sys.settings() } as any));
  sys.close();
});
afterEach(() => {
  lock(false);
  fs.rmSync(home, { recursive: true, force: true });
});

const served = () => {
  const sys = openSystem(home);
  try {
    return sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM activations')!.n;
  } finally {
    sys.close();
  }
};

it.skipIf(process.getuid?.() === 0)('serves an approved skill where the data folder cannot be written, and says that it was not recorded', () => {
  expect(cli('activate', ID).out).toMatch(/activation 1\n[^]*Say what changed\./);
  lock(true);
  const r = cli('activate', ID);
  expect(r.code, r.err).toBe(0);
  expect(r.out).toMatch(/not recorded: the data folder[^]*Say what changed\./);
  expect(cli('outcome', '1', 'success').code).not.toBe(0);
  lock(false);
  expect(served()).toBe(1);
});

it.skipIf(process.getuid?.() === 0)('sees there what another program wrote a moment ago, also when it is still in the log of the database', () => {
  const sys = openSystem(home);
  try {
    sys.db.run("UPDATE capabilities SET status = 'rejected' WHERE id = ?", ID);
    expect(fs.statSync(path.join(home, 'synaptome.db-wal')).size).toBeGreaterThan(0);
    lock(true);
    const r = cli('activate', ID);
    expect(r.code).toBe(3);
    expect(r.out + r.err).toMatch(/cannot be activated/);
    expect(r.out + r.err).not.toContain('Say what changed.');
  } finally {
    lock(false);
    sys.close();
  }
});

it.skipIf(process.getuid?.() === 0)('does not serve there what newer rules have not checked yet', () => {
  const sys = openSystem(home);
  sys.db.run("UPDATE audits SET rules = 'older'");
  sys.close();
  lock(true);
  const r = cli('activate', ID);
  expect(r.code).toBe(3);
  expect(r.out + r.err).toMatch(/wait for a check by newer rules/);
  expect(r.out + r.err).not.toContain('Say what changed.');
});
