import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DiscoveryConnector, listNotifications, recentEvents, setSetting, tempSystem, upsertCapability } from '@synaptome/core';
import { whileAnswering } from '../src/requests';
import { ConnectorRegistry, cadenceMs, runDueJobs, runScheduler, runWatch, scan, scheduleStatus, setSourceEnabled, syncSources } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

function source(id: string, over: Partial<DiscoveryConnector> = {}) {
  const calls: string[] = [];
  const c: DiscoveryConnector = {
    id,
    kind: 'fixture',
    title: id,
    description: 'd',
    official: false,
    async health() {
      return { ok: true, authenticated: true, detail: 'up' };
    },
    async search(req) {
      calls.push(req.mode);
      return { drafts: [{ externalId: `${id}-x`, kind: 'skill', name: `${id}-skill`, description: 'a fixture skill with a substantive description', upstreamVersion: 'v1', licenseSpdx: 'MIT' }], requests: 1 };
    },
    async fetchPackage() {
      throw new Error('unused');
    },
    ...over,
  };
  return { c, calls };
}
const at = (iso: string) => new Date(iso);

describe('schedule status', () => {
  it('lists a due incremental and broad scan per enabled source plus an update check, and leaves out blocked and inventory sources', () => {
    const a = source('alpha');
    const reg = new ConnectorRegistry()
      .register(a.c)
      .register(source('closed', { terms: { allowed: false, basis: 'robots.txt' } }).c)
      .register(source('inventory', { kind: 'host-inventory' }).c);
    const jobs = scheduleStatus(sys, reg, at('2026-11-12T08:00:00Z'));
    expect(jobs.map((j) => j.id)).toEqual(['scan:alpha:incremental', 'scan:alpha:broad', 'updates', 'gaps']);
    expect(jobs.every((j) => j.due && j.lastRun === null)).toBe(true);
    expect(jobs.map((j) => j.cadence)).toEqual(['daily', 'weekly', 'daily', 'daily']);
  });

  it('honours cadence settings, including off, and disabled sources', () => {
    const reg = new ConnectorRegistry().register(source('alpha').c).register(source('beta').c);
    syncSources(sys, reg);
    setSetting(sys.db, 'discovery.schedule.broad', 'off');
    setSourceEnabled(sys, 'beta', false);
    const jobs = scheduleStatus(sys, reg, at('2026-11-12T08:00:00Z'));
    expect(jobs.find((j) => j.id === 'scan:alpha:broad')).toMatchObject({ cadence: 'off', nextDue: null, due: false });
    expect(jobs.some((j) => j.sourceId === 'beta')).toBe(false);
    expect(cadenceMs('hourly')).toBe(3_600_000);
    expect(cadenceMs('nonsense')).toBe(7 * 86_400_000);
  });
});

describe('running due jobs', () => {
  it('runs what is due through the normal scan, then nothing until the cadence comes round again', async () => {
    const a = source('alpha');
    const reg = new ConnectorRegistry().register(a.c);
    const first = await runDueJobs(sys, reg, { now: at('2026-11-12T08:00:00Z') });
    expect(first.ran.map((r) => [r.job, r.status])).toEqual([
      ['scan:alpha:incremental', 'completed'],
      ['scan:alpha:broad', 'completed'],
      ['updates', 'completed'],
      ['gaps', 'completed'],
    ]);
    expect(a.calls).toEqual(['incremental', 'broad']);
    expect(recentEvents(sys.db, 20, 'scan.completed').every((e) => e.origin === 'scheduler')).toBe(true);

    expect((await runDueJobs(sys, reg, { now: at('2026-11-12T09:00:00Z') })).ran).toEqual([]);
    expect(scheduleStatus(sys, reg, at('2026-11-12T09:00:00Z')).find((j) => j.id === 'scan:alpha:incremental')!.lastRun).toBeTruthy();
    const nextDay = await runDueJobs(sys, reg, { now: at('2026-11-13T09:00:00Z') });
    expect(nextDay.ran.map((r) => r.job)).toEqual(['scan:alpha:incremental', 'updates', 'gaps']);
  });

  it('still applies gates: a source that is backing off is not contacted, says why, and is scanned once the wait is over', async () => {
    let up = false;
    const a = source('flaky', {
      async health() {
        return up ? { ok: true, authenticated: true, detail: 'up' } : { ok: false, authenticated: false, detail: 'HTTP 503' };
      },
    });
    const reg = new ConnectorRegistry().register(a.c);
    await runDueJobs(sys, reg, { now: at('2026-11-12T08:00:00Z') });
    const status = scheduleStatus(sys, reg, at('2026-11-12T08:01:00Z'));
    expect(status.find((j) => j.id === 'scan:flaky:incremental')!.waiting).toMatch(/backing off/);
    up = true;
    const inside = await runDueJobs(sys, reg, { now: at('2026-11-12T08:01:00Z') });
    expect(inside.ran.filter((r) => r.job.startsWith('scan:') && r.status !== 'skipped')).toEqual([]);
    expect(a.calls).toEqual([]);
    const after = await runDueJobs(sys, reg, { now: at('2026-11-12T10:00:00Z') });
    expect(after.ran.map((r) => [r.job, r.status])).toContainEqual(['scan:flaky:incremental', 'completed']);
  });

  it('tells a person when an approved or installed capability has an update, and never applies it', async () => {
    const versions = { current: 'v1' };
    const a = source('alpha', {
      async checkUpdate(c) {
        return versions.current !== c.upstreamVersion ? { changed: true, version: versions.current, detail: `v1 -> ${versions.current}` } : { changed: false, version: versions.current };
      },
    });
    const reg = new ConnectorRegistry().register(a.c);
    syncSources(sys, reg);
    await scan(sys, a.c, { mode: 'broad', now: at('2026-11-12T07:00:00Z') });
    const cand = sys.db.get<{ id: string }>('SELECT id FROM candidates')!;
    sys.db.run("UPDATE candidates SET state = 'registered' WHERE id = ?", cand.id);
    upsertCapability(sys, { id: 'alpha.skill', name: 'alpha-skill', description: 'd', kind: 'skill' }, { status: 'approved', candidateId: cand.id, reason: 'test', by: 'test' });

    versions.current = 'v2';
    await runDueJobs(sys, reg, { now: at('2026-11-12T08:00:00Z') });
    const n = listNotifications(sys, { unreadOnly: true });
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ level: 'action', kind: 'capability.update', subject: 'alpha.skill' });
    expect(n[0].body).toMatch(/Nothing is applied automatically/);
    expect(sys.db.get<{ status: string }>("SELECT status FROM capabilities WHERE id = 'alpha.skill'")!.status).toBe('approved');
    await runDueJobs(sys, reg, { now: at('2026-11-13T08:00:00Z') });
    expect(listNotifications(sys, { unreadOnly: true })).toHaveLength(1);
  });
});

