import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendSpool, currentOrigin, emit, recentEvents, setOrigin, setSetting, tempSystem } from '@synaptome/core';
import { forgeNew } from '@synaptome/forge';
import { getRun } from '@synaptome/workflow';
import { type ServerHandle, acceptedHosts, backupDatabase, checkHost, createApi, runDiagnostics, schedulePlan, serviceInstallPlan, showsSynaptome, startServer } from '../src/index';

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
  vi.unstubAllGlobals();
  for (const k of Object.keys(process.env)) if (!(k in kept)) delete process.env[k];
  Object.assign(process.env, kept);
  setOrigin('cli');
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

const post = (s: ServerHandle, name: string, chunks: Buffer[], headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: s.port, path: `/api/call/${name}`, method: 'POST', headers: { 'content-type': 'application/json', 'x-synaptome-token': s.token, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    void (async () => {
      for (const c of chunks) {
        req.write(c);
        await new Promise((r) => setTimeout(r, 60));
      }
      req.end();
    })();
  });
const send = (s: ServerHandle, name: string, args: unknown = {}) => post(s, name, [Buffer.from(JSON.stringify(args))]);

function program(name: string, script: string) {
  const dir = fs.mkdtempSync(path.join(claudeRoot, 'bin-'));
  const js = path.join(dir, `${name}.js`);
  fs.writeFileSync(js, script);
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, `${name}.cmd`), `@"${process.execPath}" "${js}" %*\r\n`);
  else fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH')!;
  process.env[key] = `${dir}${path.delimiter}${process.env[key]}`;
}

describe('what a request may say', () => {
  it('keeps a letter whole when it arrives in two pieces', async () => {
    server = await startServer(sys, { port: 0, claudeRoot });
    const body = Buffer.from(JSON.stringify({ reason: 'שלום' }));
    const cut = body.indexOf(Buffer.from('ש')) + 1;
    expect((await post(server, 'autonomy.stop', [body.subarray(0, cut), body.subarray(cut)])).status).toBe(200);
    expect(JSON.stringify((await send(server, 'autonomy.log')).body.data)).toContain('שלום');
  });

  it('refuses a token of other letters like any wrong token', async () => {
    server = await startServer(sys, { port: 0, claudeRoot });
    const odd = Buffer.from('é'.repeat(server.token.length), 'latin1').toString('latin1');
    expect((await post(server, 'system.overview', [Buffer.from('{}')], { 'x-synaptome-token': odd })).status).toBe(401);
  });

  it('knows only its own commands', async () => {
    const api = createApi(sys, { claudeRoot });
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) await expect(api.call(name)).rejects.toMatchObject({ status: 404, code: 'unknown-command' });
  });

  it('never reads a negative limit as no limit', async () => {
    for (let i = 0; i < 260; i++) sys.db.run("INSERT INTO notifications (ts, level, kind, title, body) VALUES ('2026-01-01T00:00:00Z','info','k',?,'b')", `n${i}`);
    const api = createApi(sys, { claudeRoot });
    expect(await api.call('notifications.list', { limit: -1 })).toHaveLength(50);
    expect(await api.call('notifications.list', { limit: 100_000 })).toHaveLength(200);
    sys.db.run("INSERT INTO sources (id, kind, title, official, enabled, created_at) VALUES ('gone','registry','gone',0,1,'2026-01-01')");
    for (let i = 0; i < 14; i++) sys.db.run("INSERT INTO candidates (id, source_id, external_id, kind, name, description, state, rank, rank_reasons, first_seen_at, last_seen_at) VALUES (?,'gone',?,'skill',?,'d','queued',50,'[]','2026-01-01','2026-01-01')", `c${i}`, `e${i}`, `n${i}`);
    expect((await api.call('queue.evaluateNext', { n: -1 })).length).toBeLessThanOrEqual(1);
  });

  it('says which part of a scan request is wrong', async () => {
    const api = createApi(sys, { claudeRoot });
    await expect(api.call('scan.run', { sources: ['nope'] })).rejects.toMatchObject({ status: 404 });
    await expect(api.call('scan.run', { sources: ['mcp-registry'], limit: 'abc' })).rejects.toMatchObject({ status: 400 });
    await expect(api.call('scan.run', { sources: ['mcp-registry'], limit: -3 })).rejects.toMatchObject({ status: 400 });
    expect(sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM scan_runs')!.n).toBe(0);
  });

  it('stores no service setting that is out of range', async () => {
    const api = createApi(sys, { claudeRoot, origin: 'web' });
    for (const [key, value] of [['service.retentionDays', -5], ['service.cacheBudgetMb', -1], ['service.backupsKept', 0], ['discovery.watchTickSeconds', 0]]) await expect(api.call('settings.set', { key, value }), String(key)).rejects.toMatchObject({ status: 400 });
  });

  it('answers a host it does not know with not found', async () => {
    const api = createApi(sys, { claudeRoot });
    await expect(api.call('hosts.check', { host: 'nope', scope: 'user' })).rejects.toMatchObject({ status: 404 });
  });

  it('accepts its own address without a port only on port 80', () => {
    expect(acceptedHosts(80)).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost', '127.0.0.1:80', 'localhost:80']));
    expect(acceptedHosts(4319)).toEqual(['127.0.0.1:4319', 'localhost:4319']);
  });
});

