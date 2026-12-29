import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { readCapabilityEntry } from '@synaptome/acquisition';
import { PRODUCT, type RouteSelection, type Sys, openForHook, parseFrontmatter } from '@synaptome/core';
import { encoderFolder, readRequest, smallness, writtenInHebrew } from '@synaptome/language';
import { MEANINGS_ASKED, type MeaningMatch, analyzeTask, decideRoute, excerpt, joinMeaning, learnMeaning, learnedByName, namesASkill, notLearnedYet, rankByMeaning, readHeads, skillsVersion, smallStep, withoutMeaning } from '@synaptome/router';
import { aboutHook, deliver } from './hook-route';
import { writeHookLog } from './hook-state';
import { neededPart } from './needed-part';
import { type HookAnswer, type HookRequest, type ShortList, isProof, onLines, proofOf, readNote, removeNote, sendLine, writeNote } from './ranker-client';

const LOOKS_AGAIN_AFTER = 2000;
const LONGEST_REQUEST = 1 << 20;
const MOST_MATCHES = 100;
const namedInList = (skills: number) => Math.min(MOST_MATCHES, Math.max(50, Math.ceil(skills / 10)));
const SKILLS_PER_WAITED_MS = 50;
const LONGEST_EXTRA_WAIT = 500;
const KEPT_PAGES = 'PRAGMA cache_size=-65536';
const PRACTICE = [
  'Review the accessibility of the checkout form and list what fails and why',
  'Agrega pruebas para el servicio de pagos y explica los casos que faltan',
  'Find out why the database query on the orders page is slow and make it faster',
  'תבדוק למה הבנייה נכשלת בשרת ותסביר מה צריך לתקן',
  'tasbir li lama habdika nichshelet',
];

export interface Encodes {
  encode(text: string): Promise<Float32Array>;
  close(): Promise<void>;
}

export interface RankerOptions {
  model: string;
  open(): Promise<Encodes>;
  idleMs: number;
}

const MOST_LEARNED_AT_ONCE = 100_000;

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

interface Meanings {
  encode(text: string): Promise<Float32Array>;
  smallness(text: string, vector: Float32Array): number | null;
  closest(text: string, vector: Float32Array, limit: number, among?: Map<string, string>): Promise<MeaningMatch[]>;
  learned(names: string[]): Map<string, string>;
  notLearned(skills: RouteSelection[]): Set<string>;
}

function between(a: Float32Array, b: Float32Array): Float32Array {
  const sum = a.map((x, i) => x + b[i]);
  const length = Math.hypot(...sum) || 1;
  return sum.map((x) => x / length);
}

const asRead = (text: string) => writtenInHebrew(text) ?? text;

async function decided(hook: Sys, meanings: Meanings, request: HookRequest, elapsed: number): Promise<() => Promise<HookAnswer>> {
  const started = performance.now() - elapsed;
  const asked = performance.now();
  const text = asRead(request.text);
  const vector = await meanings.encode(text);
  const looksSmall = meanings.smallness(text, vector);
  const small = (looksSmall ?? 0) > 0 && !namesASkill(hook, request.text);
  const matches = small ? [] : await meanings.closest(text, vector, MEANINGS_ASKED);
  const meaningMs = Number((performance.now() - asked).toFixed(1));
  const byWords = small ? null : decideRoute(hook, text, aboutHook(request));
  const decision = byWords ? joinMeaning(hook, byWords, matches, { unread: meanings.notLearned(byWords.selected), smallness: looksSmall }) : smallStep(text);
  return () => deliver(hook, request, { ...decision, task: request.text }, { started, meaningMs, notes: [], neededPart });
}

async function shortList(hook: Sys, meanings: Meanings, request: string, names: string[]): Promise<ShortList> {
  const learned = meanings.learned(names);
  const known = new Set(learned.values());
  const whole = names.filter((name) => !known.has(name));
  const text = asRead(request);
  const vector = await meanings.encode(text);
  if ((meanings.smallness(text, vector) ?? 0) > 0 && !namesASkill(hook, request)) return { near: [], whole };
  const matches = await meanings.closest(text, vector, namedInList(names.length), learned);
  return { near: [...new Set(matches.map((m) => learned.get(m.capabilityId)!))], whole };
}