describe('foreground loop', () => {
  it('runs passes until stopped', async () => {
    const reg = new ConnectorRegistry().register(source('alpha').c);
    const stop = new AbortController();
    const passes: number[] = [];
    await runScheduler(sys, reg, {
      intervalMs: 5,
      signal: stop.signal,
      onRun: (r) => {
        passes.push(r.ran.length);
        if (passes.length === 3) stop.abort();
      },
    });
    expect(passes[0]).toBe(4);
    expect(passes.slice(1)).toEqual([0, 0]);
  });

  it('leaves nothing behind on the stop signal after each wait', async () => {
    const reg = new ConnectorRegistry().register(source('alpha').c);
    const counts: number[][] = [];
    for (const start of [
      (signal: AbortSignal, tick: () => void) => runScheduler(sys, reg, { intervalMs: 1, signal, onRun: tick }),
      (signal: AbortSignal, tick: () => void) => runWatch(sys, reg, { tickMs: 1, signal, onEvent: (e) => e.type === 'pass' && tick() }),
    ]) {
      const stop = new AbortController();
      const seen: number[] = [];
      await start(stop.signal, () => {
        seen.push(getEventListeners(stop.signal, 'abort').length);
        if (seen.length === 6) stop.abort();
      });
      counts.push(seen);
    }
    expect(counts).toEqual([Array(6).fill(0), Array(6).fill(0)]);
  });
});

describe('the scheduler, after an independent scan', () => {
  it('goes on with the other sources and the next pass when one of them fails inside Synaptome', async () => {
    const alpha = source('alpha');
    const beta = source('beta');
    const reg = new ConnectorRegistry().register(alpha.c).register(beta.c);
    syncSources(sys, reg);
    const run = sys.db.run.bind(sys.db);
    let locked = 1;
    const spy = vi.spyOn(sys.db, 'run').mockImplementation(((sql: string, ...args: any[]) => {
      if (/INSERT INTO scan_runs/.test(sql) && locked-- > 0) throw new Error('database is locked');
      return run(sql, ...args);
    }) as any);
    const stop = new AbortController();
    const passes: { job: string; status: string; detail: string }[][] = [];
    await runScheduler(sys, reg, { intervalMs: 1, signal: stop.signal, onRun: (r) => (passes.push(r.ran), passes.length === 2 && stop.abort()) });
    spy.mockRestore();
    expect(passes[0].filter((r) => r.status === 'failed')).toEqual([expect.objectContaining({ detail: 'database is locked' })]);
    expect(passes[0].filter((r) => r.status === 'completed').length).toBeGreaterThan(0);
    expect(beta.calls.length).toBeGreaterThan(0);
  });

  it('reports a pass that could not start, and tries again', async () => {
    const reg = new ConnectorRegistry().register(source('alpha').c);
    const list = reg.list.bind(reg);
    let broken = 1;
    vi.spyOn(reg, 'list').mockImplementation(() => {
      if (broken-- > 0) throw new Error('database is locked');
      return list();
    });
    const stop = new AbortController();
    const passes: string[][] = [];
    await runScheduler(sys, reg, { intervalMs: 1, signal: stop.signal, onRun: (r) => (passes.push(r.ran.map((x) => x.status)), passes.length === 2 && stop.abort()) });
    expect(passes[0]).toEqual(['failed']);
    expect(passes[1]).toContain('completed');
  });

  it('starts no new time limit after the answer has arrived', async () => {
    let late = () => undefined as void;
    await whileAnswering('x', async ({ progress }) => void (late = progress), { stallMs: 60_000 });
    const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
    const before = timers();
    late();
    expect(timers()).toBe(before);
  });
});

