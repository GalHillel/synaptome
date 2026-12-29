import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LEGACY, PRODUCT, envPath } from './identity';
import { MIGRATIONS } from './migrations';
import { SETTING_MAPS, settingProblem } from './setting-rules';
import { searchable } from './text';

export const nowIso = () => new Date().toISOString();
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const shortHash = (s: string, n = 10) => sha256(s).slice(0, n);
export const j = (v: unknown) => JSON.stringify(v ?? null);
export function pj<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string' || s === '') return fallback;
  try {
    const v = JSON.parse(s);
    return v === null ? fallback : (v as T);
  } catch {
    return fallback;
  }
}
export function slug(s: string): string {
  const plain = s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const ascii = plain.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  if (!/[^\x00-\x7f]/.test(plain.replace(/[^\p{L}\p{N}]/gu, ''))) return ascii || 'unnamed';
  const tag = sha256(s.normalize('NFKC').toLowerCase()).slice(0, 10);
  return ascii ? `${ascii.slice(0, 69)}-${tag}` : `n-${tag}`;
}

export interface Paths {
  home: string;
  db: string;
  store: string;
  quarantine: string;
  sandboxHosts: string;
  forge: string;
  backups: string;
  cache: string;
}

export function resolveHome(explicit?: string): string {
  if (explicit) return path.resolve(explicit);
  const fromEnv = envPath('HOME');
  if (fromEnv) return path.resolve(fromEnv);
  return defaultHome(PRODUCT.dataDir);
}

export function defaultHome(dataDir: string): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, dataDir);
  return path.join(os.homedir(), `.${dataDir}`);
}

export function isLegacyHome(home: string): boolean {
  return fs.existsSync(path.join(home, LEGACY.dbFile)) && !fs.existsSync(path.join(home, PRODUCT.dbFile));
}

export function pathsFor(home: string): Paths {
  return {
    home,
    db: path.join(home, PRODUCT.dbFile),
    store: path.join(home, 'store'),
    quarantine: path.join(home, 'quarantine'),
    sandboxHosts: path.join(home, 'sandbox-hosts'),
    forge: path.join(home, 'forge'),
    backups: path.join(home, 'backups'),
    cache: path.join(home, 'cache'),
  };
}

type P = string | number | bigint | null | Uint8Array;
const norm = (v: unknown): P => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object' && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v as P;
};

function openUnwritable(file: string): DatabaseSync {
  const place = pathToFileURL(file);
  if (!fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size) place.searchParams.set('immutable', '1');
  return new DatabaseSync(place, { readOnly: true });
}

