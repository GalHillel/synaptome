import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { retryTransient } from '@synaptome/adapters/base';
import { type Sys, assertOwner, j, nowIso, pj, sha256 } from '@synaptome/core';

/* =====================================================================
 * The autonomy decision log and its anchor (D-079, closing review F7).
 *
 * Every row is chained with an HMAC under a random key kept in its own file in the home (mode 0600), so a row cannot be
 * edited, inserted or forged without the key. The newest entry (its number, its hash, the number of entries, today's
 * authorizations and a digest of the stored autonomy profile) is signed and written to a file outside the database and
 * to a second copy, so removing the newest rows, the whole log, either file or the key is noticed too. When the check
 * fails the engine stops acting and says why; only the owner can accept the log as it is (`reanchorAutonomyLog`).
 *
 * Limits, stated and not hidden: a process of the same OS user can read the key and sign what it likes, and can put back
 * an older copy of the whole home (database and files together). On Windows the mode bits mean nothing: the file has the
 * permissions of the user's profile folder. The boundary against such a process is the host's permission system.
 *
 * Crash safety: the head is written before the row is committed, marked `pending` and carrying the head it follows; it is
 * finished after the commit. Whichever of the two the database then holds is the true one.
 * ===================================================================== */

const GENESIS = '0'.repeat(64);
const KEY = 'autonomy.key';
const HEAD = 'autonomy-head.json';
const COPY = 'autonomy-head.copy.json';

interface Mark { seq: number; entries: number; hash: string; day: string; allowed: number; profile: string }
interface Head extends Mark {
  v: 1;
  at: string;
  /** Rows up to here were accepted by the owner as they were: kept as history, not vouched for. */
  base: { seq: number; entries: number; digest: string };
  pending?: true;
  prior?: Mark;
}
export interface LogCheck { ok: boolean; entries: number; brokenAt: number | null; reason?: string }
export interface LogEntry { capabilityId?: string | null; action: string; decision: string; actor: string; origin: string; taskId?: string | null; reasons: string[]; evidence?: Record<string, unknown> }

const at = (sys: Sys, f: string) => path.join(sys.home, f);
const hmac = (key: string, kind: 'row' | 'head', text: string) => crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(`${kind}\n${text}`).digest('hex');
const COLUMNS = ['id', 'at', 'capability_id', 'action', 'decision', 'mode', 'actor', 'origin', 'task_id', 'reasons', 'evidence'] as const;
const rowText = (r: any) => JSON.stringify(COLUMNS.map((c) => r[c] ?? null));
const rowHash = (key: string, prev: string, r: any) => hmac(key, 'row', `${prev}\n${rowText(r)}`);
const today = () => new Date().toISOString().slice(0, 10);
const authorized = (e: { action: string; decision: string; evidence?: Record<string, unknown> }) => e.action === 'authorize' && e.decision === 'ALLOW' && e.evidence?.acted === 1;
/** The profile as stored (not as merged with defaults, which change between versions). */
const profileDigest = (sys: Sys) => sha256(JSON.stringify(sys.db.all("SELECT key, value FROM settings WHERE key='autonomy' OR key LIKE 'autonomy.%' ORDER BY key")));
const tipOf = (sys: Sys) => sys.db.get<{ id: number; hash: string }>('SELECT id, hash FROM autonomy_log ORDER BY id DESC LIMIT 1') ?? { id: 0, hash: GENESIS };
const countOf = (sys: Sys) => sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM autonomy_log')!.n;

