import crypto from 'node:crypto';
import os from 'node:os';
import { PRODUCT, type Sys, emit, notify } from '@synaptome/core';
import { type ConnectorRegistry, type ScanReport, scan, sourceGate, syncSources } from './index';
import { cadenceMs, runDueJobs } from './scheduler';

/* =====================================================================
 * `synaptome discover watch` (plan NG M4.5): foreground continuous discovery. One process per home keeps every
 * enabled source in sync on its own schedule while its terminal is open; nothing is registered with the operating
 * system. A database row holds the instance (owner token, PID, heartbeat); a second watcher refuses to start while the
 * first is alive, and takes over only when the first stopped beating. Full syncs store each page with its checkpoint
 * (scan `onPage`), so a killed watcher's walk resumes where it was. Scans go through `scan()`, so terms, backoff and
 * budgets apply exactly as for a manual scan.
 * ===================================================================== */

const ROW = 'discover';
export const WATCH_STALE_MS = 30_000;

export interface WatchClaim { ok: true; owner: string }
export interface WatchBusy { ok: false; reason: string; pid: number | null; host: string | null; heartbeatAt: string | null }

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === 'EPERM';
  }
};

/** Takes the watcher row unless a live watcher holds it (fresh heartbeat, and its process alive when on this host). */
export function claimWatch(sys: Sys, o: { now?: Date; staleMs?: number; pid?: number; host?: string } = {}): WatchClaim | WatchBusy {
  const now = o.now ?? new Date();
  const pid = o.pid ?? process.pid;
  const host = o.host ?? os.hostname();
  const owner = crypto.randomUUID();
  return sys.db.tx(() => {
    const row = sys.db.get<any>('SELECT * FROM watch_state WHERE id=?', ROW);
    if (row?.owner) {
      const age = row.heartbeat_at ? now.getTime() - Date.parse(row.heartbeat_at) : Infinity;
      const alive = age < (o.staleMs ?? WATCH_STALE_MS) && (row.host !== host || pidAlive(row.pid));
      if (alive) return { ok: false as const, reason: `another watcher is running (process ${row.pid} on ${row.host}, heartbeat ${Math.round(age / 1000)} s ago)`, pid: row.pid, host: row.host, heartbeatAt: row.heartbeat_at };
    }
    const at = now.toISOString();
    if (row) sys.db.run('UPDATE watch_state SET owner=?, pid=?, host=?, started_at=?, heartbeat_at=?, stopped_at=NULL, stop_reason=?, current_job=NULL WHERE id=?', owner, pid, host, at, at, row.owner ? `took over from process ${row.pid}, which stopped beating` : null, ROW);
    else sys.db.run('INSERT INTO watch_state (id, owner, pid, host, started_at, heartbeat_at) VALUES (?,?,?,?,?,?)', ROW, owner, pid, host, at, at);
    return { ok: true as const, owner };
  });
}

/** Heartbeat of the running watcher; false when it no longer owns the row (another one took over). */
export function watchHeartbeat(sys: Sys, owner: string, now = new Date(), currentJob?: string | null): boolean {
  const r = currentJob === undefined
    ? sys.db.run('UPDATE watch_state SET heartbeat_at=? WHERE id=? AND owner=?', now.toISOString(), ROW, owner)
    : sys.db.run('UPDATE watch_state SET heartbeat_at=?, current_job=? WHERE id=? AND owner=?', now.toISOString(), currentJob, ROW, owner);
  return Number(r.changes) > 0;
}

export function releaseWatch(sys: Sys, owner: string, reason: string, now = new Date()) {
  sys.db.run('UPDATE watch_state SET owner=NULL, stopped_at=?, stop_reason=?, current_job=NULL WHERE id=? AND owner=?', now.toISOString(), reason, ROW, owner);
}

