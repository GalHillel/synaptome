import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as letOthersRun } from 'node:timers/promises';
import { type Definition, definitionsIn } from './definitions';
import { asksForSide, isSide, languageOf } from './languages';
import { type Near, nearest } from './near';
import { type Piece, piecesOf } from './pieces';
import { askedWords, isName, lastName, namesIn, wordsOf } from './words';

export type { Definition } from './definitions';
export interface Found { path: string; start: number; end: number; name: string | null; score: number }
export interface Defined extends Definition { path: string }
interface Stored { id: number; size: number; mtime: number; hash: string }

const VERSION = 1;
const LARGEST_FILE = 512 * 1024;
const LONGEST_LINE = 2000;
const STEP_MS = 40;
const FILES_KEPT_TOGETHER = 1000;
const MAY_STILL_CHANGE_MS = 2000;
const MOST_WORDS = 40;
const MOST_PIECES_READ = 12_000;
const MOST_RANKED = 300;
const MOST_NAMED = 5;
const NAMED_FIRST = 10;
const WORDS_IN_MEMORY = 16 * 1024 * 1024;
const WEIGHT = { piece: 1, whole: 2, names: 1, place: 0.5, prose: 0.6, side: 0.5 };
const WORDS = `content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 tokenchars '_$'"`;
const TABLES = `
  CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, size INTEGER, mtime REAL, hash TEXT, side INTEGER, code INTEGER);
  CREATE TABLE IF NOT EXISTS definitions(file INTEGER, name TEXT, lower TEXT, kind TEXT, start INTEGER, end INTEGER, signature TEXT, depth INTEGER, exported INTEGER);
  CREATE INDEX IF NOT EXISTS definitions_name ON definitions(lower);
  CREATE INDEX IF NOT EXISTS definitions_file ON definitions(file);
  CREATE TABLE IF NOT EXISTS pieces(id INTEGER PRIMARY KEY, file INTEGER, start INTEGER, end INTEGER, name TEXT);
  CREATE INDEX IF NOT EXISTS pieces_file ON pieces(file);
  CREATE VIRTUAL TABLE IF NOT EXISTS piece_words USING fts5(body, ${WORDS});
  CREATE VIRTUAL TABLE IF NOT EXISTS piece_terms USING fts5vocab(piece_words, row);
  CREATE VIRTUAL TABLE IF NOT EXISTS file_words USING fts5(body, names, ${WORDS});
  INSERT INTO piece_words(piece_words, rank) VALUES('hashsize', ${WORDS_IN_MEMORY});
  INSERT INTO file_words(file_words, rank) VALUES('hashsize', ${WORDS_IN_MEMORY});
  PRAGMA user_version = ${VERSION};`;

