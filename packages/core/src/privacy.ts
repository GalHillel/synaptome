import fs from 'node:fs';
import path from 'node:path';
import type { Sys } from './db';
import { emit } from './db';
import { SESSION_EVENTS, collectHostEvents, spoolDir } from './host-events';

export type HistoryKind = 'routing' | 'sessions' | 'workflows';

interface Category {
  kind: HistoryKind;
  title: string;
  holds: string;
  tables: { table: string; ts: string; where?: string }[];
  retention: (sys: Sys) => string;
}


const CATEGORIES: Category[] = [
  {
    kind: 'routing',
    title: 'Routed tasks',
    holds: 'the text of every task routed by the hook, the CLI or the MCP server (to review decisions), the capabilities served, gap samples, and the tasks quoted in forge briefs',
    tables: [{ table: 'route_decisions', ts: 'created_at' }, { table: 'activations', ts: 'served_at' }, { table: 'gaps', ts: 'last_seen_at', where: 'sample_task IS NOT NULL' }],
    retention: () => 'kept until purged',
  },
  {
    kind: 'sessions',
    title: 'Agent sessions',
    holds: 'session ids and project folders; event names, tool names and the skill or capability loaded (never prompts, tool inputs, file contents or commands); with output.shorten on, also the whole output of the commands that were shortened, in cache/output; with capsules.enabled on, also requests and the text files of the projects where they were made, as they were before and after, in capsules',
    tables: [{ table: 'host_sessions', ts: 'last_seen_at' }, { table: 'host_events', ts: 'ts' }, { table: 'signals', ts: 'ts', where: "evidence = 'host-event'" }, { table: 'events', ts: 'ts', where: SESSION_EVENTS }],
    retention: (sys) => `events older than ${sys.settings().service.retentionDays} days removed by the service's daily retention job; sessions kept until purged`,
  },
  {
    kind: 'workflows',
    title: 'Workflow runs',
    holds: 'workflow inputs and step inputs and outputs (they can contain task text and model answers), agent notes on the run blackboard, model call sizes and costs',
    tables: [{ table: 'workflow_runs', ts: 'updated_at' }, { table: 'step_runs', ts: 'started_at' }, { table: 'blackboard', ts: 'updated_at' }, { table: 'agent_calls', ts: 'created_at' }, { table: 'step_effects', ts: 'started_at' }],
    retention: () => 'kept until purged',
  },
];

function hasColumn(sys: Sys, table: string, col: string): boolean {
  return sys.db.all<{ name: string }>(`PRAGMA table_info(${table})`).some((c) => c.name === col);
}

export interface PrivacyReport {
  categories: { kind: HistoryKind; title: string; holds: string; retention: string; rows: number; oldest: string | null }[];
  spoolFiles: number;
  backups: { files: number; note: string };
  autonomyLog: { rows: number; withTaskText: number; note: string };
  leaves: string[];
}

export function privacyReport(sys: Sys): PrivacyReport {
  const categories = CATEGORIES.map((c) => {
    let rows = 0;
    let oldest: string | null = null;
    for (const t of c.tables) {
      const ts = hasColumn(sys, t.table, t.ts) ? t.ts : null;
      const r = sys.db.get<{ n: number; o: string | null }>(`SELECT COUNT(*) n, ${ts ? `MIN(${ts})` : 'NULL'} o FROM ${t.table}${t.where ? ` WHERE ${t.where}` : ''}`)!;
      rows += r.n;
      if (r.o && (!oldest || r.o < oldest)) oldest = r.o;
    }
    return { kind: c.kind, title: c.title, holds: c.holds, retention: c.retention(sys), rows, oldest };
  });
  const spool = spoolDir(sys.home);
  const backupsDir = sys.paths.backups;
  const backups = backupsIn(backupsDir).length;
  return {
    categories,
    spoolFiles: fs.existsSync(spool) ? fs.readdirSync(spool).length : 0,
    backups: { files: backups, note: 'database copies (daily and before upgrades) and exports of migrated rows hold everything above as it was when they were made; copies of host files replaced by an install are kept for its rollback' },
    autonomyLog: { ...sys.db.get<{ rows: number; withTaskText: number }>("SELECT COUNT(*) rows, COUNT(json_extract(evidence, '$.task')) withTaskText FROM autonomy_log")!, note: 'every automatic decision, in a chain that shows later changes, so a purge leaves it; entries written before 2.0 can hold the first 300 characters of a task' },
    leaves: [
      'discovery: search terms and page cursors to each enabled source; never task text (gap searches use taxonomy keywords)',
      'self-update and version panel: a request for the public npm package document',
      'model providers (only when a workflow, agent, forge or evaluation step runs one): the prompt of that step',
      'Claude Code headless: the same prompts, through your own Claude login',
    ],
  };
}

function backupsIn(dir: string): string[] {
  const list = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d).map((f) => path.join(d, f)) : []);
  return [...list(dir).filter((f) => f.endsWith('.db') || /^post-migration-delta-.*\.json$/.test(path.basename(f))), ...list(path.join(dir, 'installs')).filter((f) => !f.endsWith('.sha256'))];
}

export interface PurgeResult {
  removed: Record<string, number>;
  spoolFiles: number;
  backups: number;
  briefs: number;
  unfinishedRuns: number;
  overwritten: boolean;
}

const NO_TASKS = ['- (none recorded; the gap was entered manually)', '- (removed with the routing history)'];