export class Db {
  raw: DatabaseSync;
  constructor(public file: string, busyMs = 5000, readOnly = false) {
    this.raw = readOnly ? openUnwritable(file) : new DatabaseSync(file);
    if (readOnly) return;
    try {
      this.raw.exec(`PRAGMA busy_timeout=${Math.max(0, Math.floor(busyMs))}; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;`);
    } catch (e) {
      this.raw.close();
      throw e;
    }
  }
  run(sql: string, ...params: unknown[]) {
    return this.raw.prepare(sql).run(...params.map(norm));
  }
  get<T = any>(sql: string, ...params: unknown[]): T | undefined {
    return this.raw.prepare(sql).get(...params.map(norm)) as T | undefined;
  }
  all<T = any>(sql: string, ...params: unknown[]): T[] {
    return this.raw.prepare(sql).all(...params.map(norm)) as T[];
  }
  tx<T>(fn: () => T): T {
    const [begin, commit, undo] = this.raw.isTransaction ? ['SAVEPOINT inner_step', 'RELEASE inner_step', 'ROLLBACK TO inner_step; RELEASE inner_step'] : ['BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK'];
    this.raw.exec(begin);
    try {
      const r = fn();
      this.raw.exec(commit);
      return r;
    } catch (e) {
      if (this.raw.isTransaction) this.raw.exec(undo);
      throw e;
    }
  }
  checkpoint(): boolean {
    return this.get<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)')?.busy === 0;
  }
  seize(): boolean {
    try {
      this.raw.exec('PRAGMA busy_timeout=500; PRAGMA journal_mode=DELETE; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
      return true;
    } catch (e: any) {
      if (![5, 6].includes(e?.errcode & 255)) throw e;
      this.release();
      return false;
    }
  }
  release() {
    this.raw.exec('PRAGMA locking_mode=NORMAL; SELECT 1 FROM sqlite_master LIMIT 1; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  }
  close() {
    this.raw.close();
  }
}

export const likeText = (text: string) => text.replace(/[\\%_]/g, '\\$&');

export const DATABASE_VERSION = 26;

export function migrate(db: Db, backupsDir?: string): { applied: number[]; current: number } {
  db.raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const applied = () => new Set(db.all<{ version: number }>('SELECT version FROM schema_migrations').map((r) => r.version));
  const done = applied();
  const known = DATABASE_VERSION;
  const newest = Math.max(0, ...done);
  if (newest > known) throw new Error(`${db.file} has database schema version ${newest}, written by a newer ${PRODUCT.name}; this version knows up to ${known}. Run the newer version, or use its "${PRODUCT.bin} upgrade --rollback" to return this home to the earlier version.`);
  const pending = MIGRATIONS.filter((m) => !done.has(m.version));
  if (pending.length && done.size && backupsDir && fs.existsSync(db.file)) {
    fs.mkdirSync(backupsDir, { recursive: true });
    const copy = path.join(backupsDir, `${PRODUCT.bin}-pre-v${pending[0].version}-${Date.now()}-${process.pid}.db`);
    db.raw.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    if (applied().size !== done.size) fs.rmSync(copy, { force: true });
  }
  const ran: number[] = [];
  for (const m of pending) {
    db.tx(() => {
      if (db.get('SELECT 1 FROM schema_migrations WHERE version = ?', m.version)) return;
      db.raw.exec(m.sql);
      m.after?.(db);
      db.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)', m.version, m.name, nowIso());
      ran.push(m.version);
    });
  }
  const current = db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0;
  return { applied: ran, current };
}

export interface EventRow {
  id: number;
  ts: string;
  type: string;
  subject: string | null;
  origin: string | null;
  payload: any;
  provenance: Provenance;
}
export type Provenance = 'OBSERVED' | 'INFERRED' | 'UNKNOWN' | 'RECORDED';
const CLAIMED = new Set(['OBSERVED', 'INFERRED', 'UNKNOWN']);
function toEventRow(r: any): EventRow {
  const payload = pj<any>(r.payload, null);
  const claimed = payload && typeof payload.provenance === 'string' && CLAIMED.has(payload.provenance) ? (payload.provenance as Provenance) : null;
  return { ...r, payload, provenance: claimed ?? (/^host\.(session|capability)-/.test(String(r.type)) ? 'OBSERVED' : 'RECORDED') };
}

const nudges = new Set<() => void>();
let nudgeQueued = false;
function nudgeWatchers() {
  if (!nudges.size || nudgeQueued) return;
  nudgeQueued = true;
  setImmediate(() => {
    nudgeQueued = false;
    for (const n of [...nudges]) n();
  });
}

export function emit(db: Db, type: string, subject?: string | null, payload?: unknown, origin?: string): number {
  const r = db.run('INSERT INTO events (ts, type, subject, origin, payload) VALUES (?,?,?,?,?)', nowIso(), type, subject ?? null, origin ?? currentOrigin(), j(payload));
  nudgeWatchers();
  return Number(r.lastInsertRowid);
}

const DELIVERY_ATTEMPTS = 3;
export function watchEvents(db: Db, onEvents: (rows: EventRow[]) => void, opts: { after?: number; intervalMs?: number } = {}): () => void {
  let last = opts.after ?? db.get<{ m: number }>('SELECT COALESCE(MAX(id),0) AS m FROM events')!.m;
  let version = -1;
  let stopped = false;
  let failures = 0;
  const read = (): boolean => {
    while (!stopped) {
      let rows: EventRow[];
      try {
        rows = eventsSince(db, last, 200);
      } catch {
        return false;
      }
      if (!rows.length) return true;
      try {
        onEvents(rows);
      } catch (e) {
        if (++failures < DELIVERY_ATTEMPTS) return false;
        process.emitWarning(`${rows.length} event(s) after ${last} were skipped: ${e instanceof Error ? e.message : e}`);
      }
      failures = 0;
      last = rows[rows.length - 1].id;
      if (rows.length < 200) return true;
    }
    return true;
  };
  const check = () => {
    try {
      const v = db.get<{ data_version: number }>('PRAGMA data_version')!.data_version;
      if ((v !== version || failures) && read()) version = v;
    } catch {
    }
  };
  nudges.add(read);
  const timer = opts.intervalMs === 0 ? null : setInterval(check, opts.intervalMs ?? 250);
  timer?.unref?.();
  read();
  return () => {
    stopped = true;
    nudges.delete(read);
    if (timer) clearInterval(timer);
  };
}
export function eventsSince(db: Db, afterId = 0, limit = 500): EventRow[] {
  return db
    .all<any>('SELECT * FROM events WHERE id > ? ORDER BY id ASC LIMIT ?', afterId, limit)
    .map(toEventRow);
}
export function recentEvents(db: Db, limit = 100, typePrefix?: string): EventRow[] {
  const rows = typePrefix
    ? db.all<any>("SELECT * FROM events WHERE type LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT ?", `${likeText(typePrefix)}%`, limit)
    : db.all<any>('SELECT * FROM events ORDER BY id DESC LIMIT ?', limit);
  return rows.map(toEventRow);
}

const originScope = new AsyncLocalStorage<string>();
let processOrigin = 'cli';
export const setOrigin = (o: string) => {
  processOrigin = o;
};
export const currentOrigin = () => originScope.getStore() ?? processOrigin;
export const withOrigin = <T>(origin: string, fn: () => T): T => originScope.run(origin, fn);

export const DEFAULT_SETTINGS = {
  providers: {
    preferred: ['claude-code-headless', 'anthropic', 'openai', 'gemini', 'ollama'] as string[],
    privacy: 'any' as 'any' | 'local-only',
    disabled: [] as string[],
    models: { anthropic: 'claude-sonnet-5-5' } as Record<string, string>,
    endpoints: { openai: 'https://api.openai.com/v1', ollama: 'http://127.0.0.1:11434/v1' } as Record<string, string>,
    prices: {} as Record<string, { input: number; output: number }>,
  },
  workflow: {
    shell: { enabled: false, allow: [] as string[] },
    approvalRequiredFor: ['installation', 'configuration', 'publishing', 'delete', 'credentials', 'shell'] as string[],
    policyApproves: [] as string[],
    maxParallel: 4,
    defaultTimeoutMs: 5 * 60_000,
    agenticCallTokens: 200_000,
  },
  policy: {
    autoInstallThreshold: 88,
    autoInstall: 'sandbox' as 'off' | 'sandbox',
    weights: {
      usefulness: 15,
      technical: 15,
      security: 20,
      effectiveness: 15,
      compatibility: 10,
      maintenance: 10,
      documentation: 5,
      contextEfficiency: 5,
      provenance: 5,
    },
    allowedLicenses: ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0', 'Unlicense', 'MPL-2.0', 'CC-BY-4.0'],
    denyPublishers: [] as string[],
    denyNamePatterns: [] as string[],
    rules: [] as { id: string; when: Record<string, string | string[]>; effect: 'deny' | 'require-approval' | 'allow-auto'; reason?: string }[],
    defaultEffect: 'allow-auto' as 'allow-auto' | 'require-approval',
    legacyAutoApprove: false,
    officialPublishers: ['anthropics', 'modelcontextprotocol', 'openai', 'google-gemini', 'vercel', 'vercel-labs', 'microsoft', 'github'],
  },
  discovery: {
    disabledSources: [] as string[],
    curatedLists: ['punkpeye/awesome-mcp-servers', 'hesreallyhim/awesome-claude-code', 'ComposioHQ/awesome-claude-skills', 'VoltAgent/awesome-claude-code-subagents'] as string[],
    schedule: { incremental: 'daily', broad: 'weekly', updates: 'daily', gaps: 'daily', full: 'weekly', sources: 'daily' },
    intervals: {} as Record<string, string>,
    watchTickSeconds: 60,
    sourceAdmission: 'ask' as 'ask' | 'allow-listed-shapes',
    maxPerQuery: 100,
    preferredCategories: [] as string[],
    excludedCategories: [] as string[],
    minQualityToRecommend: 60,
  },
  autonomy: {
    mode: 'off' as 'off' | 'observe' | 'autonomous' | 'extended',
    localInventory: false,
    inventoryRoots: [] as string[],
    publishers: [] as string[],
    installRoots: [] as string[],
    perTaskBudget: 3,
    dailyBudget: 25,
    failuresToTrip: 3,
    emergencyStop: false,
    approvedOnly: true,
  },
  hosts: {
    realInstallBudget: 1,
    targets: ['claude-code'],
    claudeProject: '' as string,
  },
  routing: {
    minConfidence: 0.55,
    maxCapabilities: 4,
    contextBudgetTokens: 12000,
    hook: { maxTokens: 800, maxTokensPerCapability: 300, inlineMinConfidence: 0.85, inlineMaxTokens: 1500, shortSkillList: true },
    meaning: { enabled: true, waitMs: 120, idleMinutes: 20 },
  },
  code: { inRequest: false, map: false, whole: false, inSearch: false, ahead: false, outline: false, data: false, rename: false, lean: false },
  output: { shorten: false },
  capsules: { enabled: false, direct: false },
  checks: { afterEdit: false },
  ui: { theme: 'auto' as 'auto' | 'light' | 'dark', mouse: false, onboarded: false },
  service: {
    retentionDays: 30,
    backupsKept: 7,
    cacheBudgetMb: 500,
    adaptiveCadence: true,
  },
};
export type Settings = typeof DEFAULT_SETTINGS;

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
function deepMerge<T>(base: T, over: any): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: any = { ...base };
  for (const k of Object.keys(over)) out[k] = k in (base as any) ? deepMerge((base as any)[k], over[k]) : over[k];
  return out;
}

