import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setSetting, tempSystem } from '@synaptome/core';
import { adaptiveCadence } from '@synaptome/discovery';
import { backupDatabase, enforceCacheBudget, freshnessReport, maintenanceJobs, serviceInstallPlan } from '../src/index';

const require = createRequire(import.meta.url);
let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

describe('operations service maintenance (M8)', () => {
  it('backs the database up once a day with VACUUM INTO and keeps only the newest daily copies', () => {
    setSetting(sys.db, 'service.backupsKept', 2);
    const days = ['2026-11-10', '2026-11-11', '2026-11-12'];
    for (const d of days) expect(backupDatabase(sys, new Date(`${d}T12:00:00Z`)).file).toMatch(new RegExp(`synaptome-daily-${d}\\.db$`));
    expect(backupDatabase(sys, new Date('2026-11-12T18:00:00Z')).note).toMatch(/today's backup exists/);
    const kept = fs.readdirSync(sys.paths.backups).filter((f) => f.startsWith('synaptome-daily-')).sort();
    expect(kept).toEqual(['synaptome-daily-2026-11-11.db', 'synaptome-daily-2026-11-12.db']);
    const { DatabaseSync } = require('node:sqlite');
    const copy = new DatabaseSync(path.join(sys.paths.backups, kept[1]), { readOnly: true });
    expect(copy.prepare('SELECT COUNT(*) n FROM schema_migrations').get().n).toBeGreaterThan(10);
    copy.close();
  });

  it('keeps the cache under its budget by removing the oldest files first', () => {
    setSetting(sys.db, 'service.cacheBudgetMb', 1);
    const dir = path.join(sys.paths.cache, 'x');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 5; i++) {
      const f = path.join(dir, `f${i}`);
      fs.writeFileSync(f, Buffer.alloc(300 * 1024));
      fs.utimesSync(f, new Date(2026, 0, 1 + i), new Date(2026, 0, 1 + i));
    }
    const r = enforceCacheBudget(sys);
    expect(r.removed).toBe(3);
    expect(fs.readdirSync(dir).sort()).toEqual(['f3', 'f4']);
  });

  it('reports how long new entries took to be found after publication, per source', () => {
    const now = new Date('2026-11-18T00:00:00Z');
    sys.db.run("INSERT INTO sources (id, kind, title, official, enabled, created_at) VALUES ('reg','registry','reg',0,1,'2026-01-01')");
    const ins = (id: string, pub: string, seen: string) =>
      sys.db.run('INSERT INTO candidates (id, source_id, external_id, kind, name, description, state, rank, rank_reasons, first_seen_at, last_seen_at, published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', id, 'reg', id, 'skill', id, '', 'discovered', 0, '[]', seen, seen, pub);
    ins('a', '2026-11-17T00:00:00Z', '2026-11-17T02:00:00Z');
    ins('b', '2026-11-16T00:00:00Z', '2026-11-16T10:00:00Z');
    ins('c', '2026-11-15T00:00:00Z', '2026-11-15T04:00:00Z');
    ins('old', '2026-10-01T00:00:00Z', '2026-10-02T00:00:00Z');
    expect(freshnessReport(sys, 7, now)).toEqual([{ sourceId: 'reg', entries: 3, medianHours: 4, p90Hours: 10 }]);
  });

  it("adapts a source's incremental cadence to how often its scans find changes", () => {
    sys.db.run("INSERT INTO sources (id, kind, title, official, enabled, created_at) VALUES ('s','registry','s',0,1,'2026-01-01')");
    const run = (added: number) => sys.db.run("INSERT INTO scan_runs (source_id, mode, origin, started_at, status, added, updated) VALUES ('s','incremental','watch','2026-11-17T00:00:00Z','completed',?,0)", added);
    expect(adaptiveCadence(sys, 's', 'daily').cadence).toBe('daily');
    for (let i = 0; i < 4; i++) run(0);
    expect(adaptiveCadence(sys, 's', 'daily')).toMatchObject({ cadence: 'weekly', why: 'none of the last 4 scans found changes' });
    for (let i = 0; i < 6; i++) run(3);
    expect(adaptiveCadence(sys, 's', 'daily')).toMatchObject({ cadence: 'hourly' });
    for (let i = 0; i < 6; i++) sys.db.run("INSERT INTO scan_runs (source_id, mode, origin, started_at, status, added, updated) VALUES ('s','incremental','watch','2026-11-18T00:00:00Z','failed',0,0)");
    expect(adaptiveCadence(sys, 's', 'daily')).toMatchObject({ cadence: 'hourly' });
  });

  it('runs retention, backup and freshness as maintenance jobs; installing an OS task is only ever printed', async () => {
    const jobs = maintenanceJobs(sys);
    expect(jobs.map((j) => [j.id, j.cadence])).toEqual([['retention', 'daily'], ['backup', 'daily'], ['freshness', 'daily']]);
    for (const j of jobs) expect(typeof (await j.run())).toBe('string');
    const plan = serviceInstallPlan('C:\\homes\\h');
    expect(plan.create).toMatch(/^Register-ScheduledTask -TaskName 'Synaptome Service' /);
    expect(plan.note).toMatch(/needs the owner's approval/);
  });
});
