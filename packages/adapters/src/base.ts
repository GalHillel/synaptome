import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HostAdapter } from '@synaptome/core';

/** The parts of this package that the per-prompt hook reaches through acquisition: no file formats, no manifests. */

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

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

/** Fingerprint of a directory: every file's relative path and bytes (marker included). Null when it does not exist. */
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

/**
 * Repeats a file operation that failed with an error Windows raises transiently while another process (often an
 * antivirus scan) holds a just-written file: EIO, EPERM, EBUSY, EACCES. Up to 5 tries over about 0.75 s; any other
 * error, or the last failure, is thrown unchanged. Seen in the six-process stress test under load.
 */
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
