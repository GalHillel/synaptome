import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class OwnershipError extends Error {
  constructor(message: string, readonly file?: string) {
    super(message);
  }
}

export const sha256 = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');

export function sameText(content: string | Buffer, sha: string): boolean {
  if (sha256(content) === sha) return true;
  const unix = content.toString('utf8').replace(/\r\n/g, '\n');
  return sha256(unix) === sha || sha256(unix.replace(/\n/g, '\r\n')) === sha;
}

export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const valueSha = (v: unknown) => sha256(stableJson(v));

export function realTarget(file: string): string {
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return fs.realpathSync(file);
  } catch (e: any) {
    if (e?.code !== 'ENOENT') throw e;
    if (isLink(file)) throw new OwnershipError(`${file} is a symbolic link to a file that does not exist; it was left as it is`, file);
  }
  return file;
}
const isLink = (file: string) => {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};

export function writeAtomic(file: string, content: string | Buffer, asMode: number | null = null, flush = false) {
  const target = realTarget(file);
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : asMode;
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, content, mode == null ? { flush } : { mode, flush });
    if (mode != null) fs.chmodSync(tmp, mode);
    renameRetry(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function renameRetry(from: string, to: string) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (e: any) {
      if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      Atomics.wait(wait, 0, 0, 40 * attempt);
    }
  }
}

export function readText(file: string): string | null {
  let raw: Buffer;
  try {
    raw = fs.readFileSync(file);
  } catch (e: any) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) throw new OwnershipError(`${file} is not UTF-8 text, so it cannot be edited safely; it was left exactly as it is. Save it as UTF-8 and try again`, file);
  return text;
}

export function readJsonStrict(file: string): any {
  const text = readText(file);
  if (text == null) throw new OwnershipError(`${file} does not exist`, file);
  return parseJsonStrict(text, file);
}

export function parseJsonStrict(text: string, file: string): any {
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new OwnershipError(`${file} is not valid JSON; it was left exactly as it is`, file);
  }
}

export const jsonText = (v: unknown) => JSON.stringify(v, null, 2) + '\n';

interface Touched {
  file: string;
  before: Buffer | null;
  mode: number | null;
  link: string | null;
  after: string | null;
}

const contentSha = (file: string) => (fs.existsSync(file) ? sha256(fs.readFileSync(file)) : null);

export class ChangedMeanwhile extends OwnershipError {
  readonly code = 'changed';
  constructor(file: string) {
    super(`${file} changed while it was being updated; the change of the other program was kept`, file);
  }
}

export function replaceText(file: string, text: string | null, was: string | null) {
  if (readText(file) !== was) throw new ChangedMeanwhile(file);
  if (text == null) fs.rmSync(file, { force: true });
  else writeAtomic(file, text);
}

export class Transaction {
  private touched = new Map<string, Touched>();
  private madeDirs: string[] = [];

  private mkdirs(dir: string) {
    const missing: string[] = [];
    for (let d = dir; !fs.existsSync(d); d = path.dirname(d)) {
      if (path.dirname(d) === d) throw new OwnershipError(`${dir} cannot be created: ${d} does not exist`, dir);
      missing.unshift(d);
    }
    for (const d of missing) {
      fs.mkdirSync(d);
      this.madeDirs.push(d);
    }
  }

  private remember(file: string, was?: string | null): Touched {
    const known = this.touched.get(file);
    if (known) return known;
    const exists = fs.existsSync(file);
    const before = exists ? fs.readFileSync(file) : null;
    if (was !== undefined && (before?.toString('utf8') ?? null) !== was) throw new ChangedMeanwhile(file);
    const t: Touched = { file, before, mode: exists ? fs.statSync(file).mode & 0o777 : null, link: isLink(file) ? fs.readlinkSync(file) : null, after: before && sha256(before) };
    this.touched.set(file, t);
    return t;
  }

  write(file: string, content: string | Buffer, was?: string | null) {
    realTarget(file);
    const t = this.remember(file, was);
    this.mkdirs(path.dirname(file));
    writeAtomic(file, content, null, true);
    t.after = sha256(content);
  }

  remove(file: string, was?: string | null) {
    if (!fs.existsSync(file)) return;
    const t = this.remember(file, was);
    fs.rmSync(file);
    t.after = null;
  }

  createdDirs() {
    return [...this.madeDirs].reverse();
  }

  rollback(): string[] {
    const left: string[] = [];
    for (const t of [...this.touched.values()].reverse()) {
      try {
        const now = contentSha(t.file);
        if (now !== t.after) left.push(`${t.file} (another program changed it meanwhile)`);
        else if (t.before == null) fs.rmSync(t.file, { force: true });
        else {
          fs.mkdirSync(path.dirname(t.file), { recursive: true });
          if (t.link != null && !isLink(t.file)) {
            fs.rmSync(t.file, { force: true });
            fs.symlinkSync(t.link, t.file);
          }
          if (contentSha(t.file) !== sha256(t.before)) writeAtomic(t.file, t.before, t.mode, true);
        }
      } catch (e) {
        left.push(`${t.file} (${e instanceof Error ? e.message : e})`);
      }
    }
    removeEmptyDirs(this.createdDirs());
    this.touched.clear();
    this.madeDirs = [];
    return left;
  }
}

export function withUnrestored(error: unknown, left: string[]): unknown {
  if (left.length && error instanceof Error) error.message += `; these files could not be put back as they were: ${left.join(', ')}`;
  return error;
}

export function removeEmptyDirs(dirs: string[]): string[] {
  const removed: string[] = [];
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    try {
      if (fs.existsSync(d) && fs.statSync(d).isDirectory() && !fs.readdirSync(d).length) {
        fs.rmdirSync(d);
        removed.push(d);
      }
    } catch {
    }
  }
  return removed;
}