/** Pauses or resumes the whole watcher, or one source. Works from another terminal while the watcher runs. */
export function setWatchPaused(sys: Sys, paused: boolean, sourceId?: string) {
  if (!sys.db.get('SELECT 1 FROM watch_state WHERE id=?', ROW)) sys.db.run('INSERT INTO watch_state (id) VALUES (?)', ROW);
  if (!sourceId) {
    sys.db.run('UPDATE watch_state SET paused=? WHERE id=?', paused ? 1 : 0, ROW);
    return;
  }
  const row = sys.db.get<{ paused_sources: string }>('SELECT paused_sources FROM watch_state WHERE id=?', ROW)!;
  const set = new Set<string>(JSON.parse(row.paused_sources || '[]'));
  if (paused) set.add(sourceId);
  else set.delete(sourceId);
  sys.db.run('UPDATE watch_state SET paused_sources=? WHERE id=?', JSON.stringify([...set].sort()), ROW);
}

/* ---------- what is due ---------- */

export interface WatchJob { sourceId: string; mode: 'incremental' | 'full'; reason: string; due: boolean; nextDue: string | null }

const lastRun = (sys: Sys, sourceId: string, mode: string, statuses: string[]) =>
  sys.db.get<{ t: string }>(`SELECT MAX(started_at) t FROM scan_runs WHERE source_id=? AND mode=? AND status IN (${statuses.map(() => '?').join(',')})`, sourceId, mode, ...statuses)?.t ?? null;

/**
 * Jobs per enabled source, in priority order: an interrupted full sync (resumed now), the incremental scan at the
 * source's cadence (`discovery.intervals.<id>`, else `discovery.schedule.incremental`), and the reconciling full sync
 * of sources that can be walked completely (`discovery.schedule.full`; due at once if never completed).
 */
export function watchPlan(sys: Sys, reg: ConnectorRegistry, now = new Date()): WatchJob[] {
  syncSources(sys, reg);
  const settings = sys.settings().discovery;
  const state = sys.db.get<{ paused_sources: string }>('SELECT paused_sources FROM watch_state WHERE id=?', ROW);
  const pausedSources = new Set<string>(JSON.parse(state?.paused_sources || '[]'));
  const jobs: WatchJob[] = [];
  for (const c of reg.list()) {
    const row = sys.db.get<{ enabled: number }>('SELECT enabled FROM sources WHERE id=?', c.id);
    if (!row?.enabled || c.kind === 'host-inventory' || (c.terms && !c.terms.allowed) || pausedSources.has(c.id)) continue;
    const at = (iso: string | null, every: number | null) => (every == null ? null : iso ? new Date(Date.parse(iso) + every).toISOString() : now.toISOString());
    if (c.supportsFullSync) {
      const lastComplete = lastRun(sys, c.id, 'full', ['completed']);
      const lastAttempt = lastRun(sys, c.id, 'full', ['completed', 'partial', 'failed']);
      const cur = sys.db.get<{ cursor: string | null }>('SELECT cursor FROM sources WHERE id=?', c.id)?.cursor;
      let checkpoint = false;
      try {
        checkpoint = !!(cur && JSON.parse(cur)?.fullResume);
      } catch {
        /* unreadable cursor: no checkpoint */
      }
      if (checkpoint || (lastAttempt && lastAttempt !== lastComplete)) jobs.push({ sourceId: c.id, mode: 'full', reason: 'resume the interrupted full sync from its checkpoint', due: true, nextDue: now.toISOString() });
      else {
        const nextDue = at(lastComplete, cadenceMs(settings.schedule.full ?? 'weekly'));
        jobs.push({ sourceId: c.id, mode: 'full', reason: lastComplete ? 'reconciling full sync' : 'first full sync', due: nextDue != null && Date.parse(nextDue) <= now.getTime(), nextDue });
      }
    }
    const adaptive = !settings.intervals?.[c.id] && (sys.settings() as any).service?.adaptiveCadence !== false ? adaptiveCadence(sys, c.id, settings.schedule.incremental) : null;
    const cadence = settings.intervals?.[c.id] ?? adaptive?.cadence ?? settings.schedule.incremental;
    const nextInc = at(lastRun(sys, c.id, 'incremental', ['completed', 'partial', 'failed']), cadenceMs(cadence));
    jobs.push({ sourceId: c.id, mode: 'incremental', reason: `incremental scan (${cadence}${adaptive && adaptive.cadence !== settings.schedule.incremental ? `, adaptive: ${adaptive.why}` : ''})`, due: nextInc != null && Date.parse(nextInc) <= now.getTime(), nextDue: nextInc });
  }
  const rank = (j: WatchJob) => (j.mode === 'full' && j.reason.startsWith('resume') ? 0 : j.mode === 'incremental' ? 1 : 2);
  return jobs.sort((a, b) => rank(a) - rank(b));
}

