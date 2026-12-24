import fs from 'node:fs';
import path from 'node:path';

export const DIMENSIONS = 256;
export const PACK_FILES = ['tokens.bin', 'vectors.bin', 'english.bin'] as const;
const EMPTY = 0xffffffff;
const LONGEST_TOKEN = 24;
const FINE = 8192;
const MOST_KEPT = 5000;

export function hashToken(token: string): [slot: number, mark: number] {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
    b ^= b >>> 13;
  }
  return [a >>> 0, b >>> 0];
}

export function tokenTable(entries: [token: string, id: number][]): Uint32Array {
  let size = 1024;
  while (size < entries.length * 2) size *= 2;
  const table = new Uint32Array(size * 2).fill(EMPTY);
  for (const [token, id] of entries) {
    const [hash, mark] = hashToken(token);
    let slot = hash & (size - 1);
    while (table[slot * 2 + 1] !== EMPTY) {
      if (table[slot * 2] === mark) throw new Error(`Two tokens share a mark: ${token}`);
      slot = (slot + 1) & (size - 1);
    }
    table[slot * 2] = mark;
    table[slot * 2 + 1] = id;
  }
  return table;
}

export function encodeEnglish(words: { word: string; vector: Float32Array }[]): Buffer {
  const names = Buffer.from(words.map((w) => w.word).join('\n'));
  const head = Buffer.alloc(8);
  head.writeUInt32LE(words.length, 0);
  head.writeUInt32LE(names.length, 4);
  const rows = Int8Array.from(words.flatMap((w) => [...w.vector].map((x) => Math.round(x * 127))));
  return Buffer.concat([head, names, Buffer.from(rows.buffer)]);
}

export function unit(vector: Float32Array): Float32Array {
  const length = Math.hypot(...vector);
  return length ? vector.map((x) => x / length) : vector;
}

function product(wanted: Int32Array, rows: Int8Array, start: number): number {
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  for (let i = 0, at = start; i < DIMENSIONS; i += 4, at += 4) {
    a = (a + Math.imul(wanted[i], rows[at])) | 0;
    b = (b + Math.imul(wanted[i + 1], rows[at + 1])) | 0;
    c = (c + Math.imul(wanted[i + 2], rows[at + 2])) | 0;
    d = (d + Math.imul(wanted[i + 3], rows[at + 3])) | 0;
  }
  return a + b + c + d;
}

export interface Match {
  word: string;
  similarity: number;
}

export class WordVectors {
  private readonly english: string[];
  private readonly rows: Int8Array;
  private readonly file: number;
  private readonly known: Set<string>;
  private tokenIds: Uint32Array | undefined;
  private readonly kept = new Map<string, Match[]>();

  constructor(private readonly folder: string) {
    const english = fs.readFileSync(path.join(folder, 'english.bin'));
    const names = english.readUInt32LE(4);
    this.english = english.toString('utf8', 8, 8 + names).split('\n');
    this.rows = new Int8Array(english.buffer, english.byteOffset + 8 + names, this.english.length * DIMENSIONS);
    this.known = new Set(this.english);
    const rows = fs.statSync(path.join(folder, 'vectors.bin')).size / DIMENSIONS;
    if (!rows || !Number.isInteger(rows)) throw new Error(`${path.join(folder, 'vectors.bin')} is damaged`);
    this.file = fs.openSync(path.join(folder, 'vectors.bin'), 'r');
  }

  close(): void {
    fs.closeSync(this.file);
  }

  isEnglish(word: string): boolean {
    return this.known.has(word.toLowerCase());
  }

  private get table(): Uint32Array {
    if (!this.tokenIds) {
      const tokens = fs.readFileSync(path.join(this.folder, 'tokens.bin'));
      this.tokenIds = new Uint32Array(tokens.buffer.slice(tokens.byteOffset, tokens.byteOffset + tokens.byteLength));
    }
    return this.tokenIds;
  }

  private id(token: string): number | null {
    const size = this.table.length / 2;
    const [hash, mark] = hashToken(token);
    for (let step = 0; step < size; step++) {
      const slot = (hash + step) & (size - 1);
      if (this.table[slot * 2 + 1] === EMPTY) return null;
      if (this.table[slot * 2] === mark) return this.table[slot * 2 + 1];
    }
    return null;
  }

  tokens(word: string): number[] {
    const chars = [...word.toLowerCase()];
    const out: number[] = [];
    for (let i = 0; i < chars.length; ) {
      let end = Math.min(chars.length, i + LONGEST_TOKEN);
      let id: number | null = null;
      for (; end > i && id === null; end--) {
        const piece = chars.slice(i, end).join('');
        id = this.id(i ? `##${piece}` : piece) ?? (i ? this.id(piece) : null);
      }
      if (id === null) i++;
      else {
        out.push(id);
        i = end + 1;
      }
    }
    return out;
  }

  vector(word: string): Float32Array | null {
    const ids = this.tokens(word);
    if (!ids.length) return null;
    const sum = new Float32Array(DIMENSIONS);
    const row = new Int8Array(DIMENSIONS);
    for (const id of ids) {
      if (fs.readSync(this.file, row, 0, DIMENSIONS, id * DIMENSIONS) !== DIMENSIONS) return null;
      for (let i = 0; i < DIMENSIONS; i++) sum[i] += row[i];
    }
    return unit(sum);
  }

  nearest(word: string, count = 1): Match[] {
    const key = `${count} ${word}`;
    const before = this.kept.get(key);
    if (before) return before;
    if (this.kept.size >= MOST_KEPT) this.kept.clear();
    const found = this.search(word, count);
    this.kept.set(key, found);
    return found;
  }

  private search(word: string, count: number): Match[] {
    const vector = this.vector(word);
    if (!vector) return [];
    const { rows } = this;
    const wanted = Int32Array.from(vector, (x) => Math.round(x * FINE));
    const best: Match[] = [];
    for (let w = 0, at = 0; w < this.english.length; w++, at += DIMENSIONS) {
      const similarity = product(wanted, rows, at) / (127 * FINE);
      if (best.length === count && similarity <= best[count - 1].similarity) continue;
      best.push({ word: this.english[w], similarity });
      best.sort((a, b) => b.similarity - a.similarity);
      best.length = Math.min(best.length, count);
    }
    return best;
  }
}