function opened(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version && version !== VERSION) throw new Error(`the index has version ${version}`);
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 1000;${TABLES}`);
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

function openedOrNew(file: string): DatabaseSync {
  try {
    return opened(file);
  } catch {
    for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true });
    return opened(file);
  }
}

export class CodeIndex {
  private readonly db: DatabaseSync;
  private readonly ready = new Map<string, ReturnType<DatabaseSync['prepare']>>();

  constructor(file: string, private readonly root: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = openedOrNew(file);
  }

  private sql(text: string) {
    const known = this.ready.get(text) ?? this.db.prepare(text);
    this.ready.set(text, known);
    return known;
  }

  private together(work: () => void): void {
    const [begin, keep, undo] = this.db.isTransaction ? ['SAVEPOINT step', 'RELEASE step', 'ROLLBACK TO step; RELEASE step'] : ['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'];
    this.db.exec(begin);
    try {
      work();
      this.db.exec(keep);
    } catch (e) {
      this.db.exec(undo);
      throw e;
    }
  }

  async update(files: string[]): Promise<{ read: number; gone: number }> {
    const known = new Set((this.sql('SELECT path FROM files').all() as { path: string }[]).map((file) => file.path));
    let read = 0;
    let until = performance.now() + STEP_MS;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [i, file] of files.entries()) {
        if (this.refreshed(file)) read++;
        known.delete(file);
        if (i % FILES_KEPT_TOGETHER === FILES_KEPT_TOGETHER - 1) this.db.exec('COMMIT; BEGIN IMMEDIATE');
        if (performance.now() < until) continue;
        await letOthersRun();
        until = performance.now() + STEP_MS;
      }
      for (const file of known) {
        const old = this.stored(file);
        if (old) this.forget(old.id);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
    return { read, gone: known.size };
  }

  updateOne(file: string): boolean {
    let changed = false;
    this.together(() => {
      changed = this.refreshed(file);
    });
    return changed;
  }

  private stored(file: string): Stored | undefined {
    return this.sql('SELECT id, size, mtime, hash FROM files WHERE path = ?').get(file) as unknown as Stored | undefined;
  }

  private refreshed(file: string): boolean {
    const was = this.stored(file);
    const place = path.join(this.root, file);
    let bytes: Buffer;
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(place);
      if (!stat.isFile() || stat.size > LARGEST_FILE) throw new Error('not a file to index');
      if (was?.size === stat.size && was.mtime === stat.mtimeMs && Date.now() - stat.mtimeMs > MAY_STILL_CHANGE_MS) return false;
      bytes = fs.readFileSync(place);
    } catch {
      if (was) this.forget(was.id);
      return !!was;
    }
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (was?.hash === hash) {
      this.sql('UPDATE files SET size = ?, mtime = ? WHERE id = ?').run(stat.size, stat.mtimeMs, was.id);
      return false;
    }
    if (was) this.forget(was.id);
    this.add(file, bytes.includes(0) ? '' : bytes.toString('utf8'), stat, hash);
    return true;
  }

  private forget(id: number): void {
    this.sql('DELETE FROM piece_words WHERE rowid IN (SELECT id FROM pieces WHERE file = ?)').run(id);
    this.sql('DELETE FROM file_words WHERE rowid = ?').run(id);
    for (const table of ['pieces', 'definitions']) this.sql(`DELETE FROM ${table} WHERE file = ?`).run(id);
    this.sql('DELETE FROM files WHERE id = ?').run(id);
  }

  private add(file: string, text: string, { size, mtimeMs }: fs.Stats, hash: string): void {
    const language = languageOf(file);
    const definitions = language ? definitionsIn(text, language) : [];
    const code = definitions.some(({ kind }) => kind !== 'constant');
    const { lastInsertRowid: id } = this.sql('INSERT INTO files(path, size, mtime, hash, side, code) VALUES(?, ?, ?, ?, ?, ?)').run(file, size, mtimeMs, hash, Number(isSide(file)), Number(code));
    for (const d of definitions) this.sql('INSERT INTO definitions VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, d.name, d.name.toLowerCase(), d.kind, d.start, d.end, d.signature, d.depth, Number(d.exported));
    const lines = text.split('\n').map((line) => line.slice(0, LONGEST_LINE));
    const bodies = piecesOf(lines, definitions).map(({ start, end, name }) => {
      const body = wordsOf(lines.slice(start - 1, end).join('\n')).join(' ');
      const { lastInsertRowid: piece } = this.sql('INSERT INTO pieces(file, start, end, name) VALUES(?, ?, ?, ?)').run(id, start, end, name);
      this.sql('INSERT INTO piece_words(rowid, body) VALUES(?, ?)').run(piece, body);
      return body;
    });
    this.sql('INSERT INTO file_words(rowid, body, names) VALUES(?, ?, ?)').run(id, bodies.join(' '), wordsOf(definitions.map(({ name }) => name).join(' ')).join(' '));
  }

  define(name: string, limit = 20): Defined[] {
    const rows = this.sql(`SELECT f.path, d.name, d.kind, d.start, d.end, d.signature, d.depth, d.exported FROM definitions d JOIN files f ON f.id = d.file WHERE d.lower = ?
      ORDER BY d.name <> ?, f.side, d.kind = 'constant', d.depth, instr(lower(f.path), d.lower) = 0, f.path, d.start LIMIT ?`).all(name.toLowerCase(), name, limit);
    return rows.map((row: any) => ({ ...row, exported: !!row.exported }));
  }

  near(name: string, limit: number, folder?: string): Near {
    const rows = this.sql(`SELECT f.path, d.name, d.kind, d.start, d.end, d.signature, d.depth, d.exported FROM definitions d JOIN files f ON f.id = d.file WHERE instr(d.lower, ?)`).all(name.toLowerCase());
    return nearest(rows.map((row: any) => ({ ...row, exported: !!row.exported })), name, limit, folder);
  }

  outline(file: string): Definition[] {
    const rows = this.sql('SELECT d.name, d.kind, d.start, d.end, d.signature, d.depth, d.exported FROM definitions d JOIN files f ON f.id = d.file WHERE f.path = ? ORDER BY d.rowid').all(file);
    return rows.map((row: any) => ({ ...row, exported: !!row.exported }));
  }

  private telling(words: string[]): string[] {
    const counted = words.map((word) => ({ word, pieces: (this.sql('SELECT doc FROM piece_terms WHERE term = ?').get(word) as { doc: number } | undefined)?.doc ?? 0 }));
    let read = 0;
    return counted
      .filter(({ pieces }) => pieces)
      .sort((a, b) => a.pieces - b.pieces)
      .filter(({ pieces }, i) => (read += pieces) <= MOST_PIECES_READ || !i)
      .map(({ word }) => word);
  }

  search(query: string, limit = 5): Found[] {
    const words = this.telling(askedWords(query).slice(0, MOST_WORDS));
    if (!words.length) return [];
    const any = `(${words.map((word) => `"${word}"`).join(' OR ')})`;
    const pieces = this.sql(`SELECT p.file, p.start, p.end, p.name, -piece_words.rank AS score FROM piece_words JOIN pieces p ON p.id = piece_words.rowid
      WHERE piece_words MATCH ? ORDER BY piece_words.rank, p.id LIMIT ?`).all(any, MOST_RANKED) as unknown as (Piece & { file: number; score: number })[];
    const inFiles = (column: string) => ofBest(this.sql('SELECT rowid AS file, -rank AS score FROM file_words WHERE file_words MATCH ? ORDER BY rank, rowid LIMIT ?').all(`${column} : ${any}`, MOST_RANKED) as { file: number; score: number }[]);
    const [piece, whole, names] = [ofBest(pieces), inFiles('body'), inFiles('names')];
    const wanted = isName(query.trim()) ? [lastName(query.trim())] : namesIn(query);
    const defined = new Map(wanted.flatMap((name) => this.define(name, MOST_NAMED)).toReversed().map((d) => [d.path, d]));
    const sideCounts = asksForSide(query) ? 1 : WEIGHT.side;
    const found = new Map<string, Found>();
    for (const id of new Set([...piece.keys(), ...whole.keys(), ...names.keys()])) {
      const file = this.sql('SELECT path, side, code FROM files WHERE id = ?').get(id) as { path: string; side: number; code: number };
      const place = new Set(wordsOf(file.path.replace(/\.\w+$/, '').split('/').slice(-3).join(' ')));
      const inPlace = words.filter((word) => place.has(word)).length / words.length;
      const score = WEIGHT.piece * (piece.get(id) ?? 0) + WEIGHT.whole * (whole.get(id) ?? 0) + WEIGHT.names * (names.get(id) ?? 0) + WEIGHT.place * inPlace;
      const { start, end, name } = pieces.find((p) => p.file === id) ?? { start: 1, end: 1, name: null };
      found.set(file.path, { path: file.path, start, end, name, score: score * (file.code ? 1 : WEIGHT.prose) * (file.side ? sideCounts : 1) });
    }
    for (const [place, { start, end, name }] of defined) found.set(place, { path: place, start, end, name, score: NAMED_FIRST + (found.get(place)?.score ?? 0) });
    return [...found.values()].sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)).slice(0, limit);
  }

  close(): void {
    this.db.close();
  }
}

function ofBest(rows: { file: number; score: number }[]): Map<number, number> {
  const best = new Map<number, number>();
  for (const { file, score } of rows) if (!best.has(file)) best.set(file, score / rows[0].score);
  return best;
}
