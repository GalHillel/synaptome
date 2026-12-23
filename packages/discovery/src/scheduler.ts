import { type Sys, emit, notify } from '@synaptome/core';
import { type ConnectorRegistry, type ScanReport, checkUpdates, scan, sourceGate, syncSources } from './index';
import { pause } from './requests';

export type Cadence = 'hourly' | 'daily' | 'weekly' | 'off';
const CADENCE_MS: Record<Cadence, number | null> = { hourly: 3_600_000, daily: 86_400_000, weekly: 7 * 86_400_000, off: null };
export const cadenceMs = (c: string) => CADENCE_MS[(c as Cadence) in CADENCE_MS ? (c as Cadence) : 'weekly'];

export interface ScheduledJob {
  id: string;
  kind: 'scan' | 'updates' | 'gaps';
  sourceId?: string;
  mode?: 'incremental' | 'broad';
  cadence: string;
  lastRun: string | null;
  nextDue: string | null;
  due: boolean;
  waiting?: string;
}

export function scanDue(sys: Sys, sourceId: string, mode: string, cadence: string, now: Date): { lastRun: string | null; nextDue: string | null; due: boolean } {
  const last = sys.db.get<{ started_at: string; status: string }>("SELECT started_at, status FROM scan_runs WHERE source_id = ? AND mode = ? AND status IN ('completed', 'partial', 'failed') ORDER BY started_at DESC, id DESC LIMIT 1", sourceId, mode);
  const lastRun = last?.started_at ?? null;
  const every = cadenceMs(cadence);
  if (every == null) return { lastRun, nextDue: null, due: false };
  let next = last ? Date.parse(last.started_at) + every : now.getTime();
  if (last?.status === 'failed') {
    const until = sys.db.get<{ backoff_until: string | null }>('SELECT backoff_until FROM sources WHERE id = ?', sourceId)?.backoff_until;
    next = Math.min(next, Date.parse(until ?? last.started_at));
  }
  return { lastRun, nextDue: new Date(next).toISOString(), due: next <= now.getTime() };
}
function lastJob(sys: Sys, jobId: string): string | null {
  return sys.db.get<{ t: string }>("SELECT MAX(COALESCE(json_extract(payload, '$.at'), ts)) t FROM events WHERE type = 'scheduler.job' AND subject = ?", jobId)?.t ?? null;
}

export function scheduleStatus(sys: Sys, reg: ConnectorRegistry, now = new Date()): ScheduledJob[] {
  syncSources(sys, reg);
  const s = sys.settings().discovery.schedule as Record<string, string>;
  const jobs: ScheduledJob[] = [];
  const add = (id: 'updates' | 'gaps', cadence: string) => {
    const every = cadenceMs(cadence);
    const lastRun = lastJob(sys, id);
    const nextDue = every == null ? null : lastRun ? new Date(Date.parse(lastRun) + every).toISOString() : now.toISOString();
    jobs.push({ id, kind: id, cadence, lastRun, nextDue, due: nextDue != null && Date.parse(nextDue) <= now.getTime() });
  };
  for (const c of reg.list()) {
    const row = sys.db.get<{ enabled: number }>('SELECT enabled FROM sources WHERE id = ?', c.id);
    if (!row?.enabled || c.kind === 'host-inventory' || (c.terms && !c.terms.allowed)) continue;
    const gate = sourceGate(sys, c, now);
    for (const mode of ['incremental', 'broad'] as const) {
      const cadence = s[mode] ?? 'weekly';
      jobs.push({ id: `scan:${c.id}:${mode}`, kind: 'scan', sourceId: c.id, mode, cadence, ...scanDue(sys, c.id, mode, cadence, now), waiting: gate.ok ? undefined : gate.reason });
    }
  }
  add('updates', s.updates ?? 'daily');
  add('gaps', s.gaps ?? 'daily');
  return jobs;
}

export function gapsToSearch(sys: Sys, now: Date, o: { minHits?: number; quietDays?: number; max?: number } = {}) {
  const since = new Date(now.getTime() - (o.quietDays ?? 7) * 86_400_000).toISOString();
  return sys.db.all<{ term: string; hits: number }>(
    `SELECT g.term, g.hits FROM gaps g WHERE g.status = 'open' AND g.domain <> 'unclassified' AND g.hits >= ?
       AND NOT EXISTS (SELECT 1 FROM scan_runs r WHERE r.mode = 'need' AND r.query = g.term AND r.started_at >= ? AND r.status IN ('completed', 'partial'))
     ORDER BY g.hits DESC, g.last_seen_at DESC LIMIT ?`,
    o.minHits ?? 2,
    since,
    o.max ?? 3,
  );
}

const GAP_SOURCES = ['github', 'npm'];

