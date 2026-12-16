import fs from 'node:fs';
import path from 'node:path';
import type { Sys } from './db';
import { emit } from './db';
import { deriveSignals } from './signals';

/**
 * Host sessions and host events (plan NG, M2). A host (Claude Code) reports what happens through hooks; each hook
 * appends one line to a spool file in the home (no database, so it is fast and never blocks the host), and a collector
 * moves the lines into `host_sessions` / `host_events`. Only names are recorded: event, tool, the skill or capability
 * loaded, the routing decision. Never tool inputs, file contents, prompts or command lines.
 *
 * Provenance: everything collected here is OBSERVED (the host reported it). Counts derived from it are labelled where
 * they are shown.
 */

export type HostEventKind = 'session-start' | 'prompt' | 'tool' | 'tool-failed' | 'permission' | 'notification' | 'stop' | 'session-end' | 'subagent-start' | 'subagent-stop';

export interface SpoolRecord {
  ts: string;
  sid: string;
  host: string;
  ev: HostEventKind;
  project?: string;
  /** Tool name for tool events (e.g. Skill, mcp__synaptome__get_capability). */
  tool?: string;
  /** What the tool acted on, when it is a name Synaptome needs: the skill or capability loaded. */
  subject?: string;
  decision?: number;
  offered?: string[];
  tokens?: number;
  reason?: string;
}

export const spoolDir = (home: string) => path.join(home, 'spool');
const live = (home: string) => path.join(spoolDir(home), 'events.jsonl');

/** Appends one record; never throws (a hook must not fail because of the spool). */
export function appendSpool(home: string, rec: SpoolRecord): boolean {
  try {
    if (!fs.existsSync(home)) return false; // never create a home from a hook
    fs.mkdirSync(spoolDir(home), { recursive: true });
    fs.appendFileSync(live(home), JSON.stringify(rec) + '\n');
    return true;
  } catch {
    return false;
  }
}