function keptTasks(sys: Sys, lines: string[]): string[] {
  const kept: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    for (let end = lines.length; end > at; end--) {
      const entry = lines.slice(at, end).join('\n');
      if (!NO_TASKS.includes(entry.trim()) && !sys.db.get('SELECT 1 FROM route_decisions WHERE task = ?', entry.slice(2))) continue;
      kept.push(entry);
      at = end - 1;
      break;
    }
  }
  return kept;
}

function withoutPurgedTasks(sys: Sys): number {
  let changed = 0;
  for (const name of fs.existsSync(sys.paths.forge) ? fs.readdirSync(sys.paths.forge) : []) {
    const file = path.join(sys.paths.forge, name, 'BRIEF.md');
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const text = fs.readFileSync(file, 'utf8');
    const next = text.replace(/(## Tasks that hit this gap\n)([\s\S]*?)(?=\n\n## Existing alternatives|$)/, (_all, heading: string, body: string) => {
      const kept = keptTasks(sys, body.split(/\n(?=- )/));
      return heading + (kept.length ? kept.join('\n') : NO_TASKS[1]);
    });
    if (next === text) continue;
    fs.writeFileSync(file, next);
    changed++;
  }
  return changed;
}

function forgetFiles(dir: string, before: string | null): number {
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }) : [];
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  const old = files.filter((file) => !before || (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < Date.parse(before));
  for (const file of old) fs.rmSync(file, { force: true });
  return old.length;
}

export function purgeHistory(sys: Sys, o: { kinds: HistoryKind[]; before?: string; backups?: boolean }): PurgeResult {
  if (!o.kinds.length) throw new Error('nothing to purge: name routing, sessions and/or workflows');
  if (o.before && Number.isNaN(Date.parse(o.before))) throw new Error(`not a date: ${o.before}`);
  const before = o.before ? new Date(o.before).toISOString() : null;
  const removed: Record<string, number> = {};
  const del = (table: string, ts: string, extra = '') => {
    const cond = [before ? `${ts} < ?` : '', extra].filter(Boolean).join(' AND ');
    removed[table] = (removed[table] ?? 0) + Number(sys.db.run(`DELETE FROM ${table}${cond ? ` WHERE ${cond}` : ''}`, ...(before ? [before] : [])).changes);
  };
  let unfinishedRuns = 0;
  let overwritten = false;
  if (before && o.kinds.includes('sessions')) collectHostEvents(sys);
  if (o.kinds.includes('sessions')) {
    removed.kept_outputs = forgetFiles(path.join(sys.paths.cache, 'output'), before);
    removed.capsule_files = forgetFiles(path.join(sys.home, 'capsules'), before);
  }
  sys.db.raw.exec('PRAGMA secure_delete = ON');
  try {
    sys.db.tx(() => {
      if (o.kinds.includes('routing')) {
        del('activations', 'served_at');
        del('route_decisions', 'created_at');
        removed.gaps = Number(sys.db.run(`UPDATE gaps SET sample_task = NULL WHERE sample_task IS NOT NULL${before ? ' AND last_seen_at < ?' : ''}`, ...(before ? [before] : [])).changes);
      }
      if (o.kinds.includes('sessions')) {
        del('host_events', 'ts');
        del('signals', 'ts', "evidence = 'host-event'");
        del('host_sessions', 'last_seen_at');
        del('events', 'ts', SESSION_EVENTS);
        sys.db.run(`UPDATE signals SET session_id = NULL WHERE session_id IS NOT NULL${before ? ' AND ts < ?' : ''}`, ...(before ? [before] : []));
      }
      if (o.kinds.includes('workflows')) {
        const runs = sys.db.all<{ id: string }>(`SELECT id FROM workflow_runs WHERE status IN ('succeeded','failed','cancelled')${before ? ' AND updated_at < ?' : ''}`, ...(before ? [before] : [])).map((r) => r.id);
        for (const t of ['step_runs', 'blackboard', 'agent_calls', 'step_effects', 'budget_reservations']) {
          if (!hasColumn(sys, t, 'run_id')) continue;
          let n = 0;
          for (const id of runs) n += Number(sys.db.run(`DELETE FROM ${t} WHERE run_id = ?`, id).changes);
          removed[t] = n;
        }
        removed.notifications = 0;
        for (const id of runs) removed.notifications += Number(sys.db.run("DELETE FROM notifications WHERE kind = 'workflow.approval' AND subject = ?", id).changes);
        let n = 0;
        for (const id of runs) n += Number(sys.db.run('DELETE FROM workflow_runs WHERE id = ?', id).changes);
        removed.workflow_runs = n;
        unfinishedRuns = sys.db.get<{ n: number }>(`SELECT COUNT(*) n FROM workflow_runs${before ? ' WHERE updated_at < ?' : ''}`, ...(before ? [before] : []))!.n;
      }
    });
    overwritten = sys.db.checkpoint();
  } finally {
    sys.db.raw.exec('PRAGMA secure_delete = OFF');
  }
  const briefs = o.kinds.includes('routing') ? withoutPurgedTasks(sys) : 0;
  let spoolFiles = 0;
  if (o.kinds.includes('sessions') && !before) {
    const dir = spoolDir(sys.home);
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) {
      fs.rmSync(path.join(dir, f), { force: true });
      spoolFiles++;
    }
  }
  let backups = 0;
  if (o.backups) for (const f of backupsIn(sys.paths.backups)) {
    fs.rmSync(f, { recursive: true, force: true });
    fs.rmSync(`${f}.sha256`, { force: true });
    backups++;
  }
  emit(sys.db, 'privacy.purged', o.kinds.join(','), { before, removed, spoolFiles, backups, briefs, unfinishedRuns });
  return { removed, spoolFiles, backups, briefs, unfinishedRuns, overwritten };
}
