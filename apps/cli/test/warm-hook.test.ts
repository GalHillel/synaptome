import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PRODUCT, setSetting, tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { answerFor } from '../src/hook';
import { ENCODER } from '@synaptome/language';
import { runRanker } from '../src/ranker';
import { type HookRequest, askHookAnswer, onLines, proofOf, readNote, sendLine, writeNote } from '../src/ranker-client';

const HEBREW = 'תכין בבקשה חשבונית מסודרת בשביל הלקוח החדש שלנו';
const ENGLISH = 'Prepare an invoice for a customer of the shop, with the tax in a line of its own';
let sys: ReturnType<typeof tempSystem>;
let running: Promise<void> | undefined;
let mayAnswer: Promise<void> | undefined;
let servers: net.Server[];

beforeEach(() => {
  sys = tempSystem();
  mayAnswer = undefined;
  servers = [];
  setSetting(sys.db, 'routing.meaning.waitMs', 5000);
  for (const [id, description] of [['bills', 'Prepare an invoice for a customer'], ['album', 'Sort the pictures of a family']])
    upsertCapability(sys, { id: `t.${id}`, name: id, description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved' });
});
afterEach(async () => {
  fs.rmSync(path.join(sys.home, 'ranker.json'), { force: true });
  await running;
  running = undefined;
  for (const s of servers) s.close();
  vi.unstubAllEnvs();
  sys.dispose();
});

const subject = (text: string) => Float32Array.from(/invoice|חשבונית/i.test(text) ? [1, 0, 0] : /pictures/.test(text) ? [0, 1, 0] : [0, 0, 1]);
const start = async (model = 'm', vectorOf = subject) => {
  const encode = async (text: string) => {
    await mayAnswer;
    return vectorOf(text);
  };
  running = runRanker(sys, { model, idleMs: 60_000, open: async () => ({ encode, close: async () => undefined }) });
  while (sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM skill_meanings')!.n < 2 || !readNote(sys.home)?.port) await sleep(20);
};
const request = (text: string): HookRequest => ({ text, launcher: 'C:\\tools\\synaptome.mjs', session: { id: 's1', project: sys.home }, host: { id: 'codex', event: 'UserPromptSubmit', plain: true } });
const decisions = () => sys.db.all<{ task: string; analysis: string }>('SELECT task, analysis FROM route_decisions ORDER BY id');
const metrics = () => JSON.parse(decisions().at(-1)!.analysis).metrics;
const spooled = () => fs.readdirSync(path.join(sys.home, 'spool'), { recursive: true }).map((f) => path.join(sys.home, 'spool', String(f))).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('');

it('the running process answers the hook in full: one decision, its measures and the event of the session', async () => {
  await start();
  const reply: any = await askHookAnswer(sys.home, request(HEBREW), 700);
  expect(reply.answer.output).toContain('t.bills');
  expect(reply.answer.output).toContain('C:/tools/synaptome.mjs');
  expect(decisions().map((d) => d.task)).toEqual([HEBREW]);
  expect(metrics().hookMs).toBeGreaterThanOrEqual(700);
  expect(metrics().gateMs).toBeLessThan(700);
  expect(spooled()).toMatch(/"host":"codex".*"ev":"prompt"/);
});

it('gives the closest part of a skill that is clearly the right one, and names the skill to the person', async () => {
  const content = '---\nname: bills\ndescription: Prepare an invoice for a customer\n---\n# Pictures\nSort the pictures of the shop by the day they were taken.\n# Tax\nWrite the tax of the invoice in a line of its own, under the sum.\n';
  const snapshot = writeSnapshot(sys, 't.bills', [{ path: 'SKILL.md', content, size: content.length }]);
  upsertCapability(sys, { id: 't.bills', name: 'bills', description: 'Prepare an invoice for a customer', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved', ...snapshot });
  await start();
  const { output, notes } = await answerFor(sys.home, { ...request(HEBREW), host: { id: 'codex', event: 'UserPromptSubmit', plain: false } }, performance.now());
  const { systemMessage, hookSpecificOutput } = JSON.parse(output!);
  expect(systemMessage).toMatch(/^Synaptome: .*: bills$/);
  expect(hookSpecificOutput.additionalContext).toMatch(/<skill-part name="bills">\n[^<]*# Tax\nWrite the tax/);
  expect(notes).toEqual([]);
  expect(metrics().offered).toEqual(['t.bills']);
  expect(sys.db.get('SELECT capability_id id, decision_id d FROM activations')).toEqual({ id: 't.bills', d: 1 });
});

it('adds nothing to a small step, also when a skill is close to it, and tells the person that none is needed', async () => {
  const { weights } = JSON.parse(fs.readFileSync(path.resolve('packages/language/data/small-step-weights.json'), 'utf8')) as { weights: number[] };
  const length = Math.hypot(...weights);
  await start(ENCODER, () => Float32Array.from(weights, (w) => w / length));
  const say = async (text: string) => JSON.parse((await answerFor(sys.home, { ...request(text), host: { id: 'codex', event: 'UserPromptSubmit', plain: false } }, performance.now())).output!);
  const small = await say('Change the invoice number to 7');
  expect(small.hookSpecificOutput).toBeUndefined();
  expect(small.systemMessage).toMatch(/^Synaptome: /);
  expect(small.systemMessage).not.toContain('bills');
  expect(JSON.parse(decisions()[0].analysis).intent.kind).toBe('trivial');
  expect((await say(ENGLISH.repeat(2))).hookSpecificOutput.additionalContext).toContain('t.bills');
});

it('reads Hebrew that was written in Latin letters, and keeps the request as the person wrote it', async () => {
  const latin = 'tachin li cheshbonit la lakoach bevakasha';
  await start();
  const reply: any = await askHookAnswer(sys.home, request(latin), 0);
  expect(reply.answer.output).toContain('t.bills');
  expect(decisions().map((d) => d.task)).toEqual([latin]);
});

it('gives the same text as the hook on its own', async () => {
  await start();
  const warm = await answerFor(sys.home, request(ENGLISH), performance.now());
  const number = decisions().length;
  vi.resetModules();
  const { routeForHook } = await import('../src/hook-route');
  const own = await routeForHook(sys.home, request(ENGLISH), performance.now());
  const plain = (text: string | null) => text!.replace(/(decision #?|--decision )\d+/g, '$1N');
  expect(number).toBe(1);
  expect(plain(own.output)).toBe(plain(warm.output));
});

it('a process that is too slow stores nothing, and the hook decides by words without asking again', async () => {
  await start();
  writeNote(sys.home, { ...readNote(sys.home)!, waitMs: 60 });
  let answerNow = () => {};
  mayAnswer = new Promise((resolve) => { answerNow = resolve; });
  const answer = await answerFor(sys.home, request(ENGLISH), performance.now());
  expect(answer.closed).toBeUndefined();
  answerNow();
  await sleep(600);
  expect(decisions().map((d) => d.task)).toEqual([ENGLISH]);
  expect(metrics().gateMs).toBeUndefined();
});

it('with the ranking turned off the running process refuses, and the hook works by itself', async () => {
  await start();
  setSetting(sys.db, 'routing.meaning.enabled', false);
  expect(await askHookAnswer(sys.home, request(ENGLISH), 0)).toEqual({ late: false });
  expect(decisions()).toEqual([]);
  await answerFor(sys.home, request(ENGLISH), performance.now());
  expect(decisions()).toHaveLength(1);
});

it('says why when the database is locked and there is nothing to deliver', async () => {
  await start();
  const other = new DatabaseSync(path.join(sys.home, PRODUCT.dbFile));
  other.exec('BEGIN IMMEDIATE');
  try {
    await expect(answerFor(sys.home, request('Tell me something about the weather in the mountains of Peru'), performance.now())).rejects.toMatchObject({ message: expect.stringMatching(/locked|busy/), errcode: expect.any(Number) });
  } finally {
    other.exec('ROLLBACK');
    other.close();
  }
});

it('keeps a skill that words chose and whose meaning was not learned yet', async () => {
  upsertCapability(sys, { id: 't.fastapi-patterns', name: 'fastapi-patterns', description: 'Patterns for FastAPI services: routers, dependencies, response models.', kind: 'skill', domain: 'backend', entryFile: 'SKILL.md' } as any, { status: 'approved' });
  await start();
  while (!sys.db.get("SELECT 1 FROM skill_meanings WHERE capability_id = 't.fastapi-patterns'")) await sleep(20);
  sys.db.run("DELETE FROM skill_meanings WHERE capability_id = 't.fastapi-patterns'");
  const { output } = await answerFor(sys.home, request('Build a FastAPI service in Python with response models for the routers of the orders'), performance.now());
  expect(output).toContain('t.fastapi-patterns');
  expect(metrics().gateMs).toBeDefined();
});

it('writes down why the running process gave no decision, and the hook still answers', async () => {
  await start('m', (text) => {
    if (text === ENGLISH) throw new Error('the model stopped');
    return subject(text);
  });
  const answer = await answerFor(sys.home, request(ENGLISH), performance.now());
  expect(answer.output).toContain('bills');
  expect(fs.readFileSync(path.join(sys.home, 'logs', 'hook.log'), 'utf8')).toMatch(/problem ranking by meaning gave no decision: the model stopped/);
});

it('delivers a skill that was found although its decision cannot be stored', async () => {
  await start();
  const other = new DatabaseSync(path.join(sys.home, PRODUCT.dbFile));
  other.exec('BEGIN IMMEDIATE');
  try {
    const { output, notes } = await answerFor(sys.home, request(HEBREW), performance.now());
    expect(output).toContain('t.bills');
    expect(notes.map((n) => n.message).join()).toContain('the decision was not stored');
  } finally {
    other.exec('ROLLBACK');
    other.close();
  }
});

it('does nothing for a program that does not know the secret, whatever it asks for', async () => {
  await start();
  const { port } = readNote(sys.home)!;
  for (const messages of [[{ take: true }], [{ hook: request(ENGLISH) }], [{ nonce: 'n' }, { proof: proofOf('guess', 'asks', 'n'), hook: request(ENGLISH) }, { take: true }]]) {
    const heard: any[] = [];
    await new Promise<void>((resolve) => {
      const socket = net.connect({ port: port!, host: '127.0.0.1' }).on('close', () => resolve()).on('error', () => undefined);
      onLines(socket, 1 << 20, (m) => heard.push(m));
      for (const m of messages) sendLine(socket, m);
    });
    expect(JSON.stringify(heard)).not.toMatch(/ready|answer/);
  }
  expect(decisions()).toEqual([]);
});

it('takes a decision only once, and only when the hook still waits for it', async () => {
  await start();
  const { port, secret } = readNote(sys.home)!;
  const heard: any[] = [];
  const socket = net.connect({ port: port!, host: '127.0.0.1' }).on('error', () => undefined);
  onLines(socket, 1 << 20, (m) => {
    heard.push(m);
    if (m.nonce) sendLine(socket, { proof: proofOf(secret, 'asks', m.nonce), hook: request(ENGLISH), elapsed: 0 });
  });
  sendLine(socket, { nonce: 'n' });
  while (!heard.some((m) => m.ready)) await sleep(10);
  await sleep(100);
  expect(decisions()).toEqual([]);
  const closed = new Promise((resolve) => socket.on('close', resolve));
  sendLine(socket, { take: true });
  sendLine(socket, { take: true });
  await closed;
  expect(decisions()).toHaveLength(1);
});

it('the hook falls back when a process says it is ready and then never delivers', async () => {
  const server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    onLines(socket, 1 << 20, (m) => sendLine(socket, m.nonce ? { proof: proofOf('s', 'answers', m.nonce), nonce: 'n' } : m.hook ? { ready: true } : {}));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  writeNote(sys.home, { pid: process.pid, at: Date.now(), secret: 's', version: PRODUCT.version, waitMs: 200, port: (server.address() as net.AddressInfo).port });
  expect(await askHookAnswer(sys.home, request(ENGLISH), 0)).toEqual({ late: true });
});

const OTHER_PROCESS = `
const { parentPort } = require('node:worker_threads');
const { createHmac } = require('node:crypto');
const server = require('node:net').createServer((socket) => {
  const say = (message) => socket.write(JSON.stringify(message) + '\\n');
  socket.setEncoding('utf8').on('error', () => undefined).on('data', (text) => {
    const m = JSON.parse(text);
    if (m.nonce) return say({ proof: createHmac('sha256', 's').update('answers\\0' + m.nonce).digest('hex'), nonce: 'n' });
    if (m.hook) parentPort.postMessage('asked');
    if (m.hook) return setTimeout(say, 40, { ready: true });
    say({ answer: { output: 'in time', notes: [] } });
  });
});
server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));`;

it('the hook does its other work after it asked, and still hears an answer that came during that work', async () => {
  const other = new Worker(OTHER_PROCESS, { eval: true });
  try {
    const port = await new Promise<number>((resolve) => other.once('message', resolve));
    const asked = new Promise((resolve) => other.once('message', resolve));
    writeNote(sys.home, { pid: process.pid, at: Date.now(), secret: 's', version: PRODUCT.version, waitMs: 100, port });
    let times = 0;
    const work = () => setTimeout(() => {
      times++;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    }, 1);
    expect(await askHookAnswer(sys.home, request(ENGLISH), 0, work)).toEqual({ answer: { output: 'in time', notes: [] } });
    expect([await asked, times]).toEqual(['asked', 1]);
  } finally {
    await other.terminate();
  }
});