export interface SourceSync {
  lastRun: { mode: string; at: string; status: string; found: number; added: number; updated: number } | null;
  /** Where the next scan continues; the full-sync checkpoint when one is open. */
  cursor: { position: string | null; since: string | null; fullSync: { pages: number | null; startedAt: string | null } | null } | null;
  /** Rate-limit state as the source last reported it, when it reports one. */
  rate: Record<string, unknown> | null;
  nextDue: { mode: string; due: boolean; at: string | null; reason: string } | null;
  updateRate: { scans: number; withChanges: number; cadence: string };
}

/** The plan §3 sync fields per source (M3.3): last run, cursor, rate, next due and observed update rate. */
export function sourceSyncState(sys: Sys, reg: ConnectorRegistry, now = new Date()): Map<string, SourceSync> {
  const plan = watchPlan(sys, reg, now);
  const fallback = sys.settings().discovery.schedule.incremental;
  const out = new Map<string, SourceSync>();
  for (const r of sys.db.all<{ id: string; cursor: string | null }>('SELECT id, cursor FROM sources')) {
    const last = sys.db.get<any>('SELECT mode, started_at, finished_at, status, found, added, updated FROM scan_runs WHERE source_id = ? ORDER BY id DESC LIMIT 1', r.id);
    let cursor: SourceSync['cursor'] = null;
    if (r.cursor) {
      try {
        const c = JSON.parse(r.cursor);
        const pos = c?.next ?? c?.page ?? c?.cursor ?? null;
        cursor = { position: pos == null ? null : String(pos).slice(0, 80), since: c?.lastIncremental || c?.since || null, fullSync: c?.fullResume ? { pages: c.fullPages ?? null, startedAt: c.fullStartedAt ?? null } : null };
      } catch {
        cursor = { position: r.cursor.slice(0, 80), since: null, fullSync: null };
      }
    }
    let rate: Record<string, unknown> | null = null;
    const rr = sys.db.get<{ rate: string }>("SELECT rate FROM scan_runs WHERE source_id = ? AND rate IS NOT NULL AND rate != 'null' ORDER BY id DESC LIMIT 1", r.id);
    try {
      rate = rr ? JSON.parse(rr.rate) : null;
    } catch {
      rate = null;
    }
    const recent = sys.db.all<{ n: number }>("SELECT added + updated n FROM scan_runs WHERE source_id = ? AND mode = 'incremental' AND status = 'completed' ORDER BY id DESC LIMIT 10", r.id);
    const job = plan.filter((j) => j.sourceId === r.id).sort((a, b) => Number(b.due) - Number(a.due) || String(a.nextDue).localeCompare(String(b.nextDue)))[0];
    out.set(r.id, {
      lastRun: last ? { mode: last.mode, at: last.finished_at ?? last.started_at, status: last.status, found: last.found ?? 0, added: last.added ?? 0, updated: last.updated ?? 0 } : null,
      cursor,
      rate,
      nextDue: job ? { mode: job.mode, due: job.due, at: job.nextDue, reason: job.reason } : null,
      updateRate: { scans: recent.length, withChanges: recent.filter((x) => x.n > 0).length, cadence: sys.settings().discovery.intervals?.[r.id] ?? adaptiveCadence(sys, r.id, fallback).cadence },
    });
  }
  return out;
}

/**
 * Incremental cadence from what a source actually does (plan M8 adaptive schedules): over its last six completed
 * incremental scans, changes in at least five → hourly; none in at least four → weekly; otherwise the default.
 */
export function adaptiveCadence(sys: Sys, sourceId: string, fallback: string): { cadence: string; why: string } {
  const runs = sys.db.all<{ added: number; updated: number }>("SELECT added, updated FROM scan_runs WHERE source_id=? AND mode='incremental' AND status='completed' ORDER BY id DESC LIMIT 6", sourceId);
  const changed = runs.filter((r) => (r.added ?? 0) + (r.updated ?? 0) > 0).length;
  if (runs.length >= 5 && changed >= 5) return { cadence: 'hourly', why: `${changed} of the last ${runs.length} scans found changes` };
  if (runs.length >= 4 && changed === 0) return { cadence: 'weekly', why: `none of the last ${runs.length} scans found changes` };
  return { cadence: fallback, why: `${changed} of the last ${runs.length} scans found changes` };
}