export function getSettings(db: Db): Settings {
  let s: any = structuredClone(DEFAULT_SETTINGS);
  for (const row of db.all<{ key: string; value: string }>('SELECT key, value FROM settings ORDER BY updated_at, length(key)')) {
    s = deepMerge(s, setPath({}, row.key, pj(row.value, undefined)));
  }
  return s;
}
function setPath(obj: any, key: string, value: unknown) {
  const parts = key.split('.');
  let o = obj;
  parts.forEach((p, i) => {
    if (i === parts.length - 1) o[p] = value;
    else o = o[p] ??= {};
  });
  return obj;
}
export function getPath(obj: any, key: string): unknown {
  return key.split('.').reduce((o, p) => (o != null && Object.hasOwn(Object(o), p) ? o[p] : undefined), obj);
}
export function setSetting(db: Db, key: string, value: unknown) {
  const def = getPath(DEFAULT_SETTINGS, key);
  if (def === undefined) throw new Error(`Unknown setting "${key}"`);
  const entries = settingEntries(key, def, value);
  db.tx(() => {
    const at = [nowIso(), db.get<{ at: string | null }>('SELECT MAX(updated_at) at FROM settings')?.at ?? ''].sort().at(-1)!;
    for (const e of entries) {
      db.run("DELETE FROM settings WHERE key LIKE ? ESCAPE '\\'", `${likeText(e.key)}.%`);
      db.run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', e.key, j(e.value), at);
    }
    emit(db, 'settings.changed', key, { value });
  });
}
function settingEntries(key: string, def: unknown, value: unknown): { key: string; value: unknown }[] {
  if (typeof def !== typeof value || Array.isArray(def) !== Array.isArray(value) || value === null) {
    throw new Error(`Setting "${key}" expects ${Array.isArray(def) ? 'array' : typeof def}`);
  }
  if (isObj(def) && !SETTING_MAPS.has(key)) {
    return Object.entries(value as object).flatMap(([name, v]) => {
      if (!Object.hasOwn(def, name)) throw new Error(`Unknown setting "${key}.${name}"`);
      return settingEntries(`${key}.${name}`, def[name], v);
    });
  }
  const problem = settingProblem(key, value);
  if (problem) throw new Error(`Setting "${key}" ${problem}`);
  return [{ key, value }];
}

