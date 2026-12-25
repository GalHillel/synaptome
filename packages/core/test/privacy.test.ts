import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendSpool, collectHostEvents, privacyReport, purgeHistory, recordVerdict, spoolDir, tempSystem, upsertCapability } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
const SECRET_OLD = 'refactor the payroll module for ACME-OLD-7731';
const SECRET_NEW = 'write tests for the billing service of ACME-NEW-4410';
beforeEach(() => {
  sys = tempSystem();
  upsertCapability(sys, { id: 'c.keep', name: 'keep-me', description: 'a capability', kind: 'skill', domain: 'testing', tags: [], entryFile: 'SKILL.md' } as any, { status: 'approved' });
  const decision = (task: string, at: string) => Number(sys.db.run("INSERT INTO route_decisions (task, origin, strategy, analysis, selected, excluded, gaps, created_at) VALUES (?, 'hook', 'evidence', ?, '[]', '[]', '[]', ?)", task, JSON.stringify({ task }), at).lastInsertRowid);
  decision(SECRET_OLD, '2026-10-01T00:00:00.000Z');
  decision(SECRET_NEW, '2026-11-17T00:00:00.000Z');
  sys.db.run("INSERT INTO gaps (term, sample_task, first_seen_at, last_seen_at) VALUES ('payroll', ?, '2026-10-01', '2026-10-01')", SECRET_OLD);
  appendSpool(sys.home, { ts: '2026-11-17T00:00:00.000Z', sid: 's1', host: 'claude-code', ev: 'prompt', project: 'C:\\work\\acme', offered: ['c.keep'] });
  collectHostEvents(sys);
  recordVerdict(sys, { capabilityId: 'c.keep', verdict: 'good', evidence: 'user-verdict' });
});
afterEach(() => sys.dispose());

const fileHas = (text: string) => {
  sys.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const bytes = Buffer.concat([fs.readFileSync(sys.paths.db), ...(fs.existsSync(`${sys.paths.db}-wal`) ? [fs.readFileSync(`${sys.paths.db}-wal`)] : [])]);
  return bytes.includes(Buffer.from(text));
};