/** Records of one session still waiting in the spool (not yet collected), read from the end of the live file. */
export function pendingFor(home: string, sid: string, maxBytes = 256 * 1024): SpoolRecord[] {
  try {
    const file = live(home);
    const size = fs.statSync(file).size;
    const fd = fs.openSync(file, 'r');
    try {
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8').split('\n').slice(size > len ? 1 : 0).flatMap((l) => {
        try {
          const r = JSON.parse(l) as SpoolRecord;
          return r.sid === sid ? [r] : [];
        } catch {
          return [];
        }
      });
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

/**
 * Moves spooled records into the database. The live file is renamed first (an append that starts afterwards goes to
 * a new file), then each claimed file is read, stored in one transaction, and deleted. Safe to run from several
 * processes: a file another collector has claimed is left to it (or taken over once it is a minute old).
 */
export function collectHostEvents(sys: Sys): { files: number; records: number } {
  const dir = spoolDir(sys.home);
  if (!fs.existsSync(dir)) return { files: 0, records: 0 };
  const claim = path.join(dir, `claimed-${process.pid}-${Date.now()}.jsonl`);
  try {
    fs.renameSync(live(sys.home), claim);
  } catch {
    /* nothing to claim now, or a host is appending this instant: picked up next time */
  }
  let records = 0;
  let files = 0;
  for (const name of fs.readdirSync(dir).filter((f) => f.startsWith('claimed-') && f.endsWith('.jsonl')).sort()) {
    const file = path.join(dir, name);
    if (file !== claim) {
      try {
        if (Date.now() - fs.statSync(file).mtimeMs < 60_000) continue;
      } catch {
        continue;
      }
    }
    let lines: string[];
    try {
      lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch {
      continue;
    }
    const recs = lines.flatMap((l) => {
      try {
        return [JSON.parse(l) as SpoolRecord];
      } catch {
        return [];
      }
    });
    sys.db.tx(() => {
      for (const r of recs) storeRecord(sys, r);
    });
    fs.rmSync(file, { force: true });
    records += recs.length;
    files++;
  }
  // Learning signals follow what was just stored (offers and loads; M10).
  if (records) deriveSignals(sys);
  return { files, records };
}

const LOAD_TOOL = /^(Skill|mcp__synaptome__get_capability)$/;
const isLoad = (r: SpoolRecord) => r.ev === 'tool' && !!r.subject && LOAD_TOOL.test(r.tool ?? '');
/** A load the host reported as failed after it started (PostToolUseFailure): it does not count as loaded. */
const isFailedLoad = (r: SpoolRecord) => r.ev === 'tool-failed' && !!r.subject && LOAD_TOOL.test(r.tool ?? '');

function storeRecord(sys: Sys, r: SpoolRecord) {
  if (!r?.sid || !r.ev || !r.ts) return;
  sys.db.run(
    `INSERT INTO host_sessions (id, host, project, started_at, last_seen_at) VALUES (?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET last_seen_at = MAX(last_seen_at, excluded.last_seen_at), project = COALESCE(host_sessions.project, excluded.project)`,
    r.sid, r.host ?? 'claude-code', r.project ?? null, r.ev === 'session-start' ? r.ts : null, r.ts,
  );
  if (r.ev === 'session-start') sys.db.run('UPDATE host_sessions SET started_at = COALESCE(started_at, ?) WHERE id=?', r.ts, r.sid);
  if (r.ev === 'prompt') sys.db.run('UPDATE host_sessions SET prompts = prompts + 1, routed = routed + ?, offered = offered + ?, tokens_offered = tokens_offered + ?, last_decision_id = COALESCE(?, last_decision_id) WHERE id=?', r.decision != null ? 1 : 0, r.offered?.length ?? 0, r.tokens ?? 0, r.decision ?? null, r.sid);
  if (isLoad(r)) sys.db.run('UPDATE host_sessions SET loaded = loaded + 1 WHERE id=?', r.sid);
  if (isFailedLoad(r)) sys.db.run('UPDATE host_sessions SET loaded = MAX(loaded - 1, 0) WHERE id=?', r.sid);
  if (r.ev === 'session-end') sys.db.run('UPDATE host_sessions SET ended_at=?, end_reason=? WHERE id=?', r.ts, r.reason ?? null, r.sid);
  sys.db.run('INSERT INTO host_events (session_id, ts, event, tool, subject, decision_id, provenance, detail) VALUES (?,?,?,?,?,?,?,?)', r.sid, r.ts, r.ev, r.tool ?? null, r.subject ?? null, r.decision ?? null, 'OBSERVED', r.offered || r.tokens != null || r.reason ? JSON.stringify({ offered: r.offered, tokens: r.tokens, reason: r.reason }) : null);
  // The shared event stream (Web, TUI) hears about loads and about sessions starting and ending.
  if (isLoad(r)) emit(sys.db, 'host.capability-loaded', r.subject!, { session: r.sid, tool: r.tool, provenance: 'OBSERVED' });
  else if (isFailedLoad(r)) emit(sys.db, 'host.capability-load-failed', r.subject!, { session: r.sid, tool: r.tool, provenance: 'OBSERVED' });
  else if (r.ev === 'session-start' || r.ev === 'session-end') emit(sys.db, `host.${r.ev}`, r.sid, { project: r.project ?? null, reason: r.reason ?? null });
}

export interface HostSession {
  id: string; host: string; project: string | null; startedAt: string | null; lastSeenAt: string; endedAt: string | null; endReason: string | null;
  prompts: number; routed: number; offered: number; loaded: number; tokensOffered: number; lastDecisionId: number | null;
  /** Derived from timestamps (INFERRED): ended, active within the last 10 minutes, or stale. */
  state: 'ended' | 'active' | 'stale';
}

const mapSession = (r: any): HostSession => ({
  id: r.id, host: r.host, project: r.project, startedAt: r.started_at, lastSeenAt: r.last_seen_at, endedAt: r.ended_at, endReason: r.end_reason,
  prompts: r.prompts, routed: r.routed, offered: r.offered, loaded: r.loaded, tokensOffered: r.tokens_offered, lastDecisionId: r.last_decision_id,
  state: r.ended_at ? 'ended' : Date.now() - Date.parse(r.last_seen_at) < 10 * 60_000 ? 'active' : 'stale',
});

export function listHostSessions(sys: Sys, limit = 30): HostSession[] {
  return sys.db.all<any>('SELECT * FROM host_sessions ORDER BY last_seen_at DESC LIMIT ?', limit).map(mapSession);
}

export function getHostSession(sys: Sys, id: string) {
  const r = sys.db.get<any>('SELECT * FROM host_sessions WHERE id=?', id);
  if (!r) return null;
  const reasonOf = (detail: string | null): string | null => {
    try {
      return detail ? (JSON.parse(detail).reason ?? null) : null;
    } catch {
      return null;
    }
  };
  // `reason`: the kind the host reported (session start source, end reason, notification type); never message text.
  const events = sys.db.all<any>('SELECT ts, event, tool, subject, decision_id, provenance, detail FROM host_events WHERE session_id=? ORDER BY id DESC LIMIT 200', id).map((e) => ({ ts: e.ts as string, event: e.event as string, tool: e.tool as string | null, subject: e.subject as string | null, reason: reasonOf(e.detail), decisionId: e.decision_id as number | null, provenance: e.provenance as string }));
  return { ...mapSession(r), events };
}

/** Removes host events older than the retention window (default 30 days); sessions are kept as summaries. */
export function pruneHostEvents(sys: Sys, days = 30): number {
  return Number(sys.db.run('DELETE FROM host_events WHERE ts < ?', new Date(Date.now() - days * 864e5).toISOString()).changes);
}
