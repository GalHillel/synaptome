import { spawn } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CandidateDraft, type DiscoveryConnector, getCandidate, listNotifications, recentEvents, setSetting, tempSystem } from '@synaptome/core';
import * as api from '../src/index';

const { ConnectorRegistry, checkUpdates, claimWatch, runDueJobs, runWatch, scan, scheduleStatus, setWatchPaused, sourceChecks, sourceGate, syncSources, watchPlan } = api;

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => {
  vi.unstubAllEnvs();
  sys.dispose();
});

const at = (iso: string) => new Date(iso);
const T = '2026-12-01T08:00:00.000Z';
const later = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000);
const draft = (over: Partial<CandidateDraft> = {}): CandidateDraft => ({ externalId: 'x1', kind: 'skill', name: 'weekly-report', description: 'Writes the weekly report from the merged changes', upstreamVersion: '1.0.0', licenseSpdx: 'MIT', ...over });
function source(id: string, over: Partial<DiscoveryConnector> = {}): DiscoveryConnector {
  return {
    id, kind: 'fixture', title: id, description: 'fixture', official: false,
    health: async () => ({ ok: true, authenticated: true, detail: 'up' }),
    search: async () => ({ drafts: [], requests: 1 }),
    fetchPackage: async () => {
      throw new Error('unused');
    },
    ...over,
  };
}
function registry(...sources: DiscoveryConnector[]) {
  const reg = new ConnectorRegistry();
  for (const s of sources) reg.register(s);
  syncSources(sys, reg);
  return reg;
}
const once = (reg: InstanceType<typeof ConnectorRegistry>, over: Record<string, unknown> = {}) => runWatch(sys, reg, { signal: new AbortController().signal, once: true, now: () => at(T), ...over } as any);
const never = () => new Promise<never>(() => undefined);

describe('update checks', () => {
  it('reach every candidate whose source can be checked, also behind many that cannot', async () => {
    const asked: string[] = [];
    const drafts = (id: string, n: number) => Array.from({ length: n }, (_, i) => draft({ externalId: `${id}-${i}`, name: `${id}-${i}` }));
    const reg = registry(
      source('plain', { search: async () => ({ drafts: drafts('plain', 30) }) }),
      source('checked', { search: async () => ({ drafts: drafts('checked', 40) }), checkUpdate: async (c) => (asked.push(c.externalId), c.externalId === 'checked-0' ? Promise.reject(new Error('HTTP 500')) : { changed: false }) }),
    );
    await scan(sys, reg.get('plain'), { mode: 'broad' });
    await scan(sys, reg.get('checked'), { mode: 'broad' });
    sys.db.run("UPDATE candidates SET state='registered'");
    await checkUpdates(sys, reg, 25);
    await checkUpdates(sys, reg, 25);
    expect(new Set(asked).size).toBe(40);
  });

  it('leave a source alone that is switched off, backing off or out of its budget', async () => {
    const asked: string[] = [];
    const mk = (id: string) => source(id, { search: async () => ({ drafts: Array.from({ length: 3 }, (_, i) => draft({ externalId: `${id}-${i}`, name: `${id}-${i}` })), requests: 1 }), health: async () => (asked.push(`health:${id}`), { ok: true, authenticated: true, detail: 'up' }), checkUpdate: async () => (asked.push(id), { changed: false }) });
    const reg = registry(mk('off'), mk('failing'), mk('spent'), mk('open'));
    for (const c of reg.list()) await scan(sys, c, { mode: 'broad' });
    sys.db.run("UPDATE candidates SET state='registered'");
    api.setSourceEnabled(sys, 'off', false);
    sys.db.run("UPDATE sources SET failures=2, backoff_until=? WHERE id='failing'", new Date(Date.now() + 3_600_000).toISOString());
    api.setSourceBudget(sys, 'spent', { requestsPerDay: 1 });
    asked.length = 0;
    await checkUpdates(sys, reg, 25);
    expect(new Set(asked)).toEqual(new Set(['open']));
    asked.length = 0;
    await (api as any).checkAllSources(sys, reg);
    expect(asked).toEqual(['health:open']);
  });

  it('that failed are counted as failed and not as checked', async () => {
    const reg = registry(source('s', { search: async () => ({ drafts: [draft({ externalId: 'a', name: 'a' }), draft({ externalId: 'b', name: 'b' })] }), checkUpdate: async (c) => (c.externalId === 'a' ? Promise.reject(new Error('HTTP 500')) : { changed: false }) }));
    await scan(sys, reg.get('s'), { mode: 'broad' });
    sys.db.run("UPDATE candidates SET state='registered'");
    expect((await checkUpdates(sys, reg)).map((r) => [r.name, r.ok]).sort()).toEqual([['a', false], ['b', true]]);
    const run = async (days: number) => (await runDueJobs(sys, reg, { kinds: ['updates'], now: later(days * 1440) })).ran[0];
    expect(await run(0)).toMatchObject({ status: 'partial', detail: '1 checked, 0 changed, 1 could not be checked: check failed: HTTP 500' });
    sys.db.run("UPDATE candidates SET state='rejected' WHERE name='b'");
    expect(await run(2)).toMatchObject({ status: 'failed' });
    expect(JSON.parse(sys.db.get<{ payload: string }>("SELECT payload FROM events WHERE type='scheduler.job' ORDER BY id DESC LIMIT 1")!.payload)).toMatchObject({ checked: 0, failed: 1, detail: expect.stringMatching(/HTTP 500/) });
    const events: any[] = [];
    await once(reg, { now: () => later(4 * 1440), onEvent: (e: unknown) => events.push(e) });
    expect(events.filter((e) => e.type === 'problem')).toEqual([expect.objectContaining({ what: 'updates', detail: expect.stringMatching(/HTTP 500/) })]);
  });

  it('announce a pending update once', async () => {
    const reg = registry(source('s', { search: async () => ({ drafts: [draft()] }), checkUpdate: async () => ({ changed: true, version: '2.0.0' }) }));
    const { candidateIds } = await scan(sys, reg.get('s'), { mode: 'broad' });
    sys.db.run("UPDATE candidates SET state='registered'");
    for (let i = 0; i < 3; i++) expect((await checkUpdates(sys, reg))[0].changed).toBe(true);
    expect(recentEvents(sys.db, 50, 'candidate.update-detected')).toHaveLength(1);
    expect(getCandidate(sys, candidateIds[0])!.updateAvailable).toBe(true);
  });
});