describe('who did it', () => {
  it('leaves the origin of other work in the process alone', async () => {
    setOrigin('watch-process');
    const api = createApi(sys, { claudeRoot, origin: 'web' });
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    const call = api.call('sources.check').catch(() => undefined);
    emit(sys.db, 'test.beside', 'x');
    await call;
    expect(currentOrigin()).toBe('watch-process');
    expect(sys.db.get<{ origin: string }>("SELECT origin FROM events WHERE type='test.beside'")!.origin).toBe('watch-process');
  });

  it('lets anyone tighten the budget of a source, and only the owner loosen it', async () => {
    const web = createApi(sys, { claudeRoot, origin: 'web' });
    await web.call('sources.setBudget', { id: 'mcp-registry', scansPerDay: 5 });
    await web.call('sources.setBudget', { id: 'mcp-registry', scansPerDay: 2 });
    await expect(web.call('sources.setBudget', { id: 'mcp-registry', scansPerDay: 9 })).rejects.toMatchObject({ status: 403 });
    await expect(web.call('sources.setBudget', { id: 'mcp-registry' })).rejects.toMatchObject({ status: 403 });
    await createApi(sys, { claudeRoot, origin: 'tui' }).call('sources.setBudget', { id: 'mcp-registry', scansPerDay: 9 });
  });

  it('checks only the sources that may be contacted', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(String(url));
      throw new Error('offline');
    });
    const api = createApi(sys, { claudeRoot, origin: 'web' });
    for (const s of await api.call('sources.list')) await api.call('sources.setEnabled', { id: s.id, enabled: false });
    await api.call('sources.check');
    expect(asked).toEqual([]);
  });
});