describe('privacy (M12)', () => {
  it('reports what is kept, since when and for how long, and what leaves the machine', () => {
    const r = privacyReport(sys);
    expect(r.categories.map((c) => [c.kind, c.rows])).toEqual([['routing', 3], ['sessions', 3], ['workflows', 0]]);
    expect(r.categories[0].oldest).toBe('2026-10-01');
    expect(r.categories[1].title).toBe('Agent sessions');
    expect(r.categories[1].retention).toMatch(/older than 30 days removed/);
    expect(r.leaves.join('\n')).toMatch(/never task text/);
    expect(r.autonomyLog).toMatchObject({ rows: 0, withTaskText: 0, note: expect.stringMatching(/a purge leaves it/) });
  });

  it('purges older routed tasks only, overwriting the text in the database file; capabilities and verdicts stay', () => {
    expect(fileHas('ACME-OLD-7731')).toBe(true);
    const r = purgeHistory(sys, { kinds: ['routing'], before: '2026-11-01' });
    expect(r.removed).toMatchObject({ route_decisions: 1, gaps: 1 });
    expect(sys.db.all<{ task: string }>('SELECT task FROM route_decisions').map((x) => x.task)).toEqual([SECRET_NEW]);
    expect(fileHas('ACME-OLD-7731')).toBe(false);
    expect(fileHas('ACME-NEW-4410')).toBe(true);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM capabilities WHERE id = 'c.keep'")!.n).toBe(1);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM signals WHERE evidence = 'user-verdict'")!.n).toBe(1);
    const ev = sys.db.get<{ payload: string }>("SELECT payload FROM events WHERE type = 'privacy.purged'")!.payload;
    expect(ev).not.toMatch(/ACME/);
  });

  it('removes the kept output of commands with the sessions, up to the date that was given', () => {
    const dir = path.join(sys.paths.cache, 'output');
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['old.txt', 'new.txt']) fs.writeFileSync(path.join(dir, name), 'ACME');
    fs.utimesSync(path.join(dir, 'old.txt'), 1e9, 1e9);
    expect(purgeHistory(sys, { kinds: ['routing'] }).removed).not.toHaveProperty('kept_outputs');
    expect(purgeHistory(sys, { kinds: ['sessions'], before: '2020-01-01' }).removed.kept_outputs).toBe(1);
    expect(fs.readdirSync(dir)).toEqual(['new.txt']);
    expect(purgeHistory(sys, { kinds: ['sessions'] }).removed.kept_outputs).toBe(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('purges all session records and their derived signals, and the spool; refuses nonsense', () => {
    appendSpool(sys.home, { ts: '2026-11-18T00:00:00.000Z', sid: 's2', host: 'claude-code', ev: 'prompt' });
    const r = purgeHistory(sys, { kinds: ['sessions'] });
    expect(r.removed).toMatchObject({ host_events: 1, host_sessions: 1, signals: 1 });
    expect(r.spoolFiles).toBe(1);
    expect(fileHas('C:\\work\\acme')).toBe(false);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM signals WHERE evidence = 'user-verdict'")!.n).toBe(1);
    expect(() => purgeHistory(sys, { kinds: [] })).toThrow(/nothing to purge/);
    expect(() => purgeHistory(sys, { kinds: ['routing'], before: 'yesterday-ish' })).toThrow(/not a date/);
  });

  it('a session purge leaves no session, project or load in the event list, and no session on a verdict', () => {
    appendSpool(sys.home, { ts: '2026-11-18T00:00:00.000Z', sid: 'sid-771', host: 'claude-code', ev: 'session-start', project: '/work/acme-771' });
    appendSpool(sys.home, { ts: '2026-11-18T00:00:01.000Z', sid: 'sid-771', host: 'claude-code', ev: 'tool', tool: 'mcp__synaptome__get_capability', subject: 'c.keep' });
    collectHostEvents(sys);
    sys.db.run("UPDATE signals SET session_id = 'sid-771' WHERE evidence = 'user-verdict'");
    const r = purgeHistory(sys, { kinds: ['sessions'] });
    expect(r.removed.events).toBe(2);
    expect(fileHas('sid-771')).toBe(false);
    expect(fileHas('acme-771')).toBe(false);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM signals WHERE evidence = 'user-verdict'")!.n).toBe(1);
  });

  it('says so when another program keeps the deleted text in the log file, and a second purge finishes the job', () => {
    const reader = new DatabaseSync(sys.paths.db);
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM route_decisions').get();
    sys.db.raw.exec('PRAGMA busy_timeout=50');
    expect(purgeHistory(sys, { kinds: ['routing'] }).overwritten).toBe(false);
    reader.exec('COMMIT');
    reader.close();
    expect(purgeHistory(sys, { kinds: ['routing'] }).overwritten).toBe(true);
    expect(fileHas('ACME-OLD-7731')).toBe(false);
  });

  it('a routing purge also removes the tasks quoted in forge briefs, keeps the rest of the brief, and names unfinished runs', () => {
    const brief = path.join(sys.paths.forge, 'f-1', 'BRIEF.md');
    fs.mkdirSync(path.dirname(brief), { recursive: true });
    fs.writeFileSync(brief, `# Forge brief: x\n\n## Tasks that hit this gap\n- ${SECRET_OLD}\n- (urgent) ACME-9\n- ${SECRET_NEW}\n\n## Existing alternatives found (check these before writing anything new)\n- none\n`);
    expect(purgeHistory(sys, { kinds: ['routing'], before: '2026-11-01' }).briefs).toBe(1);
    const kept = fs.readFileSync(brief, 'utf8');
    expect(kept).not.toMatch(/ACME-OLD|ACME-9/);
    expect(kept).toContain(SECRET_NEW);
    purgeHistory(sys, { kinds: ['routing'] });
    expect(fs.readFileSync(brief, 'utf8')).toBe('# Forge brief: x\n\n## Tasks that hit this gap\n- (removed with the routing history)\n\n## Existing alternatives found (check these before writing anything new)\n- none\n');
    sys.db.run("INSERT INTO workflow_runs (id, workflow_id, definition, status, inputs, created_at, updated_at) VALUES ('r1','w','{}','waiting','{}','2026-01-01','2026-01-01')");
    expect(purgeHistory(sys, { kinds: ['workflows'] })).toMatchObject({ unfinishedRuns: 1, removed: { workflow_runs: 0 } });
  });

  it('removing backups also removes exports of migrated rows', () => {
    const file = path.join(sys.paths.backups, 'post-migration-delta-1.json');
    fs.writeFileSync(file, SECRET_OLD);
    expect(privacyReport(sys).backups.files).toBe(1);
    expect(purgeHistory(sys, { kinds: ['routing'], backups: true }).backups).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('a purge takes what was named and nothing else', () => {
  const rows = () => Object.fromEntries(['route_decisions', 'activations', 'host_sessions', 'host_events'].map((t) => [t, sys.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n]));
  const spooled = () => fs.readdirSync(spoolDir(sys.home)).length;
  beforeEach(() => {
    for (const at of ['2026-10-01T00:00:00.000Z', '2026-11-17T00:00:00.000Z']) sys.db.run("INSERT INTO activations (capability_id, host, served_at) VALUES ('c.keep', 'codex', ?)", at);
    appendSpool(sys.home, { ts: '2026-10-02T00:00:00.000Z', sid: 's2', host: 'codex', ev: 'prompt' });
    appendSpool(sys.home, { ts: '2026-11-18T00:00:00.000Z', sid: 's3', host: 'codex', ev: 'prompt' });
  });

  it('routed tasks go with what was served for them, and the sessions stay', () => {
    const before = rows();
    const files = spooled();
    expect(purgeHistory(sys, { kinds: ['routing'], before: '2026-11-01' }).removed).toMatchObject({ activations: 1, route_decisions: 1 });
    expect(rows()).toEqual({ ...before, route_decisions: 1, activations: 1 });
    expect(purgeHistory(sys, { kinds: ['routing'] })).toMatchObject({ spoolFiles: 0 });
    expect(rows()).toEqual({ ...before, route_decisions: 0, activations: 0 });
    expect(spooled()).toBe(files);
  });

  it('sessions before a day go, also those not collected yet, and the later ones are kept', () => {
    expect(purgeHistory(sys, { kinds: ['sessions'], before: '2026-11-01' }).spoolFiles).toBe(0);
    expect(sys.db.all<{ id: string }>('SELECT id FROM host_sessions ORDER BY id').map((r) => r.id)).toEqual(['s1', 's3']);
    expect(rows()).toMatchObject({ route_decisions: 2, activations: 2 });
  });

  it('all sessions go with the files that were not collected', () => {
    expect(purgeHistory(sys, { kinds: ['sessions'] }).spoolFiles).toBeGreaterThan(0);
    expect(spooled()).toBe(0);
    collectHostEvents(sys);
    expect(rows()).toMatchObject({ host_sessions: 0, host_events: 0, route_decisions: 2, activations: 2 });
  });

  it('the oldest entry is the oldest of all the tables of a kind', () => {
    sys.db.run("UPDATE activations SET served_at = '2026-09-01T00:00:00.000Z' WHERE served_at LIKE '2026-10%'");
    expect(privacyReport(sys).categories.find((c) => c.kind === 'routing')!.oldest).toBe('2026-09-01T00:00:00.000Z');
  });
});
