import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { createMcpRegistryConnector } from '../src/index';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const PAGES = 30;
const PER = 10;

/** A local MCP registry: page i holds servers i*10..i*10+9, the cursor of page i is "c<i>". */
function fakeRegistry(o: { onPage?: (i: number, res: http.ServerResponse) => boolean; delayMs?: number } = {}) {
  const requested: string[] = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.searchParams.get('limit') === '1') {
      res.end(JSON.stringify({ servers: [], metadata: {} }));
      return;
    }
    const cursor = u.searchParams.get('cursor') ?? '';
    requested.push(cursor);
    const i = cursor ? Number(cursor.slice(1)) : 0;
    if (o.onPage && !o.onPage(i, res)) return; // the test decided not to answer (the child is being killed)
    const servers = Array.from({ length: PER }, (_, k) => ({ server: { name: `io.github.acme/server-${i * PER + k}`, description: `Server ${i * PER + k}`, version: '1.0.0', repository: { url: `https://github.com/acme/server-${i * PER + k}` } }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', publishedAt: '2026-11-01T00:00:00Z' } } }));
    const body = JSON.stringify({ servers, metadata: i + 1 < PAGES ? { nextCursor: `c${i + 1}` } : {} });
    setTimeout(() => res.end(body), o.delayMs ?? 0);
  });
  return new Promise<{ base: string; requested: string[]; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${(server.address() as any).port}`, requested, close: () => server.close() })),
  );
}

let sys: ReturnType<typeof tempSystem> | undefined;
let stopServer: (() => void) | undefined;
afterEach(() => {
  sys?.dispose();
  stopServer?.();
  sys = undefined;
  stopServer = undefined;
});

const rows = () => sys!.db.get<{ n: number; d: number }>("SELECT COUNT(*) n, COUNT(DISTINCT external_id) d FROM candidates WHERE source_id='mcp-registry'")!;
const checkpoint = () => JSON.parse(sys!.db.get<{ cursor: string }>("SELECT cursor FROM sources WHERE id='mcp-registry'")?.cursor ?? 'null');

describe('full sync checkpoints (M4.5)', () => {
  it('a full sync stopped on request keeps its pages and the next full scan resumes there; nothing lost or duplicated', async () => {
    sys = tempSystem();
    const stop = new AbortController();
    const reg0 = await fakeRegistry({ onPage: (i) => (i === 7 && stop.abort(), true) });
    stopServer = reg0.close;
    const reg = new ConnectorRegistry().register(createMcpRegistryConnector({ base: reg0.base, fetchImpl: globalThis.fetch as any }));
    syncSources(sys, reg);
    const first = await scan(sys, reg.get('mcp-registry'), { mode: 'full', signal: stop.signal });
    expect(first.status).toBe('partial');
    expect(first.error).toMatch(/stopped on request/);
    expect(rows()).toEqual({ n: 80, d: 80 }); // pages 0..7 stored
    expect(checkpoint().fullResume).toBe('c8');
    reg0.requested.length = 0;
    const second = await scan(sys, reg.get('mcp-registry'), { mode: 'full' });
    expect(second.status).toBe('completed');
    expect(reg0.requested[0]).toBe('c8'); // resumed, not restarted
    expect(second.notes.join(' ')).toMatch(/resumed after an interruption; 30 page\(s\) in all/);
    expect(rows()).toEqual({ n: 300, d: 300 });
    expect(checkpoint().fullResume).toBeUndefined();
  }, 30_000);

  it('a process killed mid-walk: committed pages and their checkpoint agree, and the walk resumes after the last one', async () => {
    sys = tempSystem();
    let child: ReturnType<typeof spawn> | undefined;
    let killedAt = -1;
    const reg0 = await fakeRegistry({
      delayMs: 20,
      onPage: (i) => {
        if (i === 13 && child && killedAt < 0) {
          killedAt = i;
          child.kill('SIGKILL'); // abrupt: no finally, no graceful stop
          return false;
        }
        return true;
      },
    });
    stopServer = reg0.close;
    const env = { ...process.env, TSX_TSCONFIG_PATH: path.join(ROOT, 'tsconfig.json'), NODE_NO_WARNINGS: '1' };
    child = spawn(process.execPath, ['--import', 'tsx', path.join(__dirname, 'fixtures', 'registry-child.ts'), sys.paths.home, reg0.base], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.on('data', (d) => (out += String(d)));
    child.stderr!.on('data', (d) => (out += String(d)));
    await new Promise((r) => child!.on('close', r));
    expect(killedAt, out).toBe(13);
    expect(out).not.toMatch(/finished/);
    const before = rows();
    expect(before.n).toBe(before.d);
    expect(before.n % PER).toBe(0); // only whole pages were committed
    expect(before.n).toBeGreaterThanOrEqual(PER * 10);
    expect(checkpoint().fullResume).toBe(`c${before.n / PER}`); // the checkpoint is exactly after the last committed page
    // Resume in a new process (here: this one).
    reg0.requested.length = 0;
    const reg = new ConnectorRegistry().register(createMcpRegistryConnector({ base: reg0.base, fetchImpl: globalThis.fetch as any }));
    syncSources(sys, reg);
    const r = await scan(sys, reg.get('mcp-registry'), { mode: 'full' });
    expect(r.status).toBe('completed');
    expect(reg0.requested[0]).toBe(`c${before.n / PER}`);
    expect(reg0.requested).toHaveLength(PAGES - before.n / PER);
    expect(rows()).toEqual({ n: PAGES * PER, d: PAGES * PER });
    // The killed scan run is left 'running' by the dead process; the watch plan treats it as interrupted.
    expect(sys.db.get<any>("SELECT COUNT(*) n FROM scan_runs WHERE source_id='mcp-registry' AND status='completed' AND mode='full'").n).toBe(1);
  }, 60_000);
});