describe('stopping', () => {
  const waiting = { id: 'w.slow', version: '1', title: 'T', description: 'd', inputs: {}, permissions: [], steps: [{ id: 'a', kind: 'noop', with: { sleepMs: 60_000 }, onInterrupt: 'retry' }] };

  it('ends the work in progress, records it, and takes no new work', async () => {
    process.env.SYNAPTOME_SCAN_STOP_MS = '100';
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      String(url).startsWith('http://127.0.0.1') ? real(url, init) : new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))));
    fs.mkdirSync(path.join(sys.home, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(sys.home, 'workflows', 'w.json'), JSON.stringify(waiting));
    server = await startServer(sys, { port: 0, claudeRoot });
    const scan = send(server, 'scan.run', { sources: ['mcp-registry'] }).catch((e) => e);
    const { runId } = (await send(server, 'workflows.start', { workflow: 'w.slow' })).body.data;
    const row = () => sys.db.get<{ status: string; finished_at: string | null }>('SELECT status, finished_at FROM scan_runs ORDER BY id DESC LIMIT 1');
    await vi.waitFor(() => expect(row()?.status).toBe('running'), { timeout: 5000 });
    await vi.waitFor(() => expect(getRun(sys, runId)!.steps[0].status).toBe('running'), { timeout: 5000 });
    const t0 = Date.now();
    const closing = server.close();
    server = undefined;
    await closing;
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(row()).toMatchObject({ status: 'failed', finished_at: expect.any(String) });
    expect(getRun(sys, runId)!.status).not.toBe('cancelled');
    expect(sys.db.get<{ owner_pid: number | null }>('SELECT owner_pid FROM workflow_runs WHERE id=?', runId)!.owner_pid).toBeNull();
    await scan;
  });

  it('ends the model call of a draft that is being written', async () => {
    let asked: AbortSignal | undefined;
    const model = { id: 'slow', title: 'Slow', availability: async () => ({ available: true, authenticated: true, detail: 'up' }), complete: ({ signal }: { signal?: AbortSignal }) => new Promise((resolve) => {
      asked = signal;
      signal?.addEventListener('abort', () => resolve({ ok: false, text: '', error: 'stopped', ms: 1 }));
      setTimeout(() => resolve({ ok: false, text: '', error: 'too late', ms: 1 }), 3000).unref();
    }) };
    const api = createApi(sys, { claudeRoot, model: model as any });
    const c = forgeNew(sys, { gap: 'invoice export', name: 'invoice-export' });
    const writing = api.call('forge.author', { id: c.id }, undefined as any).catch((e) => e);
    await vi.waitFor(() => expect(asked).toBeDefined(), { timeout: 2000 }).catch(() => undefined);
    await api.close();
    expect(asked?.aborted).toBe(true);
    await writing;
  });

  it('refuses a command after it began to stop', async () => {
    const api = createApi(sys, { claudeRoot });
    await api.close();
    await expect(api.call('system.overview')).rejects.toMatchObject({ status: 503, code: 'stopping' });
  });

  it('collects nothing when it could not start', async () => {
    const other = net.createServer();
    const port = await new Promise<number>((r) => other.listen(0, '127.0.0.1', () => r((other.address() as net.AddressInfo).port)));
    await expect(startServer(sys, { port, claudeRoot })).rejects.toMatchObject({ code: 'EADDRINUSE' });
    appendSpool(sys.home, { ts: new Date().toISOString(), sid: 's-1', host: 'claude-code', ev: 'session-start' });
    await new Promise((r) => setTimeout(r, 1500));
    expect(recentEvents(sys.db, 50).filter((e) => e.type.startsWith('host.'))).toEqual([]);
    await new Promise((r) => other.close(r));
  });
});

