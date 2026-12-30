import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATABASE_VERSION, PRODUCT, renameWithRetry, resolveHome } from '@synaptome/core';
import type { Reason } from './hook-line';

const KEEP_BYTES = 128 * 1024;
const REMEMBER_MS = 2 * 864e5;
const TRIES_FOR_A_HELD_FILE = 3;
const MOST_LOOKED_AT = 20;
const day = (at: number) => at > Date.now() - 864e5;

export function outsideFolder(create = true): string | null {
  const uid = process.getuid?.();
  const dir = path.join(os.tmpdir(), `${PRODUCT.bin}-hook${uid == null ? '' : `-${uid}`}`);
  try {
    if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(dir);
    return st.isDirectory() && (uid == null || st.uid === uid) ? dir : null;
  } catch {
    return null;
  }
}

function logFile(homeArg: string | undefined): string | null {
  const home = resolveHome(homeArg);
  if (!fs.existsSync(home)) {
    const outside = outsideFolder();
    return outside && path.join(outside, 'hook.log');
  }
  fs.mkdirSync(path.join(home, 'logs'), { recursive: true });
  return path.join(home, 'logs', 'hook.log');
}

export function writeHookLog(homeArg: string | undefined, level: 'problem' | 'note', message: string) {
  const file = logFile(homeArg);
  if (!file) return;
  const text = `${level} ${message.replace(/\s+/g, ' ').slice(0, 500)}`;
  if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > KEEP_BYTES) {
    const part = `${file}.${process.pid}.part`;
    fs.writeFileSync(part, fs.readFileSync(file, 'utf8').slice(-KEEP_BYTES / 2).replace(/^[^\n]*\n/, ''));
    fs.renameSync(part, file);
  }
  fs.appendFileSync(file, `${new Date().toISOString()} ${text}\n`);
}

export function recentHookLog(homeArg: string | undefined): { at: number; level: string; message: string; file: string }[] {
  const outside = outsideFolder(false);
  return [path.join(resolveHome(homeArg), 'logs', 'hook.log'), ...(outside ? [path.join(outside, 'hook.log')] : [])]
    .flatMap((file) => {
      try {
        return fs.readFileSync(file, 'utf8').split('\n').map((l) => ({ line: /^(\S+) (problem|note) (.*)$/.exec(l), file }));
      } catch {
        return [];
      }
    })
    .flatMap(({ line, file }) => (line && day(Date.parse(line[1])) ? [{ at: Date.parse(line[1]), level: line[2], message: line[3], file }] : []))
    .sort((a, b) => a.at - b.at);
}

export interface NotRun { why: string; passing: boolean; reason?: Reason }

const BUSY: NotRun = { why: 'its database is busy', passing: true, reason: 'busy' };
const isBusy = (e: any) => [5, 6].includes(e?.errcode & 255);

export function failedReason(e: any): NotRun {
  return isBusy(e) ? BUSY : { why: `choosing failed (${e?.message ?? e})`, passing: false };
}

export function closedReason(homeArg: string | undefined): NotRun {
  const home = resolveHome(homeArg);
  if (!fs.existsSync(home)) return { why: `its data folder ${home} is missing`, passing: false, reason: 'missing' };
  const file = path.join(home, PRODUCT.dbFile);
  if (!fs.existsSync(file)) return { why: `the database ${file} is missing`, passing: false, reason: 'missing' };
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const has = (db.prepare('SELECT MAX(version) v FROM schema_migrations').get() as { v: number }).v;
      const knows = DATABASE_VERSION;
      if (has > knows) return { why: `the data in ${home} was written by a newer version`, passing: false, reason: 'version' };
      if (has < knows) return { why: `the data in ${home} is from an older version and is upgraded by the next command`, passing: false, reason: 'version' };
    } finally {
      db.close();
    }
  } catch (e: any) {
    if (!isBusy(e)) return { why: `the database ${file} cannot be read (${e?.message})`, passing: false };
  }
  return BUSY;
}

const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);

export function keepLine(homeArg: string | undefined, session: string, line: string): void {
  const home = resolveHome(homeArg);
  if (!fs.existsSync(home)) return;
  const dir = path.join(home, 'cache', 'lines');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${shortHash(session)}.txt`);
  if (!fs.existsSync(file)) forgetOld(dir);
  fs.writeFileSync(file, line);
}

export function takeLine(homeArg: string | undefined, session: string): string | null {
  const file = path.join(resolveHome(homeArg), 'cache', 'lines', `${shortHash(session)}.txt`);
  const mine = `${file}.${process.pid}`;
  let line: string;
  try {
    renameWithRetry(file, mine, TRIES_FOR_A_HELD_FILE);
    line = fs.readFileSync(mine, 'utf8');
  } catch {
    return null;
  }
  try {
    fs.rmSync(mine);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : line;
  }
  return line;
}

const sentFile = (home: string, session: string) => path.join(home, 'cache', 'code', `${shortHash(session)}.sent`);

export function sentTo(home: string, session: string): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(sentFile(home, session), 'utf8'));
  } catch {
    return {};
  }
}

export function keepSent(home: string, session: string, sent: Record<string, string>): void {
  const file = sentFile(home, session);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) forgetOld(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(sent));
}

export const forgetSent = (homeArg: string | undefined, session: string) => fs.rmSync(sentFile(resolveHome(homeArg), session), { force: true });

function forgetOld(dir: string) {
  const kept = fs.readdirSync(dir).filter((f) => /\.(told|turn|txt|sent)(\.\d+)?$/.test(f));
  const from = Math.floor(Math.random() * kept.length);
  for (const f of [...kept.slice(from), ...kept.slice(0, from)].slice(0, MOST_LOOKED_AT)) {
    const file = path.join(dir, f);
    if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < Date.now() - REMEMBER_MS) fs.rmSync(file, { force: true });
  }
}

export interface ModelCall { conversation: string; message: string; call: number; steps: number }

const STEPS_WE_ADD = 1;

export function isNewMessage(home: string | undefined, { conversation, message, call, steps }: ModelCall): boolean {
  const dir = outsideFolder();
  if (!dir) return call === 0;
  const file = path.join(dir, `${shortHash(`${resolveHome(home)}\n${conversation}`)}.turn`);
  const said = shortHash(message);
  let last: { said: string; call: number; steps: number } | null = null;
  try {
    last = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    forgetOld(dir);
  }
  try {
    fs.writeFileSync(file, JSON.stringify({ said, call, steps }));
  } catch {
    return call === 0;
  }
  return !last || last.said !== said || call < last.call || (call === last.call && steps > last.steps + STEPS_WE_ADD);
}

export function firstTime(key: string): boolean {
  const dir = outsideFolder();
  if (!dir) return false;
  forgetOld(dir);
  try {
    fs.writeFileSync(path.join(dir, `${shortHash(key)}.told`), '', { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}
