import { afterEach, describe, expect, it } from 'vitest';
import { type CandidateDraft, type DiscoveryConnector, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, claimWatch, releaseWatch, runWatch, scan, setWatchPaused, sourceSyncState, syncSources, watchHeartbeat, watchPlan, watchStatus } from '../src/index';

let sys: ReturnType<typeof tempSystem> | undefined;
afterEach(() => {
  sys?.dispose();
  sys = undefined;
});

const draft = (n: number, src = ''): CandidateDraft => ({ externalId: `x${src}${n}`, kind: 'skill', name: `skill-${src}${n}`, description: 'A skill with a description long enough to count', repo: `o/r${src}${n}`, path: '', licenseSpdx: 'MIT', stars: 5000, pushedAt: new Date().toISOString(), publisher: 'anthropics' });
function source(id: string, over: Partial<DiscoveryConnector> = {}): DiscoveryConnector & { calls: string[] } {
  const calls: string[] = [];
  return {
    id, kind: 'registry', title: id, description: 'fixture', official: false, calls,
    health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
    search: async (req) => (calls.push(req.mode), { drafts: [draft(calls.length, id)], cursor: {}, notes: [] }),
    fetchPackage: async () => ({ files: [], skipped: [], provenance: { url: 'x', method: 'fixture', verified: false } }),
    ...over,
  };
}

describe('source sync state, plan §3 fields (M3.3)', () => {
  it('reports the last run, the full-sync checkpoint, the reported rate, the next scan and the observed update rate', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry().register(source('alpha', { supportsFullSync: true })).register(source('beta'));
    syncSources(sys, reg);
    await scan(sys, reg.get('alpha'), { mode: 'incremental' });
    await scan(sys, reg.get('alpha'), { mode: 'incremental' });
    sys.db.run("UPDATE scan_runs SET rate = ? WHERE id = (SELECT MAX(id) FROM scan_runs WHERE source_id = 'alpha')", JSON.stringify({ limit: 30, remaining: 12, resetAt: '2026-11-18T12:00:00Z' }));
    sys.db.run("UPDATE sources SET cursor = ? WHERE id = 'alpha'", JSON.stringify({ next: 'page-7', fullResume: 'tok', fullPages: 7, fullStartedAt: '2026-11-18T09:00:00Z' }));
    const st = sourceSyncState(sys, reg, new Date());
    const a = st.get('alpha')!;
    expect(a.lastRun).toMatchObject({ mode: 'incremental', status: 'completed', found: 1, added: 1 });
    expect(a.cursor).toEqual({ position: 'page-7', since: null, fullSync: { pages: 7, startedAt: '2026-11-18T09:00:00Z' } });
    expect(a.rate).toEqual({ limit: 30, remaining: 12, resetAt: '2026-11-18T12:00:00Z' });
    expect(a.nextDue).toMatchObject({ mode: 'full', due: true, reason: 'resume the interrupted full sync from its checkpoint' });
    expect(a.updateRate).toEqual({ scans: 2, withChanges: 2, cadence: 'daily' });
    expect(st.get('beta')).toMatchObject({ lastRun: null, cursor: null, rate: null, updateRate: { scans: 0, withChanges: 0 } });
  });
});

describe('discover watch: one instance per home (M4.5)', () => {
  it('a second watcher is refused while the first beats; one silent for ten minutes is taken over; a dead process never blocks', () => {
    sys = tempSystem();
    const t0 = new Date('2026-11-17T10:00:00Z');
    const a = claimWatch(sys, { now: t0 });
    expect(a.ok).toBe(true);
    const b = claimWatch(sys, { now: new Date(t0.getTime() + 10_000) });
    expect(b).toMatchObject({ ok: false, reason: expect.stringMatching(/another watcher is running \(process \d+/) });
    const c = claimWatch(sys, { now: new Date(t0.getTime() + 601_000) });
    expect(c.ok).toBe(true);
    expect(watchHeartbeat(sys, (a as any).owner)).toBe(false);
    expect(sys.db.get<any>("SELECT stop_reason FROM watch_state WHERE id='discover'").stop_reason).toMatch(/took over from process/);
    releaseWatch(sys, 'a watcher that slept', 'it stops');
    expect(sys.db.get<any>("SELECT owner FROM watch_state WHERE id='discover'").owner).toBe((c as any).owner);
    releaseWatch(sys, (c as any).owner, 'test');
    expect(claimWatch(sys, { now: t0, pid: 2 ** 22 + 12345 }).ok).toBe(true);
    expect(claimWatch(sys, { now: new Date(t0.getTime() + 1000) }).ok).toBe(true);
  });

  it('status says running, not responding, or stopped since when and why', () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry();
    expect(watchStatus(sys, reg).state).toBe('never-run');
    const t0 = new Date('2026-11-17T10:00:00Z');
    const a = claimWatch(sys, { now: t0 }) as any;
    expect(watchStatus(sys, reg, new Date(t0.getTime() + 5000))).toMatchObject({ state: 'running', since: t0.toISOString(), pid: process.pid });
    expect(watchStatus(sys, reg, new Date(t0.getTime() + 60_000)).state).toBe('not-responding');
    releaseWatch(sys, a.owner, 'stopped by the user', new Date(t0.getTime() + 7000));
    expect(watchStatus(sys, reg)).toMatchObject({ state: 'stopped', since: '2026-11-17T10:00:07.000Z', stopReason: 'stopped by the user' });
  });
});

