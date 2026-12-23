import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Sys, openSystem } from '@synaptome/core';
import { claimWatch, watchStatus } from '@synaptome/discovery';
import { buildConnectorRegistry } from '@synaptome/connectors';

vi.setConfig({ testTimeout: 60_000 });
const BIN = path.resolve(import.meta.dirname, '../bin/synaptome.mjs');
let home: string;
const withSys = <T>(fn: (sys: Sys) => T): T => {
  const sys = openSystem(home)!;
  try {
    return fn(sys);
  } finally {
    sys.close();
  }
};
const syn = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, '--home', home, '--json', ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, SYNAPTOME_HOME: home, SYNAPTOME_CLAUDE_ROOT: home } });
  const json = (() => {
    try {
      return JSON.parse(r.stdout);
    } catch {
      return null;
    }
  })();
  return { code: r.status, json, err: r.stderr };
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-sources-'));
  withSys(() => undefined);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('deciding about sources without a terminal', () => {
  it('does not admit a found source in the name of the owner', () => {
    withSys((sys) =>
      sys.db.run(
        "INSERT INTO source_candidates (id, target, first_seen_at, updated_at, status, shape, config) VALUES ('sc-1','github:someone/plugins','2026-01-01','2026-01-01','awaiting-decision','marketplace-manifest',?)",
        JSON.stringify({ type: 'marketplace', repo: 'someone/plugins' }),
      ),
    );
    const r = syn('source', 'promote', 'sc-1', '--reason', 'looks fine');
    expect([r.code, r.json?.error?.data?.reason]).toEqual([3, 'owner-only']);
    expect(withSys((sys) => sys.db.get<{ status: string }>("SELECT status FROM source_candidates WHERE id='sc-1'")!.status)).toBe('awaiting-decision');
  });

  it('may lower the budget of a source and not raise it', () => {
    expect(syn('source', 'budget', 'mcp-registry', '--scans-per-day', '4').code).toBe(0);
    expect(syn('source', 'budget', 'mcp-registry', '--scans-per-day', '2').code).toBe(0);
    expect(syn('source', 'budget', 'mcp-registry', '--scans-per-day', '8').code).toBe(3);
    expect(syn('source', 'budget', 'mcp-registry').code).toBe(3);
  });

  it('says that a source does not exist', () => {
    for (const args of [['service', 'pause', 'nope'], ['discover', 'watch', 'pause', 'nope'], ['source', 'disable', 'nope'], ['source', 'show', 'nope'], ['source', 'budget', 'nope']]) {
      const r = syn(...args);
      expect([args.join(' '), r.code, r.json?.error?.message]).toEqual([args.join(' '), 4, 'Unknown source "nope"']);
    }
  });
});

describe('numbers', () => {
  it('refuses what is not a whole number in range', () => {
    for (const args of [
      ['scan', '-s', 'mcp-registry', '--limit', 'abc'], ['service', 'run', '--no-web', '--tick', 'abc'], ['service', 'run', '--no-web', '--tick', '1'], ['discover', 'watch', '--once', '--limit', '-2'],
      ['candidates', '-n', 'many'], ['sources', 'discover', '--budget', '0'], ['service', 'logs', '-n', '1.5'], ['service', 'run', '--port', '99999'], ['bootstrap', '--max', 'abc'],
    ]) {
      const r = syn(...args);
      expect([args.join(' '), r.code]).toEqual([args.join(' '), 2]);
      expect(r.json.error.message).toMatch(/whole number/);
    }
  });
});

describe('service run', () => {
  const taken = async (fn: (port: number) => void) => {
    const other = net.createServer();
    const port = await new Promise<number>((r) => other.listen(0, '127.0.0.1', () => r((other.address() as net.AddressInfo).port)));
    try {
      fn(port);
    } finally {
      await new Promise((r) => other.close(r));
    }
  };

  it('explains a port in use and leaves no claim behind', () =>
    taken((port) => {
      const r = syn('service', 'run', '--port', String(port));
      expect([r.code, r.json.error.message]).toEqual([5, `Port ${port} is already in use`]);
      expect(r.json.error.hint).toMatch(/--port/);
      expect(withSys((sys) => watchStatus(sys, buildConnectorRegistry(sys)).state)).toBe('stopped');
    }));

  it('says first that another service runs', () =>
    taken((port) => {
      withSys((sys) => claimWatch(sys));
      const r = syn('service', 'run', '--port', String(port));
      expect([r.code, r.json.error.message]).toEqual([3, expect.stringMatching(/another watcher is running/)]);
    }));
});