export function settingProblems(db: Db): string[] {
  const settings = getSettings(db);
  const walk = (key: string, def: unknown): string[] => {
    const value = getPath(settings, key);
    if (isObj(def) && isObj(value) && !SETTING_MAPS.has(key)) return Object.keys(def).flatMap((name) => walk(`${key}.${name}`, def[name]));
    if (typeof def !== typeof value || Array.isArray(def) !== Array.isArray(value)) return [`${key} has the wrong type`];
    const problem = settingProblem(key, value);
    return problem ? [`${key} ${problem} (it is ${JSON.stringify(value)})`] : [];
  };
  return Object.entries(DEFAULT_SETTINGS).flatMap(([key, def]) => walk(key, def));
}

export interface Sys {
  home: string;
  paths: Paths;
  db: Db;
  settings(): Settings;
  close(): void;
}

export function openForHook(explicitHome?: string, opts: { busyMs?: number } = {}): Sys | null {
  try {
    const home = resolveHome(explicitHome);
    const paths = pathsFor(home);
    if (!fs.existsSync(paths.db) || isLegacyHome(home)) return null;
    const db = new Db(paths.db, opts.busyMs ?? 250);
    try {
      const current = db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0;
      if (current !== DATABASE_VERSION) {
        db.close();
        return null;
      }
    } catch {
      db.close();
      return null;
    }
    return { home, paths, db, settings: () => getSettings(db), close: () => db.close() };
  } catch {
    return null;
  }
}

