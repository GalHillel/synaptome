import crypto from 'node:crypto';
import os from 'node:os';
import { PRODUCT, type Sys, emit, notify, processAlive } from '@synaptome/core';
import { type ConnectorRegistry, type ScanReport, closeInterruptedScans, scan, sourceGate, syncSources } from './index';
import { pause, whileAnswering } from './requests';
import { cadenceMs, runDueJobs, scanDue } from './scheduler';

const ROW = 'discover';
export const WATCH_STALE_MS = 30_000;
const SILENT_PROCESS_MS = 10 * 60_000;
const PERIODIC_LIMIT_MS = 60 * 60_000;
const MISSED_BEATS = 12;
const FAILED_PASSES = 3;

export interface WatchClaim { ok: true; owner: string }
export interface WatchBusy { ok: false; reason: string; pid: number | null; host: string | null; heartbeatAt: string | null }

export function claimWatch(sys: Sys, o: { now?: Date; pid?: number; host?: string } = {}): WatchClaim | WatchBusy {
  const now = o.now ?? new Date();
  const pid = o.pid ?? process.pid;
  const host = o.host ?? os.hostname();
  const owner = crypto.randomUUID();
  return sys.db.tx(() => {
    const row = sys.db.get<any>('SELECT * FROM watch_state WHERE id=?', ROW);
    if (row?.owner) {
      const age = row.heartbeat_at ? now.getTime() - Date.parse(row.heartbeat_at) : Infinity;
      const alive = row.host === host ? age < SILENT_PROCESS_MS && processAlive(row.pid) : age < WATCH_STALE_MS;
      if (alive) return { ok: false as const, reason: `another watcher is running (process ${row.pid} on ${row.host}, heartbeat ${Math.round(age / 1000)} s ago)`, pid: row.pid, host: row.host, heartbeatAt: row.heartbeat_at };
    }
    const at = now.toISOString();
    if (row) sys.db.run('UPDATE watch_state SET owner=?, pid=?, host=?, started_at=?, heartbeat_at=?, stopped_at=NULL, stop_reason=?, current_job=NULL WHERE id=?', owner, pid, host, at, at, row.owner ? `took over from process ${row.pid}, which stopped beating` : null, ROW);
    else sys.db.run('INSERT INTO watch_state (id, owner, pid, host, started_at, heartbeat_at) VALUES (?,?,?,?,?,?)', ROW, owner, pid, host, at, at);
    return { ok: true as const, owner };
  });
}

export function watchHeartbeat(sys: Sys, owner: string, now = new Date(), currentJob?: string | null): boolean {
  const r = currentJob === undefined
    ? sys.db.run('UPDATE watch_state SET heartbeat_at=? WHERE id=? AND owner=?', now.toISOString(), ROW, owner)
    : sys.db.run('UPDATE watch_state SET heartbeat_at=?, current_job=? WHERE id=? AND owner=?', now.toISOString(), currentJob, ROW, owner);
  return Number(r.changes) > 0;
}

export function releaseWatch(sys: Sys, owner: string, reason: string, now = new Date()) {
  sys.db.run('UPDATE watch_state SET owner=NULL, stopped_at=?, stop_reason=?, current_job=NULL WHERE id=? AND owner=?', now.toISOString(), reason, ROW, owner);
}

export function setWatchPaused(sys: Sys, paused: boolean, sourceId?: string) {
  if (sourceId && !sys.db.get('SELECT 1 FROM sources WHERE id=?', sourceId)) throw new Error(`Unknown source "${sourceId}"`);
  if (!sys.db.get('SELECT 1 FROM watch_state WHERE id=?', ROW)) sys.db.run('INSERT INTO watch_state (id) VALUES (?)', ROW);
  if (!sourceId) {
    sys.db.run('UPDATE watch_state SET paused=? WHERE id=?', paused ? 1 : 0, ROW);
    return;
  }
  sys.db.tx(() => {
    const row = sys.db.get<{ paused_sources: string }>('SELECT paused_sources FROM watch_state WHERE id=?', ROW)!;
    const set = new Set<string>(JSON.parse(row.paused_sources || '[]'));
    if (paused) set.add(sourceId);
    else set.delete(sourceId);
    sys.db.run('UPDATE watch_state SET paused_sources=? WHERE id=?', JSON.stringify([...set].sort()), ROW);
  });
}

export interface WatchJob { sourceId: string; mode: 'incremental' | 'full'; reason: string; due: boolean; nextDue: string | null }

