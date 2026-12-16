import fs from 'node:fs';
import path from 'node:path';
import { PRODUCT, type Sys, emit, pruneHostEvents } from '@synaptome/core';
import type { PeriodicJob } from '@synaptome/discovery';

/* =====================================================================
 * Operations (plan NG M8): the maintenance `synaptome service run` does on its own cadence, next to discovery.
 * Backups are copies made with SQLite's VACUUM INTO (consistent while the database is in use) and are never restored
 * automatically; retention removes only host events past the window and cache files past the budget.
 * ===================================================================== */

const BACKUP = /^synaptome-daily-(\d{4}-\d{2}-\d{2})\.db$/;

/** One consistent copy of the database per day in <home>/backups; keeps the newest `keep`, removes older daily copies only. */
export function backupDatabase(sys: Sys, now = new Date()): { file: string | null; removed: string[]; note: string } {
  const dir = sys.paths.backups;
  fs.mkdirSync(dir, { recursive: true });
  const day = now.toISOString().slice(0, 10);
  const file = path.join(dir, `synaptome-daily-${day}.db`);
  if (fs.existsSync(file)) return { file: null, removed: [], note: `today's backup exists (${path.basename(file)})` };
  sys.db.raw.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const keep = sys.settings().service.backupsKept;
  const daily = fs.readdirSync(dir).filter((f) => BACKUP.test(f)).sort();
  const removed = daily.slice(0, Math.max(0, daily.length - keep));
  for (const f of removed) fs.rmSync(path.join(dir, f));
  return { file, removed, note: `backup ${path.basename(file)} (${Math.round(fs.statSync(file).size / 1024)} KB); ${removed.length} older daily backup(s) removed` };
}

function filesOf(dir: string): { file: string; size: number; mtime: number }[] {
  const out: { file: string; size: number; mtime: number }[] = [];
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const st = fs.statSync(p);
        out.push({ file: p, size: st.size, mtime: st.mtimeMs });
      }
    }
  };
  walk(dir);
  return out;
}

/** Keeps the cache under its budget by removing the least recently written files down to 80 % of it. */
export function enforceCacheBudget(sys: Sys): { sizeMb: number; removed: number } {
  const budget = sys.settings().service.cacheBudgetMb * 1024 * 1024;
  const files = filesOf(sys.paths.cache).sort((a, b) => a.mtime - b.mtime);
  let total = files.reduce((n, f) => n + f.size, 0);
  let removed = 0;
  if (total > budget) {
    for (const f of files) {
      if (total <= budget * 0.8) break;
      try {
        fs.rmSync(f.file);
        total -= f.size;
        removed++;
      } catch {
        /* in use: try the next */
      }
    }
  }
  return { sizeMb: Math.round((total / 1024 / 1024) * 10) / 10, removed };
}

/**
 * How long it took for entries to be found after their source published them (plan M8 freshness): per source, over
 * the entries first seen in the last `days` that carry a publication date.
 */
export function freshnessReport(sys: Sys, days = 7, now = new Date()): { sourceId: string; entries: number; medianHours: number; p90Hours: number }[] {
  const since = new Date(now.getTime() - days * 864e5).toISOString();
  const rows = sys.db.all<{ source_id: string; first_seen_at: string; published_at: string }>('SELECT source_id, first_seen_at, published_at FROM candidates WHERE first_seen_at >= ? AND published_at IS NOT NULL', since);
  const by = new Map<string, number[]>();
  for (const r of rows) {
    const h = (Date.parse(r.first_seen_at) - Date.parse(r.published_at)) / 3_600_000;
    if (!Number.isFinite(h) || h < 0) continue;
    (by.get(r.source_id) ?? by.set(r.source_id, []).get(r.source_id)!).push(h);
  }
  const q = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor(p * (xs.length - 1) + 0.5))];
  return [...by]
    .map(([sourceId, xs]) => {
      xs.sort((a, b) => a - b);
      return { sourceId, entries: xs.length, medianHours: Math.round(q(xs, 0.5) * 10) / 10, p90Hours: Math.round(q(xs, 0.9) * 10) / 10 };
    })
    .sort((a, b) => b.entries - a.entries);
}

/** The maintenance jobs `service run` adds to the watcher's pass. */
export function maintenanceJobs(sys: Sys): PeriodicJob[] {
  return [
    {
      id: 'retention',
      cadence: 'daily',
      run: async () => {
        const pruned = pruneHostEvents(sys, sys.settings().service.retentionDays);
        const cache = enforceCacheBudget(sys);
        return `${pruned} host event(s) older than ${sys.settings().service.retentionDays} days removed; cache ${cache.sizeMb} MB (${cache.removed} file(s) removed)`;
      },
    },
    { id: 'backup', cadence: 'daily', run: async () => backupDatabase(sys).note },
    {
      id: 'freshness',
      cadence: 'daily',
      run: async () => {
        const r = freshnessReport(sys);
        emit(sys.db, 'service.freshness', 'service', { report: r }, 'service');
        return r.length ? r.slice(0, 5).map((x) => `${x.sourceId}: ${x.entries} new, median ${x.medianHours} h, p90 ${x.p90Hours} h after publication`).join('; ') : 'no new entries with a publication date this week';
      },
    },
  ];
}

/** The command that would register `service run` at logon with Windows Task Scheduler. Printed, never run here. */
export function serviceInstallPlan(home: string): { create: string; remove: string; note: string } {
  const run = `${PRODUCT.bin} --home "${home}" service run`;
  return {
    create: `schtasks /Create /TN "Synaptome Service" /SC ONLOGON /RL LIMITED /TR "${run.replace(/"/g, '\\"')}"`,
    remove: 'schtasks /Delete /TN "Synaptome Service" /F',
    note: "Registering an operating-system task needs the owner's approval (plan G-2). Synaptome prints the command and does not run it; removal touches only this task.",
  };
}