describe('discover watch: what is due (M4.5)', () => {
  it('per-source cadence, first and reconciling full syncs, interrupted full syncs first, paused and blocked sources skipped', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry()
      .register(source('reg', { supportsFullSync: true }))
      .register(source('hourly'))
      .register(source('blocked', { terms: { allowed: false, basis: 'robots.txt disallows' } }))
      .register(source('local', { kind: 'host-inventory' }));
    syncSources(sys, reg);
    setSetting(sys.db, 'discovery.intervals', { hourly: 'hourly' });
    const now = new Date('2026-11-17T10:00:00Z');
    const plan = (t = now) => watchPlan(sys!, reg, t).map((j) => `${j.sourceId}:${j.mode}:${j.due ? 'due' : 'later'}:${j.reason}`);
    expect(plan()).toEqual(['reg:incremental:due:incremental scan (daily)', 'hourly:incremental:due:incremental scan (hourly)', 'reg:full:due:first full sync']);
    await scan(sys, reg.get('reg'), { mode: 'full', now });
    await scan(sys, reg.get('reg'), { mode: 'incremental', now });
    await scan(sys, reg.get('hourly'), { mode: 'incremental', now });
    const later = new Date(now.getTime() + 2 * 3600_000);
    expect(plan(later)).toEqual(['reg:incremental:later:incremental scan (daily)', 'hourly:incremental:due:incremental scan (hourly)', 'reg:full:later:reconciling full sync']);
    sys.db.run("INSERT INTO scan_runs (source_id, mode, origin, started_at, status) VALUES ('reg', 'full', 'watch', ?, 'partial')", new Date(now.getTime() + 60_000).toISOString());
    expect(plan(later)[0]).toBe('reg:full:due:resume the interrupted full sync from its checkpoint');
    setWatchPaused(sys, true, 'hourly');
    expect(plan(later).some((l) => l.startsWith('hourly'))).toBe(false);
    setWatchPaused(sys, false, 'hourly');
    expect(plan(later).some((l) => l.startsWith('hourly'))).toBe(true);
  });
});

describe('discover watch: the loop (M4.5)', () => {
  it('a pass runs what is due through scan(), records the pass, notifies about new work once a day, and releases on stop', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry().register(source('a')).register(source('b'));
    syncSources(sys, reg);
    const events: string[] = [];
    await runWatch(sys, reg, { signal: new AbortController().signal, once: true, onEvent: (e) => events.push(e.type === 'job' ? `job:${e.sourceId}:${e.mode}:${e.report.status}` : e.type) });
    expect(events).toEqual(['started', 'job:a:incremental:completed', 'job:b:incremental:completed', 'pass', 'stopped']);
    expect(sys.db.get<any>("SELECT COUNT(*) n FROM scan_runs WHERE origin='watch'").n).toBe(2);
    expect(sys.db.all<any>("SELECT title FROM notifications WHERE kind='discovery'").map((r) => r.title)).toEqual(['1 new candidate(s) to evaluate from a', '1 new candidate(s) to evaluate from b']);
    const st = watchStatus(sys, reg);
    expect(st).toMatchObject({ state: 'stopped', stopReason: 'stopped by the user' });
    expect(st.lastPassAt).toBeTruthy();
    await runWatch(sys, reg, { signal: new AbortController().signal, once: true });
    expect(sys.db.get<any>("SELECT COUNT(*) n FROM scan_runs WHERE origin='watch'").n).toBe(2);
  });

  it('periodic jobs (source discovery) run at their own cadence and are recorded', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry();
    let runs = 0;
    const periodic = [{ id: 'loop-b', cadence: 'daily', run: async () => `run ${++runs}` }];
    const failing: unknown[] = [];
    const broken = { id: 'broken', cadence: 'daily', run: async () => Promise.reject(new Error('no answer')) };
    await runWatch(sys, reg, { signal: new AbortController().signal, once: true, periodic: [broken], onEvent: (e) => e.type === 'periodic' && failing.push(e) });
    expect(failing).toEqual([{ type: 'periodic', id: 'broken', ok: false, detail: 'failed: no answer' }]);
    const seen: string[] = [];
    await runWatch(sys, reg, { signal: new AbortController().signal, once: true, periodic, onEvent: (e) => e.type === 'periodic' && seen.push(`${e.id}:${e.detail}`) });
    await runWatch(sys, reg, { signal: new AbortController().signal, once: true, periodic, onEvent: (e) => e.type === 'periodic' && seen.push(`${e.id}:${e.detail}`) });
    expect(seen).toEqual(['loop-b:run 1']);
    expect(sys.db.get<any>("SELECT COUNT(*) n FROM events WHERE type='scheduler.job' AND subject='loop-b'").n).toBe(1);
  });

  it('paused: no scans; a running watcher refuses a second one; stop interrupts the wait between passes', async () => {
    sys = tempSystem();
    const a = source('a');
    const reg = new ConnectorRegistry().register(a);
    syncSources(sys, reg);
    setWatchPaused(sys, true);
    const events: string[] = [];
    await runWatch(sys, reg, { signal: new AbortController().signal, once: true, onEvent: (e) => events.push(e.type) });
    expect(events).toEqual(['started', 'paused', 'stopped']);
    expect(a.calls).toEqual([]);
    setWatchPaused(sys, false);
    const stop = new AbortController();
    const running = runWatch(sys, reg, { signal: stop.signal, tickMs: 60_000 });
    await new Promise((r) => setTimeout(r, 50));
    await expect(runWatch(sys, reg, { signal: new AbortController().signal, once: true })).rejects.toThrow(/another watcher is running/);
    const t = Date.now();
    stop.abort();
    await running;
    expect(Date.now() - t).toBeLessThan(2000);
    expect(watchStatus(sys, reg).state).toBe('stopped');
  });
});