describe('a source that keeps failing', () => {
  it('backs off longer each time although its health check passes, and is reported', async () => {
    const c = source('half', { search: async () => { throw new Error('HTTP 500'); } });
    registry(c);
    const waits: number[] = [];
    let now = at(T);
    for (let i = 0; i < 3; i++) {
      expect((await scan(sys, c, { mode: 'broad', now })).status).toBe('failed');
      const until = at(sourceGate(sys, c, now).backoffUntil!);
      waits.push((until.getTime() - now.getTime()) / 60_000);
      now = until;
    }
    expect(waits).toEqual([5, 10, 20]);
    expect(listNotifications(sys, { unreadOnly: true }).map((n) => n.kind)).toEqual(['source.failing']);
  });

  it('is tried again when its backoff ends, by the scheduler and by the watcher', async () => {
    let up = false;
    const reg = registry(source('s', { health: async () => (up ? { ok: true, authenticated: true, detail: 'up' } : { ok: false, authenticated: false, detail: 'offline' }) }));
    const first = await runDueJobs(sys, reg, { now: at(T), kinds: ['scan'] });
    expect(first.ran.map((r) => [r.job, r.status])).toEqual([['scan:s:incremental', 'failed'], ['scan:s:broad', 'skipped']]);
    expect(first.ran[1].detail).toMatch(/backing off after 1 consecutive failure/);
    const job = (now: Date) => scheduleStatus(sys, reg, now).find((j) => j.id === 'scan:s:incremental')!;
    const plan = (now: Date) => watchPlan(sys, reg, now).find((j) => j.mode === 'incremental')!;
    expect([job(later(1)).due, plan(later(1)).due]).toEqual([false, false]);
    expect([job(later(6)).due, plan(later(6)).due]).toEqual([true, true]);
    up = true;
    expect((await runDueJobs(sys, reg, { now: later(6), kinds: ['scan'] })).ran.map((r) => r.status)).toEqual(['completed', 'completed']);
    expect(job(later(7)).due).toBe(false);
  });

  it('counts the requests of a failed search against the daily budget', async () => {
    const scope = (api as any).withRequests as undefined | (<R>(o: object, fn: () => R) => R);
    expect(scope).toBeTypeOf('function');
    const c = source('s', { search: async () => { for (let i = 0; i < 40; i++) (api as any).countRequest(); throw new Error('HTTP 500'); } });
    registry(c);
    await scan(sys, c, { mode: 'broad', now: at(T) });
    expect(sourceChecks(sys, 's').find((x) => !x.ok)!.requests).toBe(40);
  });
});

