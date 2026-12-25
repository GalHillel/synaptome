import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setSetting, tempSystem, upsertCapability } from '@synaptome/core';
import { createApi, runDiagnostics } from '@synaptome/service';
import { routeForHook } from '../src/hook-route';
import { meaningFor, wakeRanker } from '../src/meaning';
import { runRanker } from '../src/ranker';
import { readNote, stopRanker, writeNote } from '../src/ranker-client';

const BILLS = /invoice|חשבונית/i;
const PICTURES = /picture|album/i;
let sys: ReturnType<typeof tempSystem>;
let running: Promise<void> | undefined;
beforeEach(() => {
  sys = tempSystem();
  setSetting(sys.db, 'routing.meaning.waitMs', 5000);
  for (const [id, description] of [['bills', 'Prepare an invoice for a customer'], ['album', 'Sort the pictures of a family']])
    upsertCapability(sys, { id: `t.${id}`, name: id, description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved' });
});
afterEach(async () => {
  fs.rmSync(path.join(sys.home, 'ranker.json'), { force: true });
  await running;
  running = undefined;
  vi.unstubAllEnvs();
  sys.dispose();
});
const start = async () => {
  running = runRanker(sys, { model: 'm', idleMs: 60_000, open: async () => ({ encode: async (t) => Float32Array.from(BILLS.test(t) ? [1, 0, 0] : PICTURES.test(t) ? [0, 1, 0] : [0, 0, 1]), close: async () => undefined }) });
  while (sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM skill_meanings')!.n < 2 || !readNote(sys.home)?.port) await sleep(20);
};
const HEBREW = 'תכין בבקשה חשבונית מסודרת בשביל הלקוח החדש שלנו';
const told = async (text: string) => (await routeForHook(sys.home, { text, host: { id: 'x', event: 'e', plain: true } }, performance.now())).output ?? '';

it('a request in Hebrew reaches an English skill in the hook, by words alone it does not', async () => {
  expect(await told('תסדר לי את הניירת הזאת מהר ככל האפשר בבקשה')).toBe('');
  await start();
  const text = await told(HEBREW);
  expect(text).toContain('t.bills');
  expect(text).toContain('not verified for this task');
  const { host_context } = sys.db.get<any>('SELECT * FROM route_decisions ORDER BY id DESC LIMIT 1');
  expect(host_context ?? JSON.stringify(sys.db.all('SELECT * FROM route_decisions ORDER BY id DESC LIMIT 1'))).toContain('gateMs');
});

it('the dashboard routes with the same ranking', async () => {
  await start();
  const d = await createApi(sys, { origin: 'web', gateFor: meaningFor }).call('routing.route', { task: HEBREW });
  expect([...d.selected.map((s: any) => s.capabilityId), ...d.near.map((n: any) => n.capabilityId)][0]).toBe('t.bills');
});

it('nothing is asked or started when the ranking is turned off', async () => {
  await start();
  setSetting(sys.db, 'routing.meaning.enabled', false);
  vi.stubEnv('SYNAPTOME_RANKER', 'on');
  expect(await meaningFor(sys, HEBREW)).toBeNull();
  expect(wakeRanker(sys, path.join(sys.home, 'launcher.mjs'))).toBe(false);
  expect(runDiagnostics(sys).find((x) => x.id === 'meaning')).toMatchObject({ status: 'ok', detail: expect.stringContaining('turned off') });
});

it('the health check says when the encoder is missing', () => {
  vi.stubEnv('SYNAPTOME_ENCODER', path.join(sys.home, 'nowhere'));
  expect(runDiagnostics(sys).find((x) => x.id === 'meaning')).toMatchObject({ status: 'warn', detail: expect.stringContaining('the encoder is not installed') });
});

it('stopping the process waits until it is gone, and forgets one that failed', async () => {
  const child = (await import('node:child_process')).spawn(process.execPath, ['-e', "const fs=require('node:fs');setInterval(()=>fs.existsSync(process.argv[1])||process.exit(),50)", path.join(sys.home, 'ranker.json')], { stdio: 'ignore' });
  const note = { pid: child.pid!, at: Date.now(), secret: 's', version: '1' };
  writeNote(sys.home, note);
  await stopRanker(sys.home);
  expect(readNote(sys.home)).toBeNull();
  expect(() => process.kill(child.pid!, 0)).toThrow();
  writeNote(sys.home, { ...note, pid: process.pid, problem: 'x' });
  await stopRanker(sys.home);
  expect(readNote(sys.home)).toBeNull();
  await stopRanker(sys.home);
});
