import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, PRODUCT, resolveHome } from '@synaptome/core';

const KEEP_BYTES = 128 * 1024;
const REMEMBER_MS = 2 * 864e5;
const day = (at: number) => at > Date.now() - 864e5;

export function outsideFolder(): string | null {
  const uid = process.getuid?.();
  const dir = path.join(os.tmpdir(), `${PRODUCT.bin}-hook${uid == null ? '' : `-${uid}`}`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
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
  const outside = path.join(os.tmpdir(), `${PRODUCT.bin}-hook${process.getuid ? `-${process.getuid()}` : ''}`, 'hook.log');
  return [path.join(resolveHome(homeArg), 'logs', 'hook.log'), outside]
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

const BUSY = { why: 'its database is busy', passing: true };
const isBusy = (e: any) => [5, 6].includes(e?.errcode & 255);

export function failedReason(e: any): { why: string; passing: boolean } {
  return isBusy(e) ? BUSY : { why: `choosing failed (${e?.message ?? e})`, passing: false };
}

export function closedReason(homeArg: string | undefined): { why: string; passing: boolean } {
  const home = resolveHome(homeArg);
  if (!fs.existsSync(home)) return { why: `its data folder ${home} is missing`, passing: false };
  const file = path.join(home, PRODUCT.dbFile);
  if (!fs.existsSync(file)) return { why: `the database ${file} is missing`, passing: false };
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const has = (db.prepare('SELECT MAX(version) v FROM schema_migrations').get() as { v: number }).v;
      const knows = Math.max(...MIGRATIONS.map((m) => m.version));
      if (has > knows) return { why: `the data in ${home} was written by a newer version`, passing: false };
      if (has < knows) return { why: `the data in ${home} is from an older version and is upgraded by the next command`, passing: false };
    } finally {
      db.close();
    }
  } catch (e: any) {
    if (!isBusy(e)) return { why: `the database ${file} cannot be read (${e?.message})`, passing: false };
  }
  return BUSY;
}

export function firstTime(key: string): boolean {
  const dir = outsideFolder();
  if (!dir) return false;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.told')) continue;
    const file = path.join(dir, f);
    if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < Date.now() - REMEMBER_MS) fs.rmSync(file, { force: true });
  }
  try {
    fs.writeFileSync(path.join(dir, `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.told`), '', { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}