describe('gap-driven discovery', () => {
  it('searches recurring open gaps on free-text sources, at most once a week per gap', async () => {
    const queries: string[] = [];
    const searchable = (id: string) =>
      source(id, {
        async search(req) {
          if (req.mode === 'need') queries.push(`${id}:${req.query}`);
          return { drafts: req.mode === 'need' ? [{ externalId: `${id}-${req.query}`, kind: 'skill', name: String(req.query), description: 'found for a gap, with a substantive description' }] : [], requests: 1 };
        },
      }).c;
    const reg = new ConnectorRegistry().register(searchable('github')).register(searchable('npm'));
    const now = '2026-11-12T08:00:00Z';
    const gap = (term: string, hits: number) => sys.db.run("INSERT INTO gaps (term, domain, hits, sample_task, status, first_seen_at, last_seen_at) VALUES (?, 'x', ?, 't', 'open', ?, ?)", term, hits, now, now);
    gap('webgl configurator', 4);
    gap('cobol batch', 2);
    gap('seen once', 1);
    sys.db.run("INSERT INTO gaps (term, domain, hits, sample_task, status, first_seen_at, last_seen_at) VALUES ('closed gap', 'x', 9, 't', 'closed', ?, ?)", now, now);

    const r = await runDueJobs(sys, reg, { now: at(now) });
    expect(r.ran.find((x) => x.job === 'gaps')!.detail).toMatch(/searched "webgl configurator", "cobol batch": 4 new/);
    expect(queries.sort()).toEqual(['github:cobol batch', 'github:webgl configurator', 'npm:cobol batch', 'npm:webgl configurator']);

    queries.length = 0;
    const next = await runDueJobs(sys, reg, { now: at('2026-11-13T09:00:00Z') });
    expect(next.ran.find((x) => x.job === 'gaps')!.detail).toBe('no recurring gaps to search');
    expect(queries).toEqual([]);
    await runDueJobs(sys, reg, { now: at('2026-11-20T09:00:00Z') });
    expect(queries.length).toBe(4);
  });

  it('searches a gap again the next day when no source could be asked', async () => {
    let up = false;
    const c = source('github', { health: async () => (up ? { ok: true, authenticated: true, detail: 'up' } : { ok: false, authenticated: false, detail: 'offline' }) });
    const reg = new ConnectorRegistry().register(c.c);
    sys.db.run("INSERT INTO gaps (term, domain, hits, sample_task, status, first_seen_at, last_seen_at) VALUES ('webgl configurator', 'x', 4, 't', 'open', '2026-11-12', '2026-11-12')");
    const gaps = async (now: string) => (await runDueJobs(sys, reg, { now: at(now), kinds: ['gaps'] })).ran[0];
    expect(await gaps('2026-11-12T08:00:00Z')).toMatchObject({ status: 'failed', detail: 'no source could be searched for "webgl configurator": source unavailable: offline' });
    up = true;
    expect(await gaps('2026-11-13T09:00:00Z')).toMatchObject({ status: 'completed', detail: 'searched "webgl configurator": 1 new candidate(s)' });
    expect(await gaps('2026-11-14T10:00:00Z')).toMatchObject({ detail: 'no recurring gaps to search' });
  });
});

describe('duplicates across sources', () => {
  it('links the same repository unit reached through different sources to the first candidate', async () => {
    const unit = (n: number) => ({ externalId: `acme/repo-${n}:skills/s${n}#skill`, kind: 'skill' as const, name: `s${n}`, description: 'the same unit seen through several sources', repo: `acme/repo-${n}`, path: `skills/s${n}` });
    const N = 40;
    const via = (id: string) => source(id, { async search() { return { drafts: Array.from({ length: N }, (_, i) => unit(i)), requests: 1 }; } }).c;
    const reg = new ConnectorRegistry().register(via('github')).register(via('official-skills')).register(via('curated-lists'));
    syncSources(sys, reg);
    for (const id of ['github', 'official-skills', 'curated-lists']) await scan(sys, reg.get(id), { mode: 'broad', limit: N, now: at('2026-11-12T08:00:00Z') });
    const rows = sys.db.all<{ source_id: string; duplicate_of: string | null; recommended_action: string }>('SELECT source_id, duplicate_of, recommended_action FROM candidates');
    expect(rows).toHaveLength(3 * N);
    const later = rows.filter((r) => r.source_id !== 'github');
    const detected = later.filter((r) => r.duplicate_of).length / later.length;
    expect(detected).toBeGreaterThanOrEqual(0.95);
    expect(later.every((r) => r.recommended_action === 'skip-duplicate')).toBe(true);
    expect(rows.filter((r) => r.source_id === 'github').every((r) => !r.duplicate_of)).toBe(true);
  });
});