async function searchGaps(sys: Sys, reg: ConnectorRegistry, o: { now: Date; limit?: number; signal?: AbortSignal }) {
  const gaps = gapsToSearch(sys, o.now).map((g) => g.term);
  const names = gaps.map((g) => `"${g}"`).join(', ');
  const reports: ScanReport[] = [];
  for (const query of gaps) {
    for (const c of reg.list().filter((x) => GAP_SOURCES.includes(x.id))) reports.push(await scan(sys, c, { mode: 'need', query, limit: o.limit ?? 5, origin: 'scheduler', now: o.now, signal: o.signal }));
  }
  const added = reports.reduce((n, r) => n + r.added, 0);
  if (!gaps.length) return { gaps, added, status: 'completed', detail: 'no recurring gaps to search' };
  if (reports.some((r) => r.status === 'completed' || r.status === 'partial')) return { gaps, added, status: 'completed', detail: `searched ${names}: ${added} new candidate(s)` };
  const why = [...new Set(reports.map((r) => r.error ?? r.notes[0]))].join('; ') || 'none is registered';
  return { gaps, added, status: reports.some((r) => r.status === 'failed') ? 'failed' : 'skipped', detail: `no source could be searched for ${names}: ${why}` };
}

export interface SchedulerRun {
  at: string;
  ran: { job: string; status: string; detail: string }[];
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
export async function runDueJobs(sys: Sys, reg: ConnectorRegistry, opts: { now?: Date; limit?: number; kinds?: ScheduledJob['kind'][]; signal?: AbortSignal } = {}): Promise<SchedulerRun> {
  const now = opts.now ?? new Date();
  const ran: SchedulerRun['ran'] = [];
  for (const job of scheduleStatus(sys, reg, now).filter((j) => j.due && (!opts.kinds || opts.kinds.includes(j.kind)))) {
    if (opts.signal?.aborted) break;
    try {
      if (job.kind === 'gaps') {
        const { gaps, ...result } = await searchGaps(sys, reg, { ...opts, now });
        emit(sys.db, 'scheduler.job', 'gaps', { at: now.toISOString(), gaps, ...result }, 'scheduler');
        ran.push({ job: job.id, status: result.status, detail: result.detail });
      } else if (job.kind === 'scan') {
        const r: ScanReport = await scan(sys, reg.get(job.sourceId!), { mode: job.mode!, limit: opts.limit, origin: 'scheduler', now, signal: opts.signal });
        ran.push({ job: job.id, status: r.status, detail: r.status === 'completed' ? `${r.added} new, ${r.updated} updated` : r.error ?? r.notes[0] ?? '' });
      } else {
        const results = await checkUpdates(sys, reg, opts.limit ?? 25, { signal: opts.signal });
        const changed = results.filter((r) => r.changed);
        const failed = results.filter((r) => !r.ok);
        const checked = results.length - failed.length;
        for (const u of changed) {
          const cap = sys.db.get<{ id: string; status: string; installed: number }>(
            "SELECT c.id, c.status, EXISTS (SELECT 1 FROM installations i WHERE i.capability_id = c.id AND i.status = 'installed') installed FROM capabilities c WHERE c.candidate_id = ?",
            u.id,
          );
          if (cap && (cap.status === 'approved' || cap.installed)) {
            notify(sys, { level: 'action', kind: 'capability.update', subject: cap.id, title: `Update available for ${u.name}`, body: `${u.detail}. Nothing is applied automatically; review it with: synaptome update inspect ${u.id}`, dedupeKey: `update:${u.id}` });
          }
        }
        const detail = `${checked} checked, ${changed.length} changed${failed.length ? `, ${failed.length} could not be checked: ${failed[0]!.detail}` : ''}`;
        emit(sys.db, 'scheduler.job', 'updates', { at: now.toISOString(), checked, changed: changed.length, failed: failed.length, detail }, 'scheduler');
        ran.push({ job: job.id, status: !failed.length ? 'completed' : checked ? 'partial' : 'failed', detail });
      }
    } catch (e) {
      ran.push({ job: job.id, status: 'failed', detail: said(e) });
    }
  }
  return { at: now.toISOString(), ran };
}

export async function runScheduler(sys: Sys, reg: ConnectorRegistry, opts: { intervalMs: number; signal: AbortSignal; onRun?: (r: SchedulerRun) => void; limit?: number }) {
  while (!opts.signal.aborted) {
    const run = await runDueJobs(sys, reg, { limit: opts.limit, signal: opts.signal }).catch((e): SchedulerRun => ({ at: new Date().toISOString(), ran: [{ job: 'schedule', status: 'failed', detail: said(e) }] }));
    opts.onRun?.(run);
    await pause(opts.intervalMs, opts.signal);
  }
}