function write(file: string, text: string) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  retryTransient(() => fs.renameSync(tmp, file));
}
const signed = (key: string, head: Head) => `${JSON.stringify({ head, mac: hmac(key, 'head', JSON.stringify(head)) })}\n`;
function readHead(file: string, key: string): Head | null {
  const p = pj<{ head?: Head; mac?: string }>(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', {});
  return p.head && p.mac === hmac(key, 'head', JSON.stringify(p.head)) ? p.head : null;
}
const writeHeads = (sys: Sys, key: string, head: Head) => {
  for (const f of [HEAD, COPY]) write(at(sys, f), signed(key, head));
};

type Anchor = { state: 'none' } | { state: 'bad'; reason: string; key?: string; head?: Head } | { state: 'ok'; key: string; head: Head };
/** Reads the key and both heads, and settles which head the database holds. Call inside a transaction. */
function readAnchor(sys: Sys): Anchor {
  const present = [KEY, HEAD, COPY].filter((f) => fs.existsSync(at(sys, f)));
  const tip = tipOf(sys);
  const entries = countOf(sys);
  // Only a home that never decided anything, with autonomy off, may start without an anchor.
  if (!present.length) return entries === 0 && sys.settings().autonomy.mode === 'off' ? { state: 'none' } : { state: 'bad', reason: 'its key and signed head are missing' };
  if (!present.includes(KEY)) return { state: 'bad', reason: `its key file (${KEY}) is missing` };
  const key = fs.readFileSync(at(sys, KEY), 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(key)) return { state: 'bad', reason: `its key file (${KEY}) is damaged` };
  const head = readHead(at(sys, HEAD), key);
  const copy = readHead(at(sys, COPY), key);
  if (!head || !copy) return { state: 'bad', reason: `its signed head (${head ? COPY : HEAD}) is missing or does not match the key`, key, head: head ?? copy ?? undefined };
  const same = (a: Mark, b?: Mark) => !!b && a.seq === b.seq && a.hash === b.hash;
  if (!same(copy, head) && !same(copy, head.prior)) return { state: 'bad', reason: 'its two signed heads disagree', key, head: copy.seq > head.seq ? copy : head };
  const held = (m: Mark) => m.seq === tip.id && m.hash === tip.hash && m.entries === entries;
  const { pending, prior, ...final } = head;
  const now: Head | null = held(head) ? final : pending && prior && held(prior) ? { ...final, ...prior } : null;
  if (!now) return { state: 'bad', reason: tip.id < head.seq ? 'its newest entries are missing' : 'its entries do not match its signed head', key, head };
  if (now.profile !== profileDigest(sys)) return { state: 'bad', reason: 'the autonomy settings were changed outside Synaptome', key, head };
  return { state: 'ok', key, head: now };
}

/** Runs `fn` in one transaction with its log entries, then finishes the head they left pending. */
export function anchored<T>(sys: Sys, fn: () => T): T {
  if (sys.db.raw.isTransaction) return fn();
  const r = sys.db.tx(fn);
  try {
    sys.db.tx(() => {
      const a = readAnchor(sys);
      if (a.state === 'ok') writeHeads(sys, a.key, a.head);
    });
  } catch {
    /* a pending head is a valid state: the next entry finishes it */
  }
  return r;
}

/**
 * Appends one entry. `change` writes the autonomy settings this entry records: it runs between the check and the new
 * head, so only a change made here is vouched for. On a log that fails its check the entry is still written (what happened
 * is worth knowing), but the head is not advanced: recording never repairs.
 */
export function logAutonomy(sys: Sys, e: LogEntry, change?: () => void): number {
  return anchored(sys, () => {
    let a = readAnchor(sys);
    if (a.state === 'none') {
      const key = crypto.randomBytes(32).toString('hex');
      const head: Head = { v: 1, seq: 0, entries: 0, hash: GENESIS, day: today(), allowed: 0, profile: profileDigest(sys), at: nowIso(), base: { seq: 0, entries: 0, digest: sha256('') } };
      write(at(sys, KEY), `${key}\n`);
      writeHeads(sys, key, head);
      a = { state: 'ok', key, head };
    }
    change?.();
    const tip = tipOf(sys);
    const row: any = { id: tip.id + 1, at: nowIso(), capability_id: e.capabilityId ?? null, action: e.action, decision: e.decision, mode: String(sys.settings().autonomy.mode), actor: e.actor, origin: e.origin, task_id: e.taskId ?? null, reasons: j(e.reasons), evidence: j(e.evidence ?? {}) };
    const hash = a.state === 'ok' ? rowHash(a.key, tip.hash, row) : sha256(`${tip.hash}\n${rowText(row)}`);
    sys.db.run(`INSERT INTO autonomy_log (${COLUMNS.join(', ')}, prev_hash, hash) VALUES (${COLUMNS.map(() => '?').join(',')},?,?)`, ...COLUMNS.map((c) => row[c]), tip.hash, hash);
    if (a.state === 'ok') {
      const { seq, entries, hash: last, day: lastDay, allowed, profile, v, base } = a.head;
      const prior: Mark = { seq, entries, hash: last, day: lastDay, allowed, profile };
      const day = today();
      const head: Head = { v, seq: row.id, entries: entries + 1, hash, day, allowed: (lastDay === day ? allowed : 0) + (authorized(e) ? 1 : 0), profile: profileDigest(sys), at: row.at, base, pending: true, prior };
      write(at(sys, COPY), signed(a.key, a.head)); // the copy never lags by more than one entry
      write(at(sys, HEAD), signed(a.key, head));
    }
    return row.id as number;
  });
}

const mapLog = (r: any) => ({ id: r.id as number, at: r.at as string, capabilityId: r.capability_id as string | null, action: r.action as string, decision: r.decision as string, mode: r.mode as string, actor: r.actor as string, origin: r.origin as string, taskId: r.task_id as string | null, reasons: pj<string[]>(r.reasons, []), evidence: pj<Record<string, unknown>>(r.evidence, {}), prevHash: r.prev_hash as string, hash: r.hash as string });
export function listAutonomyLog(sys: Sys, o: { limit?: number; capabilityId?: string } = {}) {
  return sys.db.all<any>(`SELECT * FROM autonomy_log ${o.capabilityId ? 'WHERE capability_id=?' : ''} ORDER BY id DESC LIMIT ?`, ...(o.capabilityId ? [o.capabilityId] : []), o.limit ?? 100).map(mapLog);
}

const allRows = (sys: Sys) => sys.db.all<any>('SELECT * FROM autonomy_log ORDER BY id');
const digestRows = (rows: any[]) => rows.reduce((d, r) => sha256(`${d}\n${r.prev_hash}\n${r.hash}\n${rowText(r)}`), sha256(''));
/** Checks the anchor against the database and, unless `quick`, every entry. */
export function verifyAutonomyLog(sys: Sys, o: { quick?: boolean } = {}): LogCheck {
  return sys.db.tx(() => {
    const a = readAnchor(sys);
    const entries = countOf(sys);
    if (a.state === 'none') return { ok: true, entries, brokenAt: null };
    if (!o.quick && a.key && a.head) {
      const { base } = a.head;
      const rows = allRows(sys);
      const old = rows.filter((r) => r.id <= base.seq);
      if (digestRows(old) !== base.digest) return { ok: false, entries, brokenAt: base.seq, reason: 'entries sealed at the last re-anchor were changed or removed' };
      let prev = old.at(-1)?.hash ?? GENESIS;
      for (const r of rows.slice(old.length)) {
        if (r.prev_hash !== prev || r.hash !== rowHash(a.key, prev, r)) return { ok: false, entries, brokenAt: r.id, reason: a.state === 'bad' ? a.reason : `entry ${r.id} was changed, or an entry before it was removed` };
        prev = r.hash;
      }
    }
    return a.state === 'bad' ? { ok: false, entries, brokenAt: null, reason: a.reason } : { ok: true, entries, brokenAt: null };
  });
}

/** Entries up to here are history the owner accepted, not evidence the engine acts on. */
export const anchorBase = (sys: Sys): number => {
  const a = readAnchor(sys);
  return a.state === 'ok' ? a.head.base.seq : Number.MAX_SAFE_INTEGER;
};
/** Today's authorizations from the signed head (the rows give the same number while the log is intact). */
export const anchoredAllowedToday = (sys: Sys): number => {
  const a = readAnchor(sys);
  return a.state !== 'none' && a.head?.day === today() ? a.head.allowed : 0;
};

/**
 * The owner accepts the log as it is, after looking at it: a new key, the existing entries sealed as history (kept, no
 * longer evidence for anything), today's count carried over, and an entry saying what was wrong.
 */
export function reanchorAutonomyLog(sys: Sys, opts: { origin: string; reason: string }): LogCheck {
  assertOwner(opts.origin, 'Accepting the autonomy log as it is');
  if (!opts.reason?.trim()) throw new Error('a reason is required to re-anchor the log');
  return anchored(sys, () => {
    const was = verifyAutonomyLog(sys);
    const rows = allRows(sys);
    const day = today();
    const counted = rows.filter((r) => r.at.slice(0, 10) === day && authorized({ ...r, evidence: pj(r.evidence, {}) })).length;
    const allowed = Math.max(counted, anchoredAllowedToday(sys));
    const tip = tipOf(sys);
    const key = crypto.randomBytes(32).toString('hex');
    write(at(sys, KEY), `${key}\n`);
    writeHeads(sys, key, { v: 1, seq: tip.id, entries: rows.length, hash: tip.hash, day, allowed, profile: profileDigest(sys), at: nowIso(), base: { seq: tip.id, entries: rows.length, digest: digestRows(rows) } });
    logAutonomy(sys, { action: 'reanchor', decision: 'RECORDED', actor: opts.origin, origin: opts.origin, reasons: [opts.reason.trim()], evidence: { was } });
    return verifyAutonomyLog(sys);
  });
}
