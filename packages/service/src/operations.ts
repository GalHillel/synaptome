import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PRODUCT, type Sys, emit, pruneHostEvents, samePlace } from '@synaptome/core';
import { windowsPowerShell } from '@synaptome/core/powershell';
import type { PeriodicJob } from '@synaptome/discovery';
import { launcherPath } from './hosts';

const BACKUP = /^synaptome-daily-(\d{4}-\d{2}-\d{2})\.db$/;
const UNFINISHED = /^synaptome-daily-.*\.part$/;

function isWhole(file: string): boolean {
  let copy: DatabaseSync | undefined;
  try {
    copy = new DatabaseSync(file, { readOnly: true });
    return (copy.prepare('PRAGMA quick_check').get() as { quick_check?: string })?.quick_check === 'ok' && !!copy.prepare("SELECT 1 FROM sqlite_master WHERE name='schema_migrations'").get();
  } catch {
    return false;
  } finally {
    copy?.close();
  }
}

export function backupDatabase(sys: Sys, now = new Date()): { file: string | null; removed: string[]; note: string } {
  const dir = sys.paths.backups;
  fs.mkdirSync(dir, { recursive: true });
  const day = now.toISOString().slice(0, 10);
  const file = path.join(dir, `synaptome-daily-${day}.db`);
  if (fs.existsSync(file) && isWhole(file)) return { file: null, removed: [], note: `today's backup exists (${path.basename(file)})` };
  for (const f of fs.readdirSync(dir)) if (UNFINISHED.test(f)) fs.rmSync(path.join(dir, f));
  const part = `${file}.part`;
  sys.db.raw.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
  if (!isWhole(part)) {
    fs.rmSync(part, { force: true });
    throw new Error(`the new copy of the database did not pass its check; the earlier copies in ${dir} were kept`);
  }
  fs.renameSync(part, file);
  const keep = Math.max(1, sys.settings().service.backupsKept);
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
        try {
          const st = fs.statSync(p);
          out.push({ file: p, size: st.size, mtime: st.mtimeMs });
        } catch {
        }
      }
    }
  };
  walk(dir);
  return out;
}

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
      }
    }
  }
  return { sizeMb: Math.round((total / 1024 / 1024) * 10) / 10, removed };
}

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

const quoted = (s: string) => `'${s.replace(/'/g, "''")}'`;
const forCron = (s: string) => `'${s.replace(/'/g, "'\\''")}'`.replace(/%/g, '\\%');

export function schedulePlan(home: string) {
  const name = `${PRODUCT.name} Scheduler`;
  const args = 'scheduler run --once';
  return [
    {
      name, schedule: 'hourly', args,
      windows: {
        create: [
          `Register-ScheduledTask -Force -ErrorAction Stop -TaskName ${quoted(name)}`,
          '-Trigger (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1))',
          `-Action (New-ScheduledTaskAction -Execute ${quoted(process.execPath)} -Argument ${quoted(`"${launcherPath()}" --home "${home}" ${args}`)})`,
          '-Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew)',
        ].join(' '),
        remove: `Unregister-ScheduledTask -ErrorAction Stop -TaskName ${quoted(name)} -Confirm:$false`,
      },
      cron: `0 * * * * ${[process.execPath, launcherPath(), '--home', home].map((p) => (p === '--home' ? p : forCron(p))).join(' ')} ${args}`,
    },
  ];
}

const powershell = (command: string) => new Promise<{ ok: boolean; out: string; error: string }>((resolve) =>
  execFile(windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }, (e, out, err) => resolve({ ok: !e, out, error: (err || e?.message || '').trim() })),
);

const LIST_TASKS = "$t = @(Get-ScheduledTask -ErrorAction SilentlyContinue -TaskPath '\\' -TaskName 'Synaptome *' | ForEach-Object { @{ name = $_.TaskName; arguments = [string]$_.Actions[0].Arguments } }); [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject $t)))";

export async function registeredTasks(home: string): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  const { out } = await powershell(LIST_TASKS);
  try {
    const tasks: { name: string; arguments: string }[] = JSON.parse(Buffer.from(out.trim(), 'base64').toString('utf8'));
    const homeOf = (args: string) => / --home "([^"]+)"/.exec(args)?.[1];
    return tasks.filter((t) => homeOf(t.arguments) && samePlace(homeOf(t.arguments)!, home)).map((t) => t.name).sort();
  } catch {
    return [];
  }
}

export async function removeTask(name: string): Promise<string> {
  const r = await powershell(`Unregister-ScheduledTask -ErrorAction Stop -TaskName ${quoted(name)} -Confirm:$false`);
  return r.ok ? 'removed' : `kept: ${r.error}`;
}

export function serviceInstallPlan(home: string): { create: string; remove: string; note: string } {
  const task = quoted(`${PRODUCT.name} Service`);
  const run = `"${launcherPath()}" --home "${home}" service run`;
  return {
    create: [
      `Register-ScheduledTask -TaskName ${task}`,
      '-Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME)',
      `-Action (New-ScheduledTaskAction -Execute ${quoted(process.execPath)} -Argument ${quoted(run)})`,
      '-Settings (New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1))',
    ].join(' '),
    remove: `Unregister-ScheduledTask -TaskName ${task} -Confirm:$false`,
    note: "Registering an operating-system task needs the owner's approval. Synaptome prints the commands and does not run them. Run them in PowerShell; Windows usually asks for a PowerShell window opened as administrator to add a task that starts at logon. The task has no time limit and also runs on battery. Removal touches only this task.",
  };
}
