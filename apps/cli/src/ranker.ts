import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { readCapabilityEntry } from '@synaptome/acquisition';
import { PRODUCT, type Sys, parseFrontmatter } from '@synaptome/core';
import { readRequest } from '@synaptome/language';
import { type MeaningMatch, analyzeTask, excerpt, learnMeaning, rankByMeaning, withoutMeaning } from '@synaptome/router';
import { writeHookLog } from './hook-state';
import { isProof, onLines, proofOf, readNote, removeNote, sendLine, writeNote } from './ranker-client';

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

function answering(sys: Sys, model: string, secret: string, encode: Encodes['encode'], asked: () => void): net.Server {
  const answer = async (text: string, limit: number): Promise<MeaningMatch[]> =>
    rankByMeaning(sys, model, await encode(text), analyzeTask(readRequest(excerpt(text)).text).terms, limit);
  return net.createServer((socket) => {
    const nonce = randomBytes(16).toString('hex');
    socket.on('error', () => socket.destroy());
    onLines(socket, LONGEST_REQUEST, (message) => {
      if (typeof message.nonce === 'string') return sendLine(socket, { proof: proofOf(secret, 'answers', message.nonce), nonce });
      if (!isProof(message.proof, proofOf(secret, 'asks', nonce)) || typeof message.text !== 'string') return void socket.destroy();
      asked();
      answer(message.text, Math.min(MOST_MATCHES, Number(message.limit) || 1)).then((matches) => sendLine(socket, { matches }), () => socket.destroy());
    });
  });
}

export async function runRanker(sys: Sys, options: RankerOptions): Promise<void> {
  const { home } = sys;
  const secret = randomBytes(32).toString('hex');
  const note = { pid: process.pid, at: Date.now(), secret, version: PRODUCT.version };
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
  const server = answering(sys, options.model, secret, encode, () => (lastUse = Date.now()));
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
    await encoder.close();
  }
}
