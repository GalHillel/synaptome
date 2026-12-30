import { spawn } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PRODUCT, env, processAlive, renameWithRetry } from '@synaptome/core';
import type { MeaningMatch } from '@synaptome/router';

export { resolveHome } from '@synaptome/core';

const NOTE = 'ranker.json';
const STARTS_WITHIN = 60_000;
const TRIES_AGAIN_AFTER = 3_600_000;

export interface RankerNote {
  pid: number;
  at: number;
  secret: string;
  version: string;
  waitMs?: number;
  port?: number;
  problem?: string;
}

export interface HookNote { level: 'problem' | 'note'; message: string }

export interface HookHost { id: string; event: string; plain: boolean; steps?: boolean; shown?: boolean }
export interface HookRequest {
  text: string;
  host: HookHost;
  launcher?: string;
  session?: { id: string; project?: string };
  project?: string;
}

export interface HookAnswer { output: string | null; closed?: boolean; notes: HookNote[] }

const noteFile = (home: string) => path.join(home, NOTE);

export function readNote(home: string): RankerNote | null {
  try {
    return JSON.parse(fs.readFileSync(noteFile(home), 'utf8'));
  } catch {
    return null;
  }
}

export function writeNote(home: string, note: RankerNote): void {
  const staged = `${noteFile(home)}.${note.pid}.tmp`;
  fs.writeFileSync(staged, JSON.stringify(note), { mode: 0o600 });
  renameWithRetry(staged, noteFile(home));
}

export function removeNote(home: string, secret: string): void {
  if (readNote(home)?.secret === secret) fs.rmSync(noteFile(home), { force: true });
}

export const proofOf = (secret: string, side: 'asks' | 'answers', nonce: string) => createHmac('sha256', secret).update(`${side}\0${nonce}`).digest('hex');
export const isProof = (given: unknown, wanted: string) => typeof given === 'string' && given.length === wanted.length && timingSafeEqual(Buffer.from(given), Buffer.from(wanted));

export function onLines(socket: net.Socket, most: number, take: (message: any) => void): void {
  let rest = '';
  socket.setEncoding('utf8').on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    if (rest.length > most) return void socket.destroy();
    try {
      for (const line of lines) take(JSON.parse(line));
    } catch {
      socket.destroy();
    }
  });
}

export const sendLine = (socket: net.Socket, message: object) => void socket.write(`${JSON.stringify(message)}\n`);

const LONGEST_ANSWER = 1 << 20;

interface Talk<T> {
  request: object;
  waitMs: number;
  take(message: any, reply: (message: object, waitMs: number) => void): T | undefined;
  meanwhile?: () => unknown;
}

function talk<T>(home: string, { request, waitMs, take, meanwhile }: Talk<T>): Promise<T | null> {
  const note = readNote(home);
  if (!note?.port || note.version !== PRODUCT.version || !processAlive(note.pid)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const nonce = randomBytes(16).toString('hex');
    const socket = net.connect({ port: note.port!, host: '127.0.0.1' });
    let known = false;
    const end = (result: T | null) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const within = (ms: number) => setTimeout(() => setImmediate(() => end(null)), ms);
    let timer = within(waitMs);
    const reply = (message: object, ms: number) => {
      clearTimeout(timer);
      timer = within(ms);
      sendLine(socket, message);
    };
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ECONNREFUSED') removeNote(home, note.secret);
      end(null);
    });
    socket.on('close', () => end(null));
    onLines(socket, LONGEST_ANSWER, (message) => {
      if (known) {
        const result = take(message, reply);
        return void (result !== undefined && end(result));
      }
      if (!isProof(message.proof, proofOf(note.secret, 'answers', nonce))) return end(null);
      known = true;
      sendLine(socket, { proof: proofOf(note.secret, 'asks', String(message.nonce)), ...request });
      meanwhile?.();
    });
    sendLine(socket, { nonce });
  });
}

export const askRanker = (home: string, text: string, limit: number, waitMs: number, meanwhile?: () => unknown): Promise<MeaningMatch[] | null> =>
  talk<MeaningMatch[]>(home, { request: { text, limit }, waitMs, meanwhile, take: (message) => (Array.isArray(message.matches) ? message.matches : undefined) });

export interface ShortList { near: string[]; whole: string[] }

export const askShortList = (home: string, text: string, names: string[], waitMs: number): Promise<ShortList | null> =>
  talk<ShortList>(home, { request: { list: { text, names } }, waitMs, take: (message) => (Array.isArray(message.near) && Array.isArray(message.whole) ? { near: message.near, whole: message.whole } : undefined) });

const WAIT_MS = 120;
const DELIVERED_WITHIN = 1000;

export type HookReply = { answer: HookAnswer } | { failed: { message: string; errcode?: number } } | { late: boolean };

export async function askHookAnswer(home: string, hook: HookRequest, elapsed: number, meanwhile?: () => unknown): Promise<HookReply> {
  const waitMs = readNote(home)?.waitMs ?? WAIT_MS;
  const started = performance.now();
  const reply = await talk<HookReply>(home, {
    request: { hook, elapsed },
    waitMs,
    meanwhile,
    take: (message, say) => {
      if (message.ready) return void say({ take: true }, DELIVERED_WITHIN);
      return message.answer || message.failed ? message : undefined;
    },
  });
  return reply ?? { late: performance.now() - started >= waitMs };
}

export function rankerNeeded(home: string): boolean {
  const note = readNote(home);
  if (!note || note.version !== PRODUCT.version) return true;
  const age = Date.now() - note.at;
  if (note.problem) return age > TRIES_AGAIN_AFTER;
  return !processAlive(note.pid) || (!note.port && age > STARTS_WITHIN);
}

export function startRanker(home: string, launcher: string | undefined): boolean {
  if (!launcher || env('RANKER') === 'off' || !rankerNeeded(home)) return false;
  spawn(process.execPath, [launcher, '--home', home, 'ranker'], { cwd: home, detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => undefined).unref();
  return true;
}

const STOP_CHECKS = 100;

export async function stopRanker(home: string): Promise<void> {
  const note = readNote(home);
  if (!note) return;
  removeNote(home, note.secret);
  for (let i = 0; i < STOP_CHECKS && !note.problem && processAlive(note.pid); i++) await sleep(100);
}