const lastRun = (sys: Sys, sourceId: string, mode: string, statuses: string[]) =>
  sys.db.get<{ t: string }>(`SELECT MAX(started_at) t FROM scan_runs WHERE source_id=? AND mode=? AND status IN (${statuses.map(() => '?').join(',')})`, sourceId, mode, ...statuses)?.t ?? null;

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
      }
      if (checkpoint || (lastAttempt && lastAttempt !== lastComplete)) jobs.push({ sourceId: c.id, mode: 'full', reason: 'resume the interrupted full sync from its checkpoint', due: true, nextDue: now.toISOString() });
      else {
        const nextDue = at(lastComplete, cadenceMs(settings.schedule.full ?? 'weekly'));
        jobs.push({ sourceId: c.id, mode: 'full', reason: lastComplete ? 'reconciling full sync' : 'first full sync', due: nextDue != null && Date.parse(nextDue) <= now.getTime(), nextDue });
      }
    }
    const adaptive = !settings.intervals?.[c.id] && (sys.settings() as any).service?.adaptiveCadence !== false ? adaptiveCadence(sys, c.id, settings.schedule.incremental) : null;
    const cadence = settings.intervals?.[c.id] ?? adaptive?.cadence ?? settings.schedule.incremental;
    const next = scanDue(sys, c.id, 'incremental', cadence, now);
    jobs.push({ sourceId: c.id, mode: 'incremental', reason: `incremental scan (${cadence}${adaptive && adaptive.cadence !== settings.schedule.incremental ? `, adaptive: ${adaptive.why}` : ''})`, due: next.due, nextDue: next.nextDue });
  }
  const rank = (j: WatchJob) => (j.mode === 'full' && j.reason.startsWith('resume') ? 0 : j.mode === 'incremental' ? 1 : 2);
  return jobs.sort((a, b) => rank(a) - rank(b));
}

export interface SourceSync {
  lastRun: { mode: string; at: string; status: string; found: number; added: number; updated: number } | null;
  cursor: { position: string | null; since: string | null; fullSync: { pages: number | null; startedAt: string | null } | null } | null;
  rate: Record<string, unknown> | null;
  nextDue: { mode: string; due: boolean; at: string | null; reason: string } | null;
  updateRate: { scans: number; withChanges: number; cadence: string };
}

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

export function adaptiveCadence(sys: Sys, sourceId: string, fallback: string): { cadence: string; why: string } {
  if (fallback === 'off') return { cadence: 'off', why: 'scans are switched off' };
  const runs = sys.db.all<{ added: number; updated: number }>("SELECT added, updated FROM scan_runs WHERE source_id=? AND mode='incremental' AND status='completed' ORDER BY id DESC LIMIT 6", sourceId);
  const changed = runs.filter((r) => (r.added ?? 0) + (r.updated ?? 0) > 0).length;
  if (runs.length >= 5 && changed >= 5) return { cadence: 'hourly', why: `${changed} of the last ${runs.length} scans found changes` };
  if (runs.length >= 4 && changed === 0) return { cadence: 'weekly', why: `none of the last ${runs.length} scans found changes` };
  return { cadence: fallback, why: `${changed} of the last ${runs.length} scans found changes` };
}

export type WatchEvent =
  | { type: 'started'; owner: string }
  | { type: 'paused'; at: string }
  | { type: 'job'; sourceId: string; mode: string; report: ScanReport }
  | { type: 'pass'; at: string; ran: number; due: number }
  | { type: 'periodic'; id: string; ok: boolean; detail: string }
  | { type: 'problem'; what: string; detail: string }
  | { type: 'stopped'; reason: string };

export class WatchBusyError extends Error {}

export interface PeriodicJob { id: string; cadence: string; run: (signal?: AbortSignal) => Promise<string> }