function answering(hook: Sys | null, meanings: Meanings, secret: string, asked: () => void): net.Server {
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
        const text = asRead(message.text);
        return void meanings.encode(text).then(async (vector) => sendLine(socket, { matches: await meanings.closest(text, vector, Math.min(MOST_MATCHES, Number(message.limit) || 1)) })).catch(refuse);
      }
      if (message.list) {
        const { text, names } = message.list;
        if (typeof text !== 'string' || !Array.isArray(names) || !hook?.settings().routing.hook.shortSkillList) return refuse();
        return void shortList(hook, meanings, text, names.filter((name) => typeof name === 'string')).then((list) => sendLine(socket, list)).catch(refuse);
      }
      if (typeof message.hook?.text !== 'string' || !hook?.settings().routing.meaning.enabled) return refuse();
      decided(hook, meanings, message.hook, Number(message.elapsed) || 0).then((go) => {
        deliverNow = go;
        sendLine(socket, { ready: true });
      }, (e) => {
        writeHookLog(hook.home, 'problem', `ranking by meaning gave no decision: ${e?.message ?? e}`);
        refuse();
      });
    });
  });
}

function waitFor(sys: Sys): number {
  const { waitMs } = sys.settings().routing.meaning;
  const skills = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM capabilities')!.n;
  return waitMs && waitMs + Math.min(LONGEST_EXTRA_WAIT, Math.round(skills / SKILLS_PER_WAITED_MS));
}

async function practise(hook: Sys, meanings: Meanings): Promise<void> {
  for (const text of [...PRACTICE, ...PRACTICE]) await decided(hook, meanings, { text, host: { id: 'practice', event: '', plain: true } }, 0);
}

export async function openEncoder() {
  const folder = encoderFolder();
  if (!folder) throw new Error('the encoder is not installed; install Synaptome again');
  return (await import('@synaptome/language/encoder')).Encoder.open(folder);
}

export async function learnAll(sys: Sys, model: string, open: () => Promise<Encodes>): Promise<number> {
  const skills = withoutMeaning(sys, model, MOST_LEARNED_AT_ONCE);
  if (!skills.length) return 0;
  const encoder = await open();
  try {
    for (const skill of skills) await learnMeaning(sys, model, skill, textOf(sys, skill.id), (text) => encoder.encode(text));
  } finally {
    await encoder.close();
  }
  return skills.length;
}

export async function runRanker(sys: Sys, options: RankerOptions): Promise<void> {
  const { home } = sys;
  const secret = randomBytes(32).toString('hex');
  const note = { pid: process.pid, at: Date.now(), secret, version: PRODUCT.version, waitMs: waitFor(sys) };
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
  const hook = openForHook(home);
  hook?.db.raw.exec(KEPT_PAGES);
  const meanings: Meanings = {
    encode,
    smallness: (text, vector) => smallness(options.model, text, vector),
    learned: (names) => learnedByName(hook ?? sys, options.model, names),
    notLearned: (skills) => notLearnedYet(hook ?? sys, options.model, skills),
    closest: async (text, vector, limit, among) => {
      const read = readRequest(excerpt(text));
      const about = read.translated.length ? between(vector, await encode(read.text)) : vector;
      return rankByMeaning(hook ?? sys, options.model, about, analyzeTask(read.text).terms, limit, among);
    },
  };
  const server = answering(hook, meanings, secret, () => (lastUse = Date.now()));
  const unreadable = new Set<string>();
  const patient = async (text: string) => {
    const started = performance.now();
    const vector = await encode(text);
    await sleep(performance.now() - started);
    return vector;
  };
  let allLearned = '';
  readHeads(hook ?? sys, options.model);
  if (hook) await practise(hook, meanings).catch((e) => writeHookLog(home, 'problem', `ranking by meaning could not practise: ${e?.message ?? e}`));
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    if (stillMine()) writeNote(home, { ...note, port: (server.address() as net.AddressInfo).port });
    while (stillMine() && Date.now() - lastUse < options.idleMs) {
      const version = skillsVersion(sys);
      const skill = version === allLearned ? undefined : withoutMeaning(sys, options.model, unreadable.size + 1).find((s) => !unreadable.has(s.id));
      if (!skill) {
        readHeads(hook ?? sys, options.model);
        allLearned = version;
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