it('a scan that ended at a rate limit is not due again at once', async () => {
  const reg = registry(source('s', { search: async () => ({ drafts: [draft()], stoppedEarly: 'rate limit' }) }));
  expect((await runDueJobs(sys, reg, { now: at(T), kinds: ['scan'] })).ran).toHaveLength(2);
  expect((await runDueJobs(sys, reg, { now: later(1), kinds: ['scan'] })).ran).toEqual([]);
});

describe('what a later scan learns about a known entry', () => {
  const moved = draft({ upstreamVersion: '2.0.0', repo: 'new/home', publisher: 'new', licenseSpdx: 'GPL-3.0', url: 'https://github.com/new/home', name: 'monthly-report', raw: { v: 2 } });
  const first = draft({ repo: 'old/home', publisher: 'anthropics', url: 'https://github.com/old/home', raw: { v: 1 }, stars: 9000 });
  async function two(state: string | null, second: CandidateDraft) {
    let now = first;
    const c = source('s', { search: async () => ({ drafts: [now] }) });
    registry(c);
    const id = (await scan(sys, c, { mode: 'broad' })).candidateIds[0];
    expect(getCandidate(sys, id)!.state).toBe('queued');
    if (state) sys.db.run('UPDATE candidates SET state=? WHERE id=?', state, id);
    now = second;
    return { c, id, reports: [await scan(sys, c, { mode: 'broad' }), await scan(sys, c, { mode: 'broad' })] };
  }

  it('replaces everything the source said while it was not evaluated yet', async () => {
    const { id } = await two(null, moved);
    expect(getCandidate(sys, id)).toMatchObject({ name: 'monthly-report', repo: 'new/home', publisher: 'new', licenseSpdx: 'GPL-3.0', url: 'https://github.com/new/home', upstreamVersion: '2.0.0', raw: { v: 2 }, state: 'discovered', recommendedAction: 'review-license' });
  });

  it('keeps the evaluated data, and reports a new version and a new owner once', async () => {
    const { id, reports } = await two('registered', moved);
    const c = getCandidate(sys, id)!;
    expect(c).toMatchObject({ repo: 'old/home', upstreamVersion: '1.0.0', raw: { v: 1 }, updateAvailable: true });
    expect(c.signals.publisherChange).toMatchObject({ from: { repo: 'old/home' }, to: { repo: 'new/home', publisher: 'new' } });
    expect(reports.map((r) => [r.updated, r.unchanged])).toEqual([[1, 0], [0, 1]]);
    expect(recentEvents(sys.db, 20, 'candidate.update-detected')).toHaveLength(1);
    expect(listNotifications(sys, { unreadOnly: true }).filter((n) => n.kind === 'capability.publisher-change')).toHaveLength(1);
  });

  it('puts an entry back in the queue when its source no longer marks it deprecated', async () => {
    let status: 'active' | 'deprecated' = 'active';
    const c = source('s', { search: async () => ({ drafts: [{ ...first, upstreamStatus: status }] }) });
    registry(c);
    const id = (await scan(sys, c, { mode: 'broad' })).candidateIds[0];
    status = 'deprecated';
    await scan(sys, c, { mode: 'broad' });
    expect(getCandidate(sys, id)).toMatchObject({ state: 'discovered', recommendedAction: 'upstream-deprecated' });
    await scan(sys, c, { mode: 'broad' });
    expect(getCandidate(sys, id)).toMatchObject({ state: 'discovered', recommendedAction: 'upstream-deprecated' });
    status = 'active';
    await scan(sys, c, { mode: 'broad' });
    expect(getCandidate(sys, id)).toMatchObject({ state: 'queued', recommendedAction: 'evaluate' });
  });

  it('keeps what a search for a need added to the rank', async () => {
    const c = source('s', { search: async () => ({ drafts: [draft({ publisher: undefined })] }) });
    registry(c);
    const id = (await scan(sys, c, { mode: 'need', query: 'weekly report' })).candidateIds[0];
    const { rank, state } = getCandidate(sys, id)!;
    await scan(sys, c, { mode: 'broad' });
    expect(getCandidate(sys, id)).toMatchObject({ rank, state });
  });
});

