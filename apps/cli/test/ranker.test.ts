import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT, setSetting, tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { askRanker, askShortList, isProof, proofOf, rankerNeeded, readNote, startRanker, writeNote } from '../src/ranker-client';
import { type Encodes, learnAll, runRanker } from '../src/ranker';

const SUBJECTS = [/release|גרסה/i, /invoice|חשבונית/i, /photo|תמונה/i];
let sys: ReturnType<typeof tempSystem>;
let running: Promise<void>[];
let closed: number;
const encoder = (): Encodes => ({
  encode: async (text) => Float32Array.from([...SUBJECTS.map((s) => (s.test(text) ? 1 : 0)), 0.2]),
  close: async () => void closed++,
});
const start = (o: { idleMs?: number; open?: () => Promise<Encodes> } = {}) => {
  const run = runRanker(sys, { model: 'm', idleMs: o.idleMs ?? 60_000, open: o.open ?? (async () => encoder()) });
  running.push(run);
  return run;
};
const until = async (done: () => unknown) => {
  for (let i = 0; i < 400 && !(await done()); i++) await sleep(20);
  expect(await done()).toBeTruthy();
};
const ready = () => until(() => readNote(sys.home)?.port);
const learned = (n: number) => until(() => sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM skill_meanings')!.n === n);
const ask = async (text: string, waitMs = 5000) => (await askRanker(sys.home, text, 2, waitMs))?.map((m) => m.capabilityId);
const hookLog = () => fs.readFileSync(path.join(sys.home, 'logs', 'hook.log'), 'utf8');
const add = (id: string, description: string, body = '') => {
  const files = [{ path: 'SKILL.md', content: `---\nname: ${id}\ndescription: ${description}\n---\n${body}`, size: 1 }];
  upsertCapability(sys, { id: `t.${id}`, name: id, description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved', ...writeSnapshot(sys, `t.${id}`, files) });
};

beforeEach(() => {
  sys = tempSystem();
  running = [];
  closed = 0;
});
afterEach(async () => {
  fs.rmSync(path.join(sys.home, 'ranker.json'), { force: true });
  await Promise.all(running);
  sys.dispose();
});

describe('the process that ranks skills by meaning', () => {
  it('learns the skills with their text, also those added later, and answers in another language', async () => {
    add('notes', 'Write release notes from merged changes');
    add('album', 'Keep everything of a family in one place', '# Pictures\nSort every photo by the day on which it was taken.');
    start();
    await learned(2);
    expect(await ask('כתוב מה חדש בגרסה הזו')).toEqual(['t.notes', 't.album']);
    expect(await ask('תמונה')).toEqual(['t.album', 't.notes']);
    add('bill', 'Prepare an invoice for a customer');
    await learned(3);
    expect((await ask('חשבונית'))![0]).toBe('t.bill');
  });

  it('has nothing left to learn after everything was learned at once, and then the encoder is not opened', async () => {
    add('notes', 'Write release notes from merged changes');
    add('album', 'Keep every photo of a family in one place');
    const kept = () => sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM skill_meanings')!.n;
    expect(await learnAll(sys, 'm', async () => encoder())).toBe(2);
    expect([kept(), closed]).toEqual([2, 1]);
    expect(await learnAll(sys, 'm', async () => { throw new Error('not needed'); })).toBe(0);
    add('bill', 'Prepare an invoice for a customer');
    await expect(learnAll(sys, 'm', async () => ({ ...encoder(), encode: async () => { throw new Error('cannot be read'); } }))).rejects.toThrow('cannot be read');
    expect([kept(), closed]).toEqual([2, 2]);
  });

  it('ranks a request in another language by its own words and by their English reading, and an English one only once', async () => {
    add('notes', 'Write release notes from merged changes');
    add('album', 'Keep every photo of a family in one place');
    const heard: string[] = [];
    const first = /^תמונה/;
    start({ open: async () => ({ ...encoder(), encode: async (text) => { heard.push(text); return first.test(text) ? Float32Array.from([1, 0, 0, 0.2]) : encoder().encode(text.replace('image', 'photo')); } }) });
    await learned(2);
    heard.length = 0;
    const [own, english] = await Promise.all([askRanker(sys.home, 'תמונה', 2, 5000), askRanker(sys.home, 'photo', 2, 5000)]);
    const closeTo = (matches: typeof own, id: string) => matches!.find((m) => m.capabilityId === id)!.sentence;
    expect(heard.sort()).toEqual(['image', 'photo', 'תמונה']);
    expect(closeTo(own, 't.notes')).toBeCloseTo(closeTo(own, 't.album'), 5);
    expect(closeTo(english, 't.album')).toBeGreaterThan(closeTo(english, 't.notes') * 2);
  });

  it('keeps its note private and removes it when nobody asks any more', async () => {
    const run = start({ idleMs: 300 });
    await ready();
    const file = path.join(sys.home, 'ranker.json');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0);
    await run;
    expect(fs.existsSync(file)).toBe(false);
    expect(closed).toBe(1);
    expect(await ask('release')).toBeUndefined();
  });

  it('stops when a newer one has taken over, and leaves the note of that one alone', async () => {
    const first = start({ idleMs: 60_000 });
    await ready();
    start();
    await first;
    await ready();
    add('notes', 'Write release notes');
    await learned(1);
    expect(await ask('release')).toEqual(['t.notes']);
  });

  it('answers nobody who does not know the secret', async () => {
    add('notes', 'Write release notes');
    start();
    await learned(1);
    const { port } = readNote(sys.home)!;
    const talk = (lines: string[]) =>
      new Promise<string>((resolve) => {
        let got = '';
        const socket = net.connect({ port: port!, host: '127.0.0.1' }, () => lines.forEach((l) => socket.write(`${l}\n`)));
        socket.on('data', (d) => (got += d)).on('error', () => undefined).on('close', () => resolve(got));
      });
    expect(await talk([JSON.stringify({ text: 'release', limit: 1 })])).toBe('');
    expect(await talk([JSON.stringify({ proof: 'x'.repeat(64), text: 'release', limit: 1 })])).toBe('');
    expect(await talk(['not json'])).toBe('');
    expect(await talk([JSON.stringify({ nonce: 'a' }), JSON.stringify({ proof: 'b', text: 'release' })])).not.toContain('matches');
    expect(await talk(['x'.repeat(3 << 20)])).toBe('');
    expect(await ask('release')).toEqual(['t.notes']);
  });

  it('writes down why it could not start, and the next hour nobody tries again', async () => {
    await start({ open: async () => { throw new Error('the word table is missing'); } });
    expect(readNote(sys.home)).toMatchObject({ problem: 'the word table is missing', version: PRODUCT.version });
    expect(hookLog()).toContain('ranking by meaning could not start: the word table is missing');
    expect(rankerNeeded(sys.home)).toBe(false);
    writeNote(sys.home, { ...readNote(sys.home)!, at: Date.now() - 3_700_000 });
    expect(rankerNeeded(sys.home)).toBe(true);
  });

  it('practises before it says that it is ready, and leaves no trace of that', async () => {
    add('notes', 'Write release notes');
    const heard: string[] = [];
    let heardWhenReady = 0;
    start({ open: async () => ({ ...encoder(), encode: async (text) => { if (!readNote(sys.home)?.port) heardWhenReady = heard.push(text); return encoder().encode(text); } }) });
    await learned(1);
    expect(heardWhenReady).toBeGreaterThan(4);
    expect(sys.db.get('SELECT COUNT(*) n FROM route_decisions')).toEqual({ n: 0 });
    expect(sys.db.get('SELECT COUNT(*) n FROM gaps')).toEqual({ n: 0 });
  });

  it('answers also when practice fails, and writes down why', async () => {
    add('notes', 'Write release notes');
    start({ open: async () => ({ ...encoder(), encode: async (text) => { if (!readNote(sys.home)?.port) throw new Error('too early'); return encoder().encode(text); } }) });
    await learned(1);
    expect(hookLog()).toContain('ranking by meaning could not practise: too early');
    expect(await ask('release')).toEqual(['t.notes']);
  });

  it('asks the hook to wait a little longer when there are many skills, and not at all when waiting is off', async () => {
    sys.db.tx(() => { for (let k = 0; k < 200; k++) upsertCapability(sys, { id: `t.s${k}`, name: `s${k}`, description: 'x', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'blocked' }); });
    start();
    await ready();
    expect(readNote(sys.home)!.waitMs).toBe(124);
    setSetting(sys.db, 'routing.meaning.waitMs', 0);
    start();
    await until(() => readNote(sys.home)?.waitMs === 0);
  });

  it('names the skills of a list that are closest to a request, and says which ones it cannot judge', async () => {
    add('notes', 'Write release notes');
    add('bill', 'Prepare an invoice for a customer');
    add('own', 'Prepare an invoice of the library that this agent does not have');
    upsertCapability(sys, { id: 't.bad', name: 'bad', description: 'invoice', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'blocked' });
    start();
    await learned(3);
    const list = (text: string) => askShortList(sys.home, text, ['notes', 'bill', 'bad', 'elsewhere'], 5000);
    expect(await list('חשבונית')).toEqual({ near: ['bill', 'notes'], whole: ['bad', 'elsewhere'] });
    setSetting(sys.db, 'routing.hook.shortSkillList', false);
    await until(async () => (await list('חשבונית')) === null);
  });

  const listFor = async (payload: object) => {
    const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '..', 'bin', 'synaptome.mjs'), '--home', sys.home, 'hook', 'skill-list', '--host', 'opencode']);
    let said = '';
    child.stdout.on('data', (d) => (said += d));
    child.stdin.end(JSON.stringify(payload));
    expect(await once(child, 'close')).toEqual([0, null]);
    return said && JSON.parse(said);
  };

  it('answers the hook of a plugin with that list, and says nothing without a request or without skills', async () => {
    add('notes', 'Write release notes');
    add('bill', 'Prepare an invoice for a customer');
    start();
    await learned(2);
    const asked = { prompt: 'release', skills: ['notes', 'elsewhere'] };
    expect(await listFor(asked)).toEqual({ near: ['notes'], whole: ['elsewhere'] });
    expect(await listFor({ ...asked, prompt: ' ' })).toBe('');
    expect(await listFor({ prompt: 'release' })).toBe('');
  });

  it('names every known skill of the list when the process does not run, in the order of the list', async () => {
    const names = Array.from({ length: 120 }, (_, k) => `s${k}`).reverse();
    sys.db.tx(() => { for (const name of [...names].sort()) upsertCapability(sys, { id: `t.${name}`, name, description: 'Prepare an invoice', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved' }); });
    upsertCapability(sys, { id: 't.bad', name: 'bad', description: 'invoice', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'blocked' });
    const asked = { prompt: 'invoice', skills: ['bad', ...names, 'elsewhere'] };
    expect(await listFor(asked)).toEqual({ near: names, whole: ['bad', 'elsewhere'] });
    setSetting(sys.db, 'routing.hook.shortSkillList', false);
    expect(await listFor(asked)).toBe('');
  });

  it('names fifty of a list of sixty, and a hundred of a very long one', async () => {
    const names = Array.from({ length: 120 }, (_, k) => `s${k}`);
    sys.db.tx(() => { for (const name of names) upsertCapability(sys, { id: `t.${name}`, name, description: 'Prepare an invoice', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved' }); });
    start();
    await learned(120);
    const named = async (list: string[]) => new Set((await askShortList(sys.home, 'invoice', list, 5000))!.near).size;
    expect(await named(names.slice(0, 60))).toBe(50);
    expect(await named([...names, ...Array.from({ length: 1000 }, (_, k) => `elsewhere${k}`)])).toBe(100);
  });

  it('goes on with the other skills when one cannot be learned', async () => {
    add('notes', 'Write release notes');
    add('bad', 'A text that breaks the encoder');
    start({ open: async () => ({ ...encoder(), encode: async (text) => { if (text.includes('breaks')) throw new Error('no'); return encoder().encode(text); } }) });
    await learned(1);
    await until(() => fs.existsSync(path.join(sys.home, 'logs', 'hook.log')) && hookLog().includes('the meaning of t.bad was not stored: no'));
    expect(await ask('release')).toEqual(['t.notes']);
  });
});

describe('asking it', () => {
  const pretend = async (answer: (socket: net.Socket, message: any) => void) => {
    const heard: any[] = [];
    const server = net.createServer((socket) => socket.on('error', () => undefined).on('data', (d) => { for (const l of String(d).trim().split('\n')) { const m = JSON.parse(l); heard.push(m); answer(socket, m); } }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    writeNote(sys.home, { pid: process.pid, at: Date.now(), secret: 's', version: PRODUCT.version, port: (server.address() as net.AddressInfo).port });
    return { heard, server };
  };

  it('does not send the request to a program that cannot prove it knows the secret', async () => {
    const { heard, server } = await pretend((socket) => socket.write(`${JSON.stringify({ proof: 'f'.repeat(64), nonce: 'n' })}\n`));
    expect(await askRanker(sys.home, 'private words', 3, 2000)).toBeNull();
    expect(JSON.stringify(heard)).not.toContain('private words');
    server.close();
  });

  it('gives up after the time it was given', async () => {
    const { server } = await pretend(() => undefined);
    const started = performance.now();
    expect(await askRanker(sys.home, 'x', 3, 80)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
    server.close();
  });

  it('lets the asker work while it waits, and takes an answer that came during that work', async () => {
    const other = spawn(process.execPath, ['-e', `
      const { createHmac } = require('node:crypto');
      const line = (socket, m) => socket.write(JSON.stringify(m) + '\\n');
      const server = require('node:net').createServer((socket) => socket.on('error', () => 0).on('data', (d) => {
        const m = JSON.parse(String(d));
        if (m.nonce) line(socket, { proof: createHmac('sha256', 's').update('answers\\0' + m.nonce).digest('hex'), nonce: 'n' });
        else line(socket, { matches: [{ capabilityId: 'a' }] });
      }));
      server.listen(0, '127.0.0.1', () => console.log(server.address().port));`], { stdio: ['ignore', 'pipe', 'inherit'] });
    const port = Number(String((await once(other.stdout!, 'data'))[0]));
    writeNote(sys.home, { pid: other.pid!, at: Date.now(), secret: 's', version: PRODUCT.version, port });
    let calls = 0;
    const busy = () => {
      calls++;
      for (const until = performance.now() + 150; performance.now() < until; );
    };
    expect(await askRanker(sys.home, 'x', 3, 60, busy)).toEqual([{ capabilityId: 'a' }]);
    expect(calls).toBe(1);
    other.kill();
  });

  it('does not wait for a process that has ended', async () => {
    const { heard, server } = await pretend(() => undefined);
    const ended = spawnSync(process.execPath, ['-e', '0']).pid;
    writeNote(sys.home, { ...readNote(sys.home)!, pid: ended });
    expect(await askRanker(sys.home, 'x', 3, 2000, () => expect.unreachable())).toBeNull();
    expect(heard).toEqual([]);
    server.close();
  });

  it('sees that the process is gone, or is from another version', async () => {
    const { server } = await pretend(() => undefined);
    expect(rankerNeeded(sys.home)).toBe(false);
    await new Promise((resolve) => server.close(resolve));
    const note = readNote(sys.home)!;
    writeNote(sys.home, { ...note, version: '0.0.1' });
    expect(await askRanker(sys.home, 'x', 3, 2000)).toBeNull();
    expect(readNote(sys.home)).not.toBeNull();
    expect(rankerNeeded(sys.home)).toBe(true);
    writeNote(sys.home, note);
    expect(await askRanker(sys.home, 'x', 3, 2000)).toBeNull();
    expect(readNote(sys.home)).toBeNull();
  });

  it('waits a minute for one that is starting', () => {
    const note = { pid: process.pid, at: Date.now(), secret: 's', version: PRODUCT.version };
    writeNote(sys.home, note);
    expect(rankerNeeded(sys.home)).toBe(false);
    writeNote(sys.home, { ...note, at: Date.now() - 61_000 });
    expect(rankerNeeded(sys.home)).toBe(true);
    writeNote(sys.home, { ...note, pid: 2 ** 30, port: 1 });
    expect(rankerNeeded(sys.home)).toBe(true);
  });

  it('starts one only with a launcher and when it is not switched off', async () => {
    const script = path.join(sys.home, 'launcher.mjs');
    fs.writeFileSync(script, "import fs from 'node:fs'; fs.writeFileSync('started.txt', JSON.stringify([process.cwd(), ...process.argv.slice(2)]));");
    expect(startRanker(sys.home, undefined)).toBe(false);
    expect(startRanker(sys.home, script)).toBe(false);
    process.env.SYNAPTOME_RANKER = 'on';
    try {
      expect(startRanker(sys.home, script)).toBe(true);
    } finally {
      process.env.SYNAPTOME_RANKER = 'off';
    }
    const started = path.join(sys.home, 'started.txt');
    await until(() => fs.existsSync(started) && fs.readFileSync(started, 'utf8').endsWith(']'));
    expect(JSON.parse(fs.readFileSync(started, 'utf8')).slice(1)).toEqual(['--home', sys.home, 'ranker']);
  });

  it('a proof of one side is no proof of the other', () => {
    expect(isProof(proofOf('s', 'asks', 'n'), proofOf('s', 'asks', 'n'))).toBe(true);
    expect(isProof(proofOf('s', 'asks', 'n'), proofOf('s', 'answers', 'n'))).toBe(false);
    expect(isProof(undefined, proofOf('s', 'asks', 'n'))).toBe(false);
  });
});
