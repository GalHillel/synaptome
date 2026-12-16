import fs from 'node:fs';
import path from 'node:path';
import type { Sys } from './db';
import { emit } from './db';
import { spoolDir } from './host-events';

/* =====================================================================
 * Privacy (plan NG M12): what the home keeps about the person's work, and a purge that removes it for real.
 * Capabilities, audits, policy decisions and verdicts are not history of the person's work and are never purged here.
 * ===================================================================== */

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
    holds: 'the text of every task routed by the hook, the CLI or the MCP server (to review decisions), the capabilities served, and gap samples',
    tables: [{ table: 'route_decisions', ts: 'created_at' }, { table: 'activations', ts: 'served_at' }, { table: 'gaps', ts: 'last_seen_at', where: 'sample_task IS NOT NULL' }],
    retention: () => 'kept until purged',
  },
  {
    kind: 'sessions',
    title: 'Claude Code sessions',
    holds: 'session ids and project folders; event names, tool names and the skill or capability loaded (never prompts, tool inputs, file contents or commands)',
    tables: [{ table: 'host_sessions', ts: 'last_seen_at' }, { table: 'host_events', ts: 'ts' }, { table: 'signals', ts: 'ts', where: "evidence = 'host-event'" }],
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
  leaves: string[];
}

/** What the home keeps about the person's work, how much, since when, and for how long. */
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
  const backups = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).filter((f) => f.endsWith('.db')).length : 0;
  return {
    categories,
    spoolFiles: fs.existsSync(spool) ? fs.readdirSync(spool).length : 0,
    backups: { files: backups, note: 'database copies (daily and before upgrades) hold everything above as it was when they were made' },
    leaves: [
      'discovery: search terms and page cursors to each enabled source; never task text (gap searches use taxonomy keywords)',
      'self-update and version panel: a request for the public npm package document',
      'model providers (only when a workflow, agent, forge or evaluation step runs one): the prompt of that step',
      'Claude Code headless: the same prompts, through your own Claude login',
    ],
  };
}

export interface PurgeResult {
  removed: Record<string, number>;
  spoolFiles: number;
  backups: number;
}

/**
 * Removes the person's history: routed tasks, sessions and/or workflow runs, all or those before a date. Deleted text
 * is overwritten in the database file (secure_delete) and the write-ahead log is emptied, so it does not linger in
 * free pages. Backups are removed only when asked (they are the person's recovery copies).
 */
export function purgeHistory(sys: Sys, o: { kinds: HistoryKind[]; before?: string; backups?: boolean }): PurgeResult {
  if (!o.kinds.length) throw new Error('nothing to purge: name routing, sessions and/or workflows');
  if (o.before && Number.isNaN(Date.parse(o.before))) throw new Error(`not a date: ${o.before}`);
  const before = o.before ? new Date(o.before).toISOString() : null;
  const removed: Record<string, number> = {};
  const del = (table: string, ts: string, extra = '') => {
    const cond = [before ? `${ts} < ?` : '', extra].filter(Boolean).join(' AND ');
    removed[table] = (removed[table] ?? 0) + Number(sys.db.run(`DELETE FROM ${table}${cond ? ` WHERE ${cond}` : ''}`, ...(before ? [before] : [])).changes);
  };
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
      }
      if (o.kinds.includes('workflows')) {
        const runs = sys.db.all<{ id: string }>(`SELECT id FROM workflow_runs WHERE status IN ('succeeded','failed','cancelled')${before ? ' AND updated_at < ?' : ''}`, ...(before ? [before] : [])).map((r) => r.id);
        for (const t of ['step_runs', 'blackboard', 'agent_calls', 'step_effects', 'budget_reservations']) {
          if (!hasColumn(sys, t, 'run_id')) continue;
          let n = 0;
          for (const id of runs) n += Number(sys.db.run(`DELETE FROM ${t} WHERE run_id = ?`, id).changes);
          removed[t] = n;
        }
        let n = 0;
        for (const id of runs) n += Number(sys.db.run('DELETE FROM workflow_runs WHERE id = ?', id).changes);
        removed.workflow_runs = n;
      }
    });
    sys.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    sys.db.raw.exec('PRAGMA secure_delete = OFF');
  }
  let spoolFiles = 0;
  if (o.kinds.includes('sessions') && !before) {
    const dir = spoolDir(sys.home);
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) {
      fs.rmSync(path.join(dir, f), { force: true });
      spoolFiles++;
    }
  }
  let backups = 0;
  if (o.backups && fs.existsSync(sys.paths.backups)) for (const f of fs.readdirSync(sys.paths.backups).filter((x) => x.endsWith('.db'))) {
    fs.rmSync(path.join(sys.paths.backups, f), { force: true });
    backups++;
  }
  // The record says what was removed, never what it contained.
  emit(sys.db, 'privacy.purged', o.kinds.join(','), { before, removed, spoolFiles, backups });
  return { removed, spoolFiles, backups };
}
