import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { readCapabilityEntry } from '@synaptome/acquisition';
import { PRODUCT, type Sys, openForHook, parseFrontmatter } from '@synaptome/core';
import { readRequest } from '@synaptome/language';
import { MEANINGS_ASKED, type MeaningMatch, analyzeTask, decideRoute, excerpt, joinMeaning, learnMeaning, rankByMeaning, withoutMeaning } from '@synaptome/router';
import { aboutHook, deliver } from './hook-route';
import { writeHookLog } from './hook-state';
import { type HookAnswer, type HookRequest, isProof, onLines, proofOf, readNote, removeNote, sendLine, writeNote } from './ranker-client';

const LOOKS_AGAIN_AFTER = 2000;
const LONGEST_REQUEST = 1 << 20;
const MOST_MATCHES = 100;

export interface Encodes {
  encode(text: string): Promise<Float32Array>;
  close(): Promise<void>;
}

export interface RankerOptions {
  model: string;
  open(): Promise<Encodes>;
  idleMs: number;
}

function textOf(sys: Sys, id: string): string {
  try {
    const entry = readCapabilityEntry(sys, id);
    return entry ? parseFrontmatter(entry.content).body : '';
  } catch {
    return '';
  }
}

function oneAtATime<T, R>(work: (input: T) => Promise<R>): (input: T) => Promise<R> {
  let last: Promise<unknown> = Promise.resolve();
  return (input) => {
    const next = last.then(() => work(input));
    last = next.catch(() => undefined);
    return next;
  };
}

type Rank = (text: string, limit: number) => Promise<MeaningMatch[]>;

async function decided(hook: Sys, rank: Rank, request: HookRequest, elapsed: number): Promise<() => Promise<HookAnswer>> {
  const started = performance.now() - elapsed;
  const asked = performance.now();
  const matches = await rank(request.text, MEANINGS_ASKED);
  const meaningMs = Number((performance.now() - asked).toFixed(1));
  const decision = joinMeaning(hook, decideRoute(hook, request.text, aboutHook(request)), matches);
  return () => deliver(hook, request, decision, { started, meaningMs, notes: [] });
}

function answering(hook: Sys | null, rank: Rank, secret: string, asked: () => void): net.Server {
  return net.createServer((socket) => {
    const nonce = randomBytes(16).toString('hex');
    const refuse = () => void socket.destroy();
    let deliverNow: (() => Promise<HookAnswer>) | undefined;
    socket.on('error', refuse);
    onLines(socket, LONGEST_REQUEST, (message) => {
      if (deliverNow && message.take) {
        const answer = deliverNow();
        deliverNow = undefined;
        return void answer.then(
          (given) => sendLine(socket, { answer: given }),
          (e) => sendLine(socket, { failed: { message: String(e?.message ?? e), errcode: e?.errcode } }),
        );
      }
      if (typeof message.nonce === 'string') return sendLine(socket, { proof: proofOf(secret, 'answers', message.nonce), nonce });
      if (!isProof(message.proof, proofOf(secret, 'asks', nonce))) return refuse();
      asked();
      if (typeof message.text === 'string') {
        return void rank(message.text, Math.min(MOST_MATCHES, Number(message.limit) || 1)).then((matches) => sendLine(socket, { matches }), refuse);
      }
      if (typeof message.hook?.text !== 'string' || !hook?.settings().routing.meaning.enabled) return refuse();
      decided(hook, rank, message.hook, Number(message.elapsed) || 0).then((go) => {
        deliverNow = go;
        sendLine(socket, { ready: true });
      }, refuse);
    });
  });
}

export async function runRanker(sys: Sys, options: RankerOptions): Promise<void> {
  const { home } = sys;
  const secret = randomBytes(32).toString('hex');
  const note = { pid: process.pid, at: Date.now(), secret, version: PRODUCT.version, waitMs: sys.settings().routing.meaning.waitMs };
  const stillMine = () => readNote(home)?.secret === secret;
  writeNote(home, note);
  let encoder: Encodes;
  try {
    encoder = await options.open();
  } catch (e: any) {
    writeNote(home, { ...note, problem: String(e?.message ?? e) });
    writeHookLog(home, 'problem', `ranking by meaning could not start: ${e?.message ?? e}`);
    return;
  }
  const encode = oneAtATime((text: string) => encoder.encode(text));
  let lastUse = Date.now();
  const rank: Rank = async (text, limit) => rankByMeaning(sys, options.model, await encode(text), analyzeTask(readRequest(excerpt(text)).text).terms, limit);
  const hook = openForHook(home);
  const server = answering(hook, rank, secret, () => (lastUse = Date.now()));
  const unreadable = new Set<string>();
  const patient = async (text: string) => {
    const started = performance.now();
    const vector = await encode(text);
    await sleep(performance.now() - started);
    return vector;
  };
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    if (stillMine()) writeNote(home, { ...note, port: (server.address() as net.AddressInfo).port });
    while (stillMine() && Date.now() - lastUse < options.idleMs) {
      const skill = withoutMeaning(sys, options.model, unreadable.size + 1).find((s) => !unreadable.has(s.id));
      if (!skill) {
        await sleep(Math.min(LOOKS_AGAIN_AFTER, options.idleMs));
        continue;
      }
      try {
        await learnMeaning(sys, options.model, skill, textOf(sys, skill.id), patient);
      } catch (e: any) {
        unreadable.add(skill.id);
        writeHookLog(home, 'problem', `the meaning of ${skill.id} was not stored: ${e?.message ?? e}`);
      }
      lastUse = Date.now();
    }
  } finally {
    removeNote(home, secret);
    server.close();
    hook?.close();
    await encoder.close();
  }
}