/* ---------- the loop ---------- */

export type WatchEvent =
  | { type: 'started'; owner: string }
  | { type: 'paused'; at: string }
  | { type: 'job'; sourceId: string; mode: string; report: ScanReport }
  | { type: 'pass'; at: string; ran: number; due: number }
  | { type: 'periodic'; id: string; detail: string }
  | { type: 'stopped'; reason: string };

export class WatchBusyError extends Error {}

/** A job the watcher runs at its own cadence (hourly, daily, weekly, off); `run` returns a one-line result. */
export interface PeriodicJob { id: string; cadence: string; run: () => Promise<string> }

export async function runWatch(
  sys: Sys,
  reg: ConnectorRegistry,
  opts: { signal: AbortSignal; tickMs?: number; heartbeatMs?: number; maxJobsPerPass?: number; limit?: number; now?: () => Date; onEvent?: (e: WatchEvent) => void; once?: boolean; periodic?: PeriodicJob[] },
): Promise<void> {
  const clock = opts.now ?? (() => new Date());
  const claim = claimWatch(sys, { now: clock() });
  if (!claim.ok) throw new WatchBusyError(claim.reason);
  const owner = claim.owner;
  // Scans a previous watcher left running died with it (one watcher per home): say so instead of leaving them open.
  const orphaned = sys.db.run("UPDATE scan_runs SET status='failed', finished_at=?, error='interrupted: the watcher process ended during this scan; a full sync resumes from its checkpoint' WHERE status='running' AND origin='watch'", clock().toISOString()).changes;
  emit(sys.db, 'watch.started', ROW, { pid: process.pid, version: PRODUCT.version, orphanedScans: Number(orphaned) }, 'watch');
  opts.onEvent?.({ type: 'started', owner });
  let lost = false;
  const beat = setInterval(() => {
    if (!watchHeartbeat(sys, owner, clock())) lost = true;
  }, opts.heartbeatMs ?? 5_000);
  beat.unref?.();
  let reason = 'stopped by the user';
  try {
    while (!opts.signal.aborted && !lost) {
      const state = sys.db.get<{ paused: number }>('SELECT paused FROM watch_state WHERE id=?', ROW);
      if (state?.paused) {
        opts.onEvent?.({ type: 'paused', at: clock().toISOString() });
      } else {
        const now = clock();
        const due = watchPlan(sys, reg, now).filter((j) => j.due && sourceGate(sys, reg.get(j.sourceId), now).ok);
        let ran = 0;
        for (const job of due.slice(0, opts.maxJobsPerPass ?? 6)) {
          if (opts.signal.aborted || lost) break;
          watchHeartbeat(sys, owner, clock(), `${job.mode} scan of ${job.sourceId}`);
          const report = await scan(sys, reg.get(job.sourceId), { mode: job.mode, limit: opts.limit, origin: 'watch', signal: opts.signal, now: clock() });
          ran++;
          watchHeartbeat(sys, owner, clock(), null);
          opts.onEvent?.({ type: 'job', sourceId: job.sourceId, mode: job.mode, report });
          notifyAbout(sys, job, report, clock());
        }
        // Update checks and recurring-gap searches keep their own cadence (the scheduler's jobs, not its scans).
        if (!opts.signal.aborted && !lost) await runDueJobs(sys, reg, { now: clock(), kinds: ['updates', 'gaps'], limit: opts.limit });
        // Further jobs on their own cadence (e.g. source discovery, Loop B), recorded like the scheduler's jobs.
        for (const job of opts.periodic ?? []) {
          if (opts.signal.aborted || lost) break;
          const every = cadenceMs(job.cadence);
          const last = sys.db.get<{ t: string }>("SELECT MAX(COALESCE(json_extract(payload, '$.at'), ts)) t FROM events WHERE type = 'scheduler.job' AND subject = ?", job.id)?.t;
          if (every == null || (last && Date.parse(last) + every > clock().getTime())) continue;
          watchHeartbeat(sys, owner, clock(), job.id);
          let detail: string;
          try {
            detail = await job.run();
          } catch (e) {
            detail = `failed: ${(e as Error).message}`;
          }
          watchHeartbeat(sys, owner, clock(), null);
          emit(sys.db, 'scheduler.job', job.id, { at: clock().toISOString(), detail }, 'watch');
          opts.onEvent?.({ type: 'periodic', id: job.id, detail });
        }
        sys.db.run('UPDATE watch_state SET last_pass_at=? WHERE id=? AND owner=?', clock().toISOString(), ROW, owner);
        opts.onEvent?.({ type: 'pass', at: clock().toISOString(), ran, due: due.length });
      }
      if (opts.once) break;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, opts.tickMs ?? sys.settings().discovery.watchTickSeconds * 1000);
        opts.signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
      });
    }
    if (lost) reason = 'another watcher took over (this one had stopped beating)';
  } catch (e) {
    reason = `stopped by an error: ${(e as Error).message}`;
    throw e;
  } finally {
    clearInterval(beat);
    releaseWatch(sys, owner, reason, clock());
    emit(sys.db, 'watch.stopped', ROW, { reason }, 'watch');
    opts.onEvent?.({ type: 'stopped', reason });
  }
}