describe('daily backup', () => {
  const now = new Date('2026-11-12T12:00:00Z');
  const file = () => path.join(sys.paths.backups, 'synaptome-daily-2026-11-12.db');

  it('replaces a copy that is not whole', () => {
    fs.mkdirSync(sys.paths.backups, { recursive: true });
    fs.writeFileSync(file(), 'SQLite format 3, partly');
    expect(backupDatabase(sys, now).file).toBe(file());
    const copy = new DatabaseSync(file(), { readOnly: true });
    expect(copy.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
    copy.close();
    expect(fs.readdirSync(sys.paths.backups)).toEqual([path.basename(file())]);
  });

  it('always keeps the newest copy', () => {
    setSetting(sys.db, 'service.backupsKept', 1);
    sys.db.run("UPDATE settings SET value='0' WHERE key='service.backupsKept'");
    expect(backupDatabase(sys, now).file).toBe(file());
    expect(fs.existsSync(file())).toBe(true);
  });
});

describe('asking a host what it loaded', () => {
  const ok = (output: string) => showsSynaptome({ status: 0, output });

  it('reads an entry, not the word', () => {
    expect(ok('synaptome: node C:\\x\\synaptome.mjs --home C:\\h mcp - ✓ Connected')).toBe(true);
    expect(ok('● ✓ synaptome connected\n    node /x/synaptome.mjs mcp')).toBe(true);
    expect(ok('extensions:\n  synaptome:\n    enabled: true')).toBe(true);
    expect(ok('[{"name":"synaptome","enabled":true,"transport":{"command":"node","args":["/x/synaptome.mjs"]}}]')).toBe(true);
    expect(ok('{"mcpServers":{"synaptome":{"command":"node"}}}')).toBe(true);
    expect(ok('{"skills":[{"name":"broken","error":"failed"},{"name":"synaptome","path":"/x"}]}')).toBe(true);
    expect(ok('[{"role":"developer","text":"## Skills\\n- synaptome: Route a task (file: /p/.agents/skills/synaptome/SKILL.md)\\n- other: report an error"}]')).toBe(true);
    expect(showsSynaptome({ status: 3, output: 'synaptome: node x - ✓ Connected' })).toBe(false);
    expect(showsSynaptome({ status: null, output: 'synaptome' })).toBe(false);
    expect(ok('error: cannot read C:\\work\\synaptome\\config.json')).toBe(false);
    expect(ok('No MCP servers configured in /home/me/synaptome/.mcp.json')).toBe(false);
    expect(ok('synaptome: failed to connect')).toBe(false);
    expect(ok('synaptome: node x.mjs mcp - ✗ Failed to connect')).toBe(false);
    expect(ok('● ✗ synaptome failed\n    MCP error -32000')).toBe(false);
    expect(ok('[{"name":"synaptome","status":"error"}]')).toBe(false);
    expect(ok('[{"name":"synaptome","enabled":false}]')).toBe(false);
    expect(ok('{"mcpServers":{"synaptome":{"command":"node","connected":false}}}')).toBe(false);
    expect(ok('[]')).toBe(false);
  });

  it('keeps the rest of the process working while the host answers', async () => {
    program('slowhost', "setTimeout(() => console.log('synaptome: connected'), 700)");
    fs.mkdirSync(path.join(sys.home, 'hosts'), { recursive: true });
    fs.writeFileSync(path.join(sys.home, 'hosts', 'slowhost.json'), JSON.stringify({
      schema: 'synaptome.host/1', id: 'slowhost', title: 'Slow host', vendor: 'test', kind: 'cli', lifecycle: 'active', docs: 'https://example.com/docs', checked: '2026-12-22',
      detect: { programs: ['slowhost'] }, skills: { user: { dir: '{home}/.slowhost/skills' } }, inspect: { mcp: ['mcp'], skills: ['skills'] },
    }));
    let ticks = 0;
    const t = setInterval(() => ticks++, 50);
    const r = await checkHost(sys, { host: 'slowhost', scope: 'user', mayRun: true });
    clearInterval(t);
    expect(r.checks.map((c) => [c.what, c.sees])).toEqual([['mcp', true], ['skills', true]]);
    expect(ticks).toBeGreaterThan(10);
  });
});

describe('what it prints for the owner', () => {
  it('starts at logon, on battery, without an end after three days, and says that it needs an administrator', () => {
    const p = serviceInstallPlan("C:\\Users\\O'Neil\\home");
    expect(p.create).toMatch(/-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
    expect(p.create).toMatch(/-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries/);
    expect(p.create).toMatch(/-AtLogOn/);
    expect(p.create).toContain("O''Neil");
    expect(p.note).toMatch(/administrator/i);
  });

  it('shows the hourly task it would register, for this home and this copy of the program', () => {
    process.env.SYNAPTOME_LAUNCHER = path.join(claudeRoot, 'synaptome.mjs');
    const home = path.join(claudeRoot, "100% O'Neil home");
    const plan = schedulePlan(home);
    expect(plan).toHaveLength(1);
    const { create, remove } = plan[0].windows;
    expect(create).toMatch(/^Register-ScheduledTask .*-TaskName 'Synaptome Scheduler' /);
    expect(create).toMatch(/-RepetitionInterval \(New-TimeSpan -Hours 1\)/);
    expect(create).toContain(`-Argument '"${process.env.SYNAPTOME_LAUNCHER}" --home "${home.replace("'", "''")}" scheduler run --once'`);
    expect(remove).toContain("-TaskName 'Synaptome Scheduler'");
    expect(plan[0].cron).toMatch(/^0 \* \* \* \* '.*' '.*synaptome\.mjs' --home '.*100\\% O'\\''Neil home' scheduler run --once$/);
  });

  it('does not wait forever for the GitHub program', () => {
    program('gh', 'setTimeout(() => undefined, 60_000)');
    const t0 = Date.now();
    const d = runDiagnostics(sys).find((x) => x.id === 'github-auth')!;
    expect(d.status).toBe('warn');
    expect(d.detail).toMatch(/did not answer/);
    expect(Date.now() - t0).toBeLessThan(15_000);
  });
});
