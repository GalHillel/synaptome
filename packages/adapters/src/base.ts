import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HostAdapter } from '@synaptome/core';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

export class TargetTaken extends Error {}

export class AdapterRegistry {
  private map = new Map<string, HostAdapter>();
  register(a: HostAdapter): this {
    this.map.set(a.id, a);
    return this;
  }
  get(id: string): HostAdapter {
    const a = this.map.get(id);
    if (!a) throw new Error(`Unknown host "${id}". Known: ${[...this.map.keys()].join(', ')}`);
    return a;
  }
  list(): HostAdapter[] {
    return [...this.map.values()];
  }
}

export function treeDigest(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  if (fs.statSync(dir).isFile()) return sha(`\0file\0${sha(fs.readFileSync(dir))}`);
  const parts: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(d, e.name);
      const rel = path.relative(dir, full).replace(/\\/g, '/');
      if (e.isSymbolicLink()) parts.push(`${rel}\0link:${fs.readlinkSync(full)}`);
      else if (e.isDirectory()) walk(full);
      else parts.push(`${rel}\0${sha(fs.readFileSync(full))}`);
    }
  };
  walk(dir);
  return sha(parts.join('\n'));
}

export function retryTransient<T>(fn: () => T): T {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e: any) {
      if (attempt >= 5 || !['EIO', 'EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      Atomics.wait(wait, 0, 0, 50 * attempt);
    }
  }
}

export function leftBehind(t: string): string[] {
  const start = `.${path.basename(t)}.removing-`;
  let names: string[] = [];
  try {
    names = fs.readdirSync(path.dirname(t));
  } catch {
  }
  return names.filter((n) => n.startsWith(start) && /^\d+$/.test(n.slice(start.length))).map((n) => path.join(path.dirname(t), n));
}