it('entries with names in other scripts are compared like any other', async () => {
  const he = { name: 'דוח שבועי', description: 'כותב דוח שבועי מתוך השינויים שמוזגו' };
  const a = source('a', { search: async () => ({ drafts: [draft({ externalId: 'a', ...he })] }) });
  const b = source('b', { search: async () => ({ drafts: [draft({ externalId: 'b', ...he })] }) });
  registry(a, b);
  await scan(sys, a, { mode: 'broad' });
  const id = (await scan(sys, b, { mode: 'broad' })).candidateIds[0];
  expect(getCandidate(sys, id)!.overlap[0]).toMatchObject({ basis: 'identical name, different origin' });
  const ctx = { official: false, settings: sys.settings() };
  expect(api.rankDraft(draft(he), { ...ctx, query: 'דוח שבועי' }).reasons.join(' ')).toMatch(/matches 2\/2 query terms/);
});

describe('the watcher', () => {
  it('goes on with the other sources when one returns a malformed entry', async () => {
    const seen: string[] = [];
    const reg = registry(
      source('broken', { search: async () => ({ drafts: [{ externalId: 'bad', name: 'no kind' } as any, null as any, draft()] }) }),
      source('good', { search: async () => (seen.push('good'), { drafts: [] }) }),
    );
    await once(reg);
    expect(seen).toEqual(['good']);
    const run = sys.db.get<any>("SELECT status, added, notes FROM scan_runs WHERE source_id='broken'");
    expect(run).toMatchObject({ status: 'completed', added: 1, notes: expect.stringMatching(/2 malformed entries left out/) });
  });

  it('survives an error in one scan and tells about it', async () => {
    const reg = registry(source('a'), source('b'));
    const real = sys.db.run.bind(sys.db);
    vi.spyOn(sys.db, 'run').mockImplementation(((sql: string, ...args: any[]) => {
      if (/INSERT INTO scan_runs/.test(sql) && args[0] === 'a') throw new Error('database is locked');
      return real(sql, ...(args as []));
    }) as any);
    const problems: any[] = [];
    await once(reg, { onEvent: (e: any) => e.type === 'problem' && problems.push(e) });
    expect(problems).toEqual([expect.objectContaining({ what: 'incremental scan of a', detail: 'database is locked' })]);
    expect(sys.db.get<any>("SELECT status FROM scan_runs WHERE source_id='b'").status).toBe('completed');
  });

  it('a heartbeat that cannot be written does not end the process', async () => {
    const reg = registry(source('slow', { search: () => new Promise((r) => setTimeout(() => r({ drafts: [] }), 150)) }));
    const real = sys.db.run.bind(sys.db);
    let failed = 0;
    vi.spyOn(sys.db, 'run').mockImplementation(((sql: string, ...args: any[]) => {
      if (/SET heartbeat_at=\? WHERE/.test(sql) && failed < 3) {
        failed++;
        throw new Error('database is locked');
      }
      return real(sql, ...(args as []));
    }) as any);
    await once(reg, { heartbeatMs: 20 });
    expect(failed).toBe(3);
    expect(sys.db.get<any>("SELECT stop_reason FROM watch_state").stop_reason).toBe('stopped by the user');
  });

  it('leaves a source that does not answer after a time limit, and starts nothing it stored later', async () => {
    vi.stubEnv('SYNAPTOME_SCAN_STALL_MS', '150');
    let page: any;
    const reg = registry(source('hangs', { search: (req) => ((page = req.onPage), never()) }), source('deaf', { health: never }), source('good'));
    const t = Date.now();
    await once(reg);
    expect(Date.now() - t).toBeLessThan(5000);
    const runs = Object.fromEntries(sys.db.all<any>('SELECT source_id, status, error FROM scan_runs').map((r) => [r.source_id, r]));
    expect(runs.hangs).toMatchObject({ status: 'failed', error: expect.stringMatching(/no answer/) });
    expect(runs.deaf).toMatchObject({ status: 'failed', error: expect.stringMatching(/no answer/) });
    expect(runs.good.status).toBe('completed');
    expect(() => page({ drafts: [draft()], cursor: {} })).toThrow(/ended/);
    expect(sys.db.get<any>('SELECT COUNT(*) n FROM candidates').n).toBe(0);
  }, 10_000);

  it('stops soon after it was asked to, also while a source hangs', async () => {
    vi.stubEnv('SYNAPTOME_SCAN_STOP_MS', '100');
    const stop = new AbortController();
    const reg = registry(source('hangs', { search: () => (setTimeout(() => stop.abort(), 50), never()) }));
    const t = Date.now();
    await runWatch(sys, reg, { signal: stop.signal });
    expect(Date.now() - t).toBeLessThan(5000);
    expect(sys.db.get<any>('SELECT status FROM scan_runs').status).toBe('failed');
  }, 10_000);

  it('is not replaced while its process lives, only because it was silent for a while', () => {
    const minutes = (n: number) => new Date(Date.parse(T) + n * 60_000);
    expect(claimWatch(sys, { now: minutes(0) }).ok).toBe(true);
    expect(claimWatch(sys, { now: minutes(2) })).toMatchObject({ ok: false, reason: expect.stringMatching(/another watcher is running/) });
    expect(claimWatch(sys, { now: minutes(11) }).ok).toBe(true);
    sys.db.run("UPDATE watch_state SET host='another-machine'");
    expect(claimWatch(sys, { now: minutes(12) }).ok).toBe(true);
  });

  it('refuses to pause a source that does not exist', () => {
    registry(source('github'));
    expect(() => setWatchPaused(sys, true, 'gitub')).toThrow(/Unknown source "gitub"/);
    setWatchPaused(sys, true, 'github');
    setWatchPaused(sys, false, 'github');
  });

  it('closes scans whose process is gone, whoever started them', async () => {
    const reg = registry(source('s'));
    const ended = spawn(process.execPath, ['-e', '']);
    await new Promise((r) => ended.on('exit', r));
    const row = (origin: string, pid: number | null, started: string) => sys.db.run("INSERT INTO scan_runs (source_id, mode, origin, started_at, status, pid) VALUES ('s', 'broad', ?, ?, 'running', ?)", origin, started, pid);
    row('cli', ended.pid!, T);
    row('web', process.pid, T);
    row('router', null, new Date(Date.parse(T) - 2 * 86_400_000).toISOString());
    await once(reg);
    const rows = sys.db.all<any>("SELECT origin, status, error FROM scan_runs WHERE mode='broad' ORDER BY id");
    expect(rows.map((r) => [r.origin, r.status])).toEqual([['cli', 'failed'], ['web', 'running'], ['router', 'failed']]);
    expect(rows[0].error).toMatch(/interrupted/);
  });
});