/** One notification per meaningful outcome, deduplicated per source and day; routine passes stay silent. */
function notifyAbout(sys: Sys, job: WatchJob, r: ScanReport, now: Date) {
  const day = now.toISOString().slice(0, 10);
  if (r.queued > 0) notify(sys, { level: 'info', kind: 'discovery', subject: job.sourceId, title: `${r.queued} new candidate(s) to evaluate from ${job.sourceId}`, body: `Found by the ${job.mode} scan. Review them with: synaptome candidates --queue`, dedupeKey: `watch:queued:${job.sourceId}:${day}` });
  if (r.status === 'failed') notify(sys, { level: 'warning', kind: 'discovery', subject: job.sourceId, title: `Discovery from ${job.sourceId} failed`, body: `${r.error ?? 'unknown error'}. The source backs off and is retried later; details: synaptome source show ${job.sourceId}`, dedupeKey: `watch:failed:${job.sourceId}:${day}` });
}

/* ---------- status ---------- */

export interface WatchStatus {
  state: 'running' | 'stopped' | 'never-run' | 'not-responding';
  since: string | null;
  pid: number | null;
  host: string | null;
  heartbeatAgeSeconds: number | null;
  stopReason: string | null;
  paused: boolean;
  pausedSources: string[];
  currentJob: string | null;
  lastPassAt: string | null;
  jobs: WatchJob[];
}

/** What the watcher is doing, or since when it is stopped and why; with every source's next due scans. */
export function watchStatus(sys: Sys, reg: ConnectorRegistry, now = new Date()): WatchStatus {
  const row = sys.db.get<any>('SELECT * FROM watch_state WHERE id=?', ROW);
  const age = row?.heartbeat_at ? Math.round((now.getTime() - Date.parse(row.heartbeat_at)) / 1000) : null;
  // On this machine a watcher whose process is gone is reported at once, not after the heartbeat goes stale.
  const gone = !!row?.owner && row.host === os.hostname() && row.pid && !pidAlive(row.pid);
  const state: WatchStatus['state'] = !row?.started_at ? 'never-run' : row.owner ? (age != null && age * 1000 < WATCH_STALE_MS && !gone ? 'running' : 'not-responding') : 'stopped';
  return {
    state,
    since: state === 'running' ? row.started_at : state === 'not-responding' ? row.heartbeat_at : row?.stopped_at ?? null,
    pid: row?.pid ?? null,
    host: row?.host ?? null,
    heartbeatAgeSeconds: age,
    stopReason: gone ? `process ${row.pid} ended without stopping (killed or crashed)` : row?.stop_reason ?? null,
    paused: !!row?.paused,
    pausedSources: JSON.parse(row?.paused_sources || '[]'),
    currentJob: row?.current_job ?? null,
    lastPassAt: row?.last_pass_at ?? null,
    jobs: watchPlan(sys, reg, now),
  };
}