export async function runWatch(
  sys: Sys,
  reg: ConnectorRegistry,
  opts: { signal: AbortSignal; tickMs?: number; heartbeatMs?: number; maxJobsPerPass?: number; limit?: number; now?: () => Date; onEvent?: (e: WatchEvent) => void; once?: boolean; periodic?: PeriodicJob[]; claim?: WatchClaim },
): Promise<void> {
  const clock = opts.now ?? (() => new Date());
  const claim = opts.claim ?? claimWatch(sys, { now: clock() });
  if (!claim.ok) throw new WatchBusyError(claim.reason);
  const owner = claim.owner;
  emit(sys.db, 'watch.started', ROW, { pid: process.pid, version: PRODUCT.version, orphanedScans: closeInterruptedScans(sys, clock()) }, 'watch');
  opts.onEvent?.({ type: 'started', owner });
  let lost = false;
  let missed = 0;
  const beat = setInterval(() => {
    try {
      if (!watchHeartbeat(sys, owner, clock())) lost = true;
      missed = 0;
    } catch {
      missed++;
    }
  }, opts.heartbeatMs ?? 5_000);
  beat.unref?.();
  let reason = 'stopped by the user';
  let failedPasses = 0;
  const going = () => !opts.signal.aborted && !lost && missed < MISSED_BEATS;
  const problem = (what: string, e: unknown) => opts.onEvent?.({ type: 'problem', what, detail: e instanceof Error ? e.message : String(e) });
  const doing = (job: string | null) => {
    try {
      watchHeartbeat(sys, owner, clock(), job);
    } catch {
      missed++;
    }
  };
  const attempt = async (what: string, work: () => Promise<void>) => {
    doing(what);
    try {
      await work();
    } catch (e) {
      problem(what, e);
    }
    doing(null);
  };
  const pass = async () => {
    if (sys.db.get<{ paused: number }>('SELECT paused FROM watch_state WHERE id=?', ROW)?.paused) {
      opts.onEvent?.({ type: 'paused', at: clock().toISOString() });
      return;
    }
    const now = clock();
    const due = watchPlan(sys, reg, now).filter((j) => j.due && sourceGate(sys, reg.get(j.sourceId), now).ok);
    let ran = 0;
    for (const job of due.slice(0, opts.maxJobsPerPass ?? 6)) {
      if (!going()) break;
      await attempt(`${job.mode} scan of ${job.sourceId}`, async () => {
        const report = await scan(sys, reg.get(job.sourceId), { mode: job.mode, limit: opts.limit, origin: 'watch', signal: opts.signal, now: clock() });
        ran++;
        opts.onEvent?.({ type: 'job', sourceId: job.sourceId, mode: job.mode, report });
        notifyAbout(sys, job, report, clock());
      });
    }
    if (going()) {
      await attempt('update checks and searches for gaps', async () => {
        const { ran } = await runDueJobs(sys, reg, { now: clock(), kinds: ['updates', 'gaps'], limit: opts.limit, signal: opts.signal });
        for (const r of ran) if (r.status === 'failed') problem(r.job, r.detail);
      });
    }
    for (const job of opts.periodic ?? []) {
      if (!going()) break;
      const every = cadenceMs(job.cadence);
      const last = sys.db.get<{ t: string }>("SELECT MAX(COALESCE(json_extract(payload, '$.at'), ts)) t FROM events WHERE type = 'scheduler.job' AND subject = ?", job.id)?.t;
      if (every == null || (last && Date.parse(last) + every > clock().getTime())) continue;
      await attempt(job.id, async () => {
        let ok = true;
        const detail = await whileAnswering(job.id, ({ signal }) => job.run(signal), { stallMs: PERIODIC_LIMIT_MS, stop: opts.signal }).catch((e) => ((ok = false), `failed: ${(e as Error).message}`));
        emit(sys.db, 'scheduler.job', job.id, { at: clock().toISOString(), detail }, 'watch');
        opts.onEvent?.({ type: 'periodic', id: job.id, ok, detail });
      });
    }
    sys.db.run('UPDATE watch_state SET last_pass_at=? WHERE id=? AND owner=?', clock().toISOString(), ROW, owner);
    opts.onEvent?.({ type: 'pass', at: clock().toISOString(), ran, due: due.length });
  };
  try {
    while (going()) {
      try {
        await pass();
        failedPasses = 0;
      } catch (e) {
        if (++failedPasses >= FAILED_PASSES || opts.once) throw e;
        problem('a pass', e);
      }
      if (opts.once || !going()) break;
      await pause(opts.tickMs ?? sys.settings().discovery.watchTickSeconds * 1000, opts.signal);
    }
    if (lost) reason = 'another watcher took over (this one had stopped beating)';
    else if (missed >= MISSED_BEATS) reason = 'its heartbeat could not be written';
  } catch (e) {
    reason = `stopped by an error: ${(e as Error).message}`;
    throw e;
  } finally {
    clearInterval(beat);
    try {
      releaseWatch(sys, owner, reason, clock());
      emit(sys.db, 'watch.stopped', ROW, { reason }, 'watch');
    } catch (e) {
      problem('recording the stop', e);
    }
    opts.onEvent?.({ type: 'stopped', reason });
  }
}

function notifyAbout(sys: Sys, job: WatchJob, r: ScanReport, now: Date) {
  const day = now.toISOString().slice(0, 10);
  if (r.queued > 0) notify(sys, { level: 'info', kind: 'discovery', subject: job.sourceId, title: `${r.queued} new candidate(s) to evaluate from ${job.sourceId}`, body: `Found by the ${job.mode} scan. Review them with: synaptome candidates --queue`, dedupeKey: `watch:queued:${job.sourceId}:${day}` });
  if (r.status === 'failed') notify(sys, { level: 'warning', kind: 'discovery', subject: job.sourceId, title: `Discovery from ${job.sourceId} failed`, body: `${r.error ?? 'unknown error'}. The source backs off and is retried later; details: synaptome source show ${job.sourceId}`, dedupeKey: `watch:failed:${job.sourceId}:${day}` });
}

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

export function serviceState(row: any, now = new Date()) {
  const age = row?.heartbeat_at ? Math.round((now.getTime() - Date.parse(row.heartbeat_at)) / 1000) : null;
  const gone = !!row?.owner && row.host === os.hostname() && row.pid && !processAlive(row.pid);
  const state: WatchStatus['state'] = !row?.started_at ? 'never-run' : row.owner ? (age != null && age * 1000 < WATCH_STALE_MS && !gone ? 'running' : 'not-responding') : 'stopped';
  const since: string | null = state === 'running' ? row.started_at : state === 'not-responding' ? row.heartbeat_at : row?.stopped_at ?? null;
  return { state, since, age, gone };
}

export function watchStatus(sys: Sys, reg: ConnectorRegistry, now = new Date()): WatchStatus {
  const row = sys.db.get<any>('SELECT * FROM watch_state WHERE id=?', ROW);
  const { state, since, age, gone } = serviceState(row, now);
  return {
    state,
    since,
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