describe('limits that a person set', () => {
  it('tells a looser budget from a tighter one', () => {
    const looser = (api as any).loosensBudget;
    expect(looser({ scansPerDay: 1 }, {})).toBe(true);
    expect(looser({ scansPerDay: 1 }, { scansPerDay: 2 })).toBe(true);
    expect(looser({ scansPerDay: 1, maxPerScan: 5 }, { scansPerDay: 1 })).toBe(true);
    expect(looser({ scansPerDay: 2 }, { scansPerDay: 1, requestsPerDay: 9 })).toBe(false);
    expect(looser({}, { scansPerDay: 1 })).toBe(false);
  });

  it('an unknown cadence is refused', () => {
    expect(() => setSetting(sys.db, 'discovery.schedule.incremental', 'dayly')).toThrow(/must be one of hourly, daily, weekly, off/);
  });
});

it('incremental scans that are switched off stay off, whatever the earlier scans found', () => {
  const reg = registry(source('quiet'), source('busy'));
  setSetting(sys.db, 'discovery.schedule.incremental', 'off');
  for (const [id, added] of [['quiet', 0], ['busy', 3]] as const) {
    for (let i = 0; i < 6; i++) sys.db.run("INSERT INTO scan_runs (source_id, mode, origin, started_at, finished_at, status, added, updated) VALUES (?, 'incremental', 'watch', ?, ?, 'completed', ?, 0)", id, at(T).toISOString(), at(T).toISOString(), added);
  }
  expect(watchPlan(sys, reg, at(T)).filter((j) => j.mode === 'incremental').map((j) => [j.due, j.nextDue])).toEqual([[false, null], [false, null]]);
});