const HOME_PATHS = [['capabilities', 'snapshot_path'], ['capability_versions', 'snapshot_path'], ['candidates', 'quarantine_path'], ['installations', 'backup_path'], ['installations', 'target_path'], ['forge_candidates', 'path']] as const;

export function rebaseHome(db: Db, home: string): number {
  const note = path.join(home, '.location');
  const known = fs.existsSync(note) ? fs.readFileSync(note, 'utf8').trim() : null;
  if (known === home) return 0;
  let old = known;
  if (!old) {
    const p = db.get<{ p: string }>('SELECT snapshot_path p FROM capability_versions LIMIT 1')?.p ?? db.get<{ p: string }>('SELECT snapshot_path p FROM capabilities WHERE snapshot_path IS NOT NULL LIMIT 1')?.p;
    old = p ? (/^(.*)[\\/]store[\\/][^\\/]+[\\/][^\\/]+[\\/]?$/.exec(p)?.[1] ?? null) : null;
  }
  old = old?.replace(/[\\/]+$/, '') ?? null;
  let changed = 0;
  const ours = /^(store|quarantine|sandbox-hosts|forge|backups|cache)$/;
  if (old && old !== home) {
    db.tx(() => {
      for (const [table, col] of HOME_PATHS) {
        for (const r of db.all<{ rowid: number; p: string }>(`SELECT rowid, ${col} p FROM ${table} WHERE substr(${col}, 1, length(?)) = ?`, old!, old!)) {
          const rest = r.p.slice(old!.length);
          const parts = rest.split(/[\\/]/).filter(Boolean);
          if (!/^[\\/]/.test(rest) || !ours.test(parts[0] ?? '') || parts.includes('..') || parts.includes('.')) continue;
          db.run(`UPDATE ${table} SET ${col}=? WHERE rowid=?`, path.join(home, ...parts), r.rowid);
          changed++;
        }
      }
    });
  }
  try {
    if (!fs.lstatSync(note, { throwIfNoEntry: false })?.isSymbolicLink()) fs.writeFileSync(note, home);
  } catch {
  }
  return changed;
}

const CANNOT_WRITE = new Set(['EACCES', 'EPERM', 'EROFS']);
export const cannotWrite = (e: any): boolean => CANNOT_WRITE.has(e?.code) || (e?.code === 'ERR_SQLITE_ERROR' && [8, 14].includes(e.errcode & 255));

export function openToRead(explicitHome?: string): Sys {
  const home = resolveHome(explicitHome);
  const paths = pathsFor(home);
  const db = new Db(paths.db, 0, true);
  try {
    const version = db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')?.v;
    if (version !== DATABASE_VERSION) throw new Error(`the database in ${home} belongs to another version, and this program may not write there`);
  } catch (e) {
    db.close();
    throw e;
  }
  return { home, paths, db, settings: () => getSettings(db), close: () => db.close() };
}

export function openSystem(explicitHome?: string): Sys {
  const home = resolveHome(explicitHome);
  const paths = pathsFor(home);
  if (isLegacyHome(home)) throw new Error(`${home} holds ${LEGACY.name} data that has not been migrated. Run: ${PRODUCT.bin} migrate --from "${home}" --to <new home>  (the original is never modified)`);
  for (const d of [home, paths.store, paths.quarantine, paths.sandboxHosts, paths.forge, paths.backups, paths.cache]) fs.mkdirSync(d, { recursive: true });
  const db = new Db(paths.db);
  try {
    migrate(db, paths.backups);
    rebaseHome(db, home);
  } catch (e) {
    db.close();
    throw e;
  }
  return { home, paths, db, settings: () => getSettings(db), close: () => db.close() };
}
