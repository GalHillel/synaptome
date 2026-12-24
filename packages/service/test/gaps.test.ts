import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emit, setSetting, tempSystem, upsertCapability } from '@synaptome/core';
import { type ServerHandle, checkHost, createApi, enforceCacheBudget, startServer } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
let server: ServerHandle | undefined;
const kept = { ...process.env };
beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in kept)) delete process.env[k];
  Object.assign(process.env, kept);
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

function candidates(n: number, source = 'reg') {
  sys.db.run("INSERT OR IGNORE INTO sources (id, kind, title, official, enabled, created_at) VALUES (?,'registry',?,0,1,'2026-01-01')", source, source);
  sys.db.tx(() => {
    for (let i = 0; i < n; i++) sys.db.run("INSERT INTO candidates (id, source_id, external_id, kind, name, description, state, rank, rank_reasons, first_seen_at, last_seen_at) VALUES (?,?,?,'skill',?,'d','discovered',?,'[]','2026-01-01','2026-01-01')", `${source}-${i}`, source, `e${i}`, `n${i}`, source === 'reg' ? 10 : 90);
  });
}

it('counts all candidates and lists them although many local ones come first', async () => {
  candidates(620);
  candidates(510, 'local-claude');
  const api = createApi(sys, { claudeRoot });
  const r = await api.call('candidates.list', { limit: 5 });
  expect(r.total).toBe(620);
  expect(r.items).toHaveLength(5);
});

it('reads no negative or broken limit as another list', async () => {
  candidates(120);
  const api = createApi(sys, { claudeRoot });
  for (const limit of [-1, 'x', 0]) expect((await api.call('candidates.list', { limit })).items, String(limit)).toHaveLength(80);
  for (const limit of [-1, 2.5, 'x']) await api.call('capabilities.list', { limit, offset: -3 });
  const spy = vi.spyOn(sys.db, 'all');
  await api.call('capabilities.list', { limit: -1, offset: 1.5 });
  expect(spy.mock.calls.flat().filter((v) => typeof v === 'number' && (v < 0 || !Number.isInteger(v)))).toEqual([]);
});

it('refuses an unknown order instead of failing', async () => {
  const api = createApi(sys, { claudeRoot });
  for (const name of ['candidates.list', 'capabilities.list']) await expect(api.call(name, { sort: 'nope' }), name).rejects.toMatchObject({ status: 400 });
});

it('answers a request that is too large with its reason', async () => {
  server = await startServer(sys, { port: 0, claudeRoot });
  const s = server;
  const status = await new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: s.port, path: '/api/call/system.overview', method: 'POST', headers: { 'content-type': 'application/json', 'x-synaptome-token': s.token } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', (e: NodeJS.ErrnoException) => resolve(e.code));
    req.end(Buffer.alloc(6_000_000, 32));
  });
  expect(status).toBe(413);
});

it('does not take the connection of another host for the one it asked', async () => {
  const js = path.join(claudeRoot, 'askhost.js');
  fs.writeFileSync(js, "setTimeout(() => console.log('synaptome: connected'), 600)");
  if (process.platform === 'win32') fs.writeFileSync(path.join(claudeRoot, 'askhost.cmd'), `@"${process.execPath}" "${js}" %*\r\n`);
  else fs.writeFileSync(path.join(claudeRoot, 'askhost'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH')!;
  process.env[key] = `${claudeRoot}${path.delimiter}${process.env[key]}`;
  fs.mkdirSync(path.join(sys.home, 'hosts'), { recursive: true });
  fs.writeFileSync(path.join(sys.home, 'hosts', 'askhost.json'), JSON.stringify({
    schema: 'synaptome.host/1', id: 'askhost', title: 'Ask host', vendor: 'test', kind: 'cli', lifecycle: 'active', docs: 'https://example.com/docs', checked: '2026-12-22',
    detect: { programs: ['askhost'] }, skills: { user: { dir: '{home}/.askhost/skills' } }, inspect: { mcp: ['mcp'] }, clientNames: ['ask-client'],
  }));
  const ask = async (subject: string, client: string) => {
    setTimeout(() => emit(sys.db, 'mcp.connected', subject, { client, clientVersion: '1', protocol: 'p' }), 200);
    return (await checkHost(sys, { host: 'askhost', scope: 'user', mayRun: true })).handshake;
  };
  expect(await ask('codex', 'codex-mcp-client')).toBeNull();
  expect(await ask('askhost', 'ask-client')).toMatchObject({ client: 'ask-client' });
});

it('goes on when a cached file disappears while it counts', () => {
  setSetting(sys.db, 'service.cacheBudgetMb', 1);
  fs.mkdirSync(sys.paths.cache, { recursive: true });
  for (const f of ['a', 'b']) fs.writeFileSync(path.join(sys.paths.cache, f), 'x');
  const stat = fs.statSync;
  vi.spyOn(fs, 'statSync').mockImplementation(((p: fs.PathLike, o: any) => {
    if (String(p).endsWith(`${path.sep}a`)) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
    return stat(p, o);
  }) as typeof fs.statSync);
  expect(enforceCacheBudget(sys).removed).toBe(0);
});

it('answers a file of the owner that cannot be edited as a conflict, not as an error of the server', async () => {
  const project = path.join(claudeRoot, 'project');
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude', 'settings.local.json'), '{ broken');
  const api = createApi(sys, { claudeRoot, origin: 'tui' });
  await expect(api.call('hosts.plan', { host: 'claude-code', scope: 'project', project })).rejects.toMatchObject({ status: 409 });
});

it('refuses filters of the wrong kind, and keeps the advice of a refused connection', async () => {
  const api = createApi(sys, { claudeRoot, origin: 'tui' });
  for (const [name, args] of [['capabilities.list', { kind: {} }], ['capabilities.list', { minQuality: 'high' }], ['candidates.list', { state: [1] }], ['workflows.runs', { status: {} }], ['graph.get', { statuses: [{}] }], ['workflows.approve', { id: 'r', step: 's', approve: 'no' }]] as const)
    await expect(api.call(name, args), name).rejects.toMatchObject({ status: 400 });
  const project = path.join(claudeRoot, 'project');
  fs.mkdirSync(project);
  const target = { host: 'cursor', scope: 'project', project };
  const { fingerprint } = await api.call('hosts.plan', target);
  await api.call('hosts.connect', { ...target, expect: fingerprint });
  await expect(api.call('hosts.connect', { ...target, expect: fingerprint })).rejects.toMatchObject({ status: 409, code: 'already-connected', hint: expect.stringContaining('disconnect it first') });
});

it('routes a task with the same meaning check that an agent gets, and says when the check failed', async () => {
  const sys = tempSystem();
  upsertCapability(sys, { id: 'a.release-notes', name: 'release-notes', description: 'Write release notes and changelog documentation', kind: 'skill', domain: 'docs' }, { status: 'approved' });
  const task = 'Write the release notes and changelog documentation';
  const api = (gateFor?: any) => createApi(sys, { origin: 'web', gateFor }).call('routing.route', { task });
  expect((await api()).selected).toHaveLength(1);
  expect((await api(async () => ({ filter: (d: any) => ({ ...d, selected: [] }) }))).selected).toEqual([]);
  const failed = await api(async () => Promise.reject(new Error('no model')));
  expect(failed.selected).toHaveLength(1);
  expect(failed.explanation).toContain('meaning check skipped: no model');
  sys.dispose();
});
