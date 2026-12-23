import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openSystem, upsertCapability } from '@synaptome/core';

vi.setConfig({ testTimeout: 60_000 });
const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'synaptome.mjs');
let root: string;
let home: string;
const run = (args: string[], at = home) => spawnSync(process.execPath, [BIN, '--home', at, ...args], { encoding: 'utf8', input: '', env: { ...process.env, SYNAPTOME_CLAUDE_ROOT: path.join(root, 'no-claude') } });
const failure = (args: string[], at?: string) => {
  const r = run([...args, '--json'], at);
  return { code: r.status, err: r.stderr, error: JSON.parse(r.stdout).error };
};

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-usage-'));
  home = path.join(root, 'home');
  openSystem(home).close();
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('a command that is written wrong', () => {
  it.each([
    [['skills', 'list', '--bogus'], /unknown option '--bogus'/],
    [['inspect'], /missing required argument 'capabilityId'/],
    [['bridge'], /a command is missing/],
    [['bridge', 'nosuch'], /unknown command 'nosuch'/],
    [['doctor', 'foo'], /unknown doctor target "foo"/],
    [['bench', 'foo'], /unknown benchmark "foo"/],
    [['dashboard', '--port', 'abc'], /--port must be a whole number/],
    [['status', 'extra'], /unexpected argument "extra" for synaptome status/],
    [['skills', 'list', 'extra'], /unexpected argument "extra" for synaptome skills list/],
  ])('%j: exit 2 and one JSON error', (args, message) => {
    const r = failure(args);
    expect(r.code).toBe(2);
    expect(r.error).toMatchObject({ code: 2, message: expect.stringMatching(message) });
    expect(r.err).toBe('');
  });

  it('a mistyped command names the one that was meant, and does not open the workbench', () => {
    expect(failure(['staus']).error).toMatchObject({ message: 'unknown command "staus"', hint: 'did you mean "synaptome status"?' });
    expect(failure(['sources', 'bogus']).error.message).toMatch(/bogus/);
    expect(failure(['forge', 'lst']).error).toMatchObject({ message: 'unknown command "lst"', hint: 'did you mean "synaptome forge list"?' });
    const text = run(['zzzzzzzz']);
    expect(text.status).toBe(2);
    expect(text.stderr).toMatch(/unknown command "zzzzzzzz"/);
    expect(text.stderr).not.toMatch(/Workbench/);
  });

  it('help and version still answer with exit 0', () => {
    for (const args of [['--help'], ['bridge', '--help'], ['--version']]) expect(run(args).status, args.join(' ')).toBe(0);
  });
});

it('a damaged database gives the same clear answer in every command', () => {
  const damaged = path.join(root, 'damaged');
  openSystem(damaged).close();
  fs.writeFileSync(path.join(damaged, 'synaptome.db'), 'not a database, only text '.repeat(500));
  for (const args of [['status'], ['dashboard', '--no-open'], ['bench', 'routing', '--registry']]) {
    const r = failure(args, damaged);
    expect(r.error.message, args.join(' ')).toMatch(/database .* is damaged/);
    expect(r.err, args.join(' ')).toBe('');
  }
});

it('a damaged search table gives that answer too', () => {
  const at = path.join(root, 'damaged-search');
  const sys = openSystem(at)!;
  upsertCapability(sys, { id: 't.first', name: 'first', description: 'The first one', kind: 'skill', entryFile: 'SKILL.md' }, { status: 'approved', body: 'Text' });
  sys.close();
  const db = new DatabaseSync(path.join(at, 'synaptome.db'), { defensive: false });
  db.exec("UPDATE capabilities_fts_data SET block = x'ffffffff00ff' WHERE id > 10");
  db.close();
  expect(failure(['skills', 'search', 'first'], at).error.message).toMatch(/database .* is damaged/);
});

it('an outcome for a decision that does not exist is refused', () => {
  expect(failure(['outcome', '999', 'success'])).toMatchObject({ code: 4, error: { message: 'No decision 999' } });
});

describe('deleting the data', () => {
  it('changes nothing while another program uses the home', async () => {
    const own = path.join(root, 'in-use');
    const project = path.join(root, 'connected');
    fs.mkdirSync(project);
    expect(run(['init', '--project', project], own).status).toBe(0);
    const before = fs.readdirSync(own, { recursive: true }).length;
    const server = spawn(process.execPath, [BIN, '--home', own, 'mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = new Promise((ok) => server.once('close', ok));
    try {
      server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })}\n`);
      await new Promise((ok) => server.stdout.once('data', ok));
      const r = failure(['uninstall', '--everything', '--yes', '--delete-data'], own);
      expect(r).toMatchObject({ code: 5, error: { message: expect.stringMatching(/Another program is using this home, so nothing was changed/) } });
      expect(fs.readdirSync(own, { recursive: true }).length).toBeGreaterThanOrEqual(before);
      expect(fs.existsSync(path.join(project, '.synaptome-bridge.json'))).toBe(true);
    } finally {
      server.stdin.end();
      server.kill();
      await closed;
    }
    expect(run(['uninstall', '--everything', '--yes', '--delete-data'], own).status).toBe(0);
    expect(fs.readdirSync(root).filter((f) => f.startsWith('in-use'))).toEqual([]);
    expect(fs.readdirSync(project)).toEqual([]);
  });
});
