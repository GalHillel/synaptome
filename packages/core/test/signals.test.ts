import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SpoolRecord, appendSpool, collectHostEvents, deriveSignals, emit, learnedPriors, loadedForDecision, pruneHostEvents, recordVerdict, spoolDir, tempSystem, upsertCapability, writeSnapshot } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
  for (const [id, name] of [['c.vitest', 'vitest-suite'], ['c.react', 'React Patterns'], ['c.sql', 'sql-tuning']]) {
    const snap = writeSnapshot(sys, id, [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: x\n---\nbody`, size: 1 }]);
    upsertCapability(sys, { id, name, description: 'x', kind: 'skill', domain: 'testing', tags: [], entryFile: 'SKILL.md', quality: { total: 90 }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } } as any, { status: 'approved', contentHash: snap.contentHash, snapshotPath: snap.snapshotPath, body: 'body' });
  }
});
afterEach(() => sys.dispose());

let clock = Date.parse('2026-11-18T10:00:00Z');
const spool = (r: Omit<SpoolRecord, 'ts' | 'host'>) => appendSpool(sys.home, { ts: new Date((clock += 1000)).toISOString(), host: 'claude-code', ...r } as SpoolRecord);

describe('collected host events', () => {
  const claimed = (at: number) => {
    fs.mkdirSync(spoolDir(sys.home), { recursive: true });
    const file = path.join(spoolDir(sys.home), `claimed-1-${at}.jsonl`);
    fs.writeFileSync(file, JSON.stringify({ ts: new Date((clock += 1000)).toISOString(), sid: 'c1', host: 'claude-code', ev: 'prompt' }));
    return file;
  };

  it('takes over an abandoned file by the time it was claimed, not by the time of its last line', () => {
    claimed(Date.now() - 120_000);
    const running = claimed(Date.now());
    fs.utimesSync(running, new Date(0), new Date(0));
    expect(collectHostEvents(sys)).toEqual({ files: 1, records: 1 });
    expect(fs.existsSync(running)).toBe(true);
  });

  it('counts a file once even when it could not be deleted', () => {
    const file = claimed(Date.now() - 120_000);
    fs.utimesSync(file, new Date(0), new Date(0));
    const rm = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    });
    try {
      collectHostEvents(sys);
    } catch {
    }
    rm.mockRestore();
    expect(collectHostEvents(sys).records).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
    expect(sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM host_events')!.n).toBe(1);
  });

  it('a session that goes on after it ended is open again', () => {
    spool({ sid: 's9', ev: 'session-start' });
    spool({ sid: 's9', ev: 'session-end', reason: 'exit' });
    collectHostEvents(sys);
    expect(sys.db.get('SELECT end_reason r FROM host_sessions')).toEqual({ r: 'exit' });
    spool({ sid: 's9', ev: 'prompt' });
    collectHostEvents(sys);
    expect(sys.db.get('SELECT ended_at e, end_reason r FROM host_sessions')).toEqual({ e: null, r: null });
  });

  it('a load of a name two capabilities share counts for the one offered in that session, else for the approved one, else for none', () => {
    upsertCapability(sys, { id: 'z.vitest', name: 'Vitest Suite', description: 'x', kind: 'skill' }, { status: 'registered' });
    const load = (sid: string) => spool({ sid, ev: 'tool', tool: 'Skill', subject: 'syn-vitest-suite' });
    spool({ sid: 'a', ev: 'prompt', decision: 1, offered: ['z.vitest'] });
    load('a');
    load('b');
    collectHostEvents(sys);
    const loads = () => sys.db.all<{ s: string; c: string }>("SELECT session_id s, capability_id c FROM signals WHERE kind = 'loaded' ORDER BY id").map((r) => [r.s, r.c]);
    expect(loads()).toEqual([['a', 'z.vitest'], ['b', 'c.vitest']]);
    upsertCapability(sys, { id: 'z.vitest', name: 'Vitest Suite', description: 'x', kind: 'skill' }, { status: 'approved' });
    load('c');
    collectHostEvents(sys);
    expect(loads()).toHaveLength(2);
  });

  it('a large backlog is learned from in one go', () => {
    sys.db.tx(() => {
      for (let i = 0; i < 5200; i++) sys.db.run("INSERT INTO host_events (session_id, ts, event, tool, subject, provenance) VALUES ('s','2026-11-18T10:00:00Z','tool','mcp__synaptome__get_capability','c.react','OBSERVED')");
    });
    expect(deriveSignals(sys)).toEqual({ events: 5200, added: 5200 });
  });
});

describe('learning signals (M10)', () => {
  it('derives offers and loads from observed host events only, idempotently', () => {
    spool({ sid: 's1', ev: 'prompt', decision: 7, offered: ['c.vitest', 'c.sql'], tokens: 300 });
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'syn-vitest-suite' });
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'pdf' });
    spool({ sid: 's1', ev: 'tool', tool: 'mcp__synaptome__get_capability', subject: 'c.react' });
    spool({ sid: 's1', ev: 'tool-failed', tool: 'mcp__synaptome__get_capability', subject: 'c.react' });
    spool({ sid: 's1', ev: 'tool', tool: 'Bash' });
    collectHostEvents(sys);
    const rows = sys.db.all<any>('SELECT capability_id, kind, evidence, decision_id FROM signals ORDER BY id');
    expect(rows.map((r) => [r.capability_id, r.kind])).toEqual([['c.vitest', 'offered'], ['c.sql', 'offered'], ['c.vitest', 'loaded'], ['c.react', 'loaded'], ['c.react', 'load-failed']]);
    expect(new Set(rows.map((r) => r.evidence))).toEqual(new Set(['host-event']));
    expect(rows[0].decision_id).toBe(7);
    expect(deriveSignals(sys).added).toBe(0);
    sys.db.run('DELETE FROM signal_cursor');
    expect(deriveSignals(sys)).toMatchObject({ events: 6, added: 0 });
  });

  it('a verdict credits nothing whose loading failed, unless a later try worked', () => {
    const react = (ev: 'tool' | 'tool-failed') => spool({ sid: 's1', ev, tool: 'Skill', subject: 'syn-react-patterns' });
    spool({ sid: 's1', ev: 'prompt', decision: 1, offered: ['c.react'] });
    react('tool');
    react('tool-failed');
    expect(recordVerdict(sys, { decisionId: 1, verdict: 'bad', evidence: 'user-verdict' }).capabilityIds).toEqual([]);
    react('tool');
    expect(loadedForDecision(sys, 1).capabilityIds).toEqual(['c.react']);
  });

  it('old session records leave the event log as well', () => {
    const old = new Date(Date.now() - 90 * 864e5).toISOString();
    appendSpool(sys.home, { sid: 'old', ev: 'session-start', ts: old, project: 'C:/work/secret' } as SpoolRecord);
    spool({ sid: 's1', ev: 'session-start' });
    collectHostEvents(sys);
    emit(sys.db, 'approval.decided', 'c.react', {});
    sys.db.run("UPDATE events SET ts = ? WHERE subject IN ('old', 'c.react')", old);
    pruneHostEvents(sys, 30);
    expect(sys.db.all<{ subject: string }>("SELECT subject FROM events WHERE type LIKE 'host.session%' OR type LIKE 'approval.%' ORDER BY id").map((e) => e.subject)).toEqual(['s1', 'c.react']);
  });

  it("attributes a decision's verdict only to what was loaded after that offer and before the next prompt", () => {
    spool({ sid: 's1', ev: 'prompt', decision: 1, offered: ['c.vitest', 'c.sql'] });
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'syn-vitest-suite' });
    spool({ sid: 's1', ev: 'prompt', decision: 2, offered: ['c.react'] });
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'syn-react-patterns' });
    spool({ sid: 's2', ev: 'prompt', decision: 3, offered: ['c.sql'] });
    collectHostEvents(sys);
    expect(loadedForDecision(sys, 1).capabilityIds).toEqual(['c.vitest']);
    expect(loadedForDecision(sys, 2).capabilityIds).toEqual(['c.react']);
    expect(recordVerdict(sys, { decisionId: 3, verdict: 'bad', evidence: 'user-verdict' })).toEqual({ capabilityIds: [], note: 'nothing was loaded for this decision; the verdict credits no capability' });
    expect(recordVerdict(sys, { decisionId: 1, verdict: 'good', evidence: 'test-result' }).capabilityIds).toEqual(['c.vitest']);
    expect(learnedPriors(sys).has('c.sql')).toBe(false);
  });

  it('credits what an agent without observed events was served for a decision', () => {
    sys.db.run("INSERT INTO route_decisions (id, task, origin, strategy, analysis, selected, excluded, gaps, created_at) VALUES (7, 't', 'mcp', 's', '{}', '[]', '[]', '[]', ?)", new Date(clock).toISOString());
    sys.db.run("INSERT INTO activations (decision_id, capability_id, host, served_at) VALUES (7, 'c.react', 'codex', ?), (7, 'c.react', 'codex', ?), (NULL, 'c.sql', 'codex', ?)", ...Array(3).fill(new Date(clock).toISOString()));
    expect(recordVerdict(sys, { decisionId: 7, verdict: 'good', evidence: 'user-verdict' }).capabilityIds).toEqual(['c.react']);
    expect([...learnedPriors(sys).keys()]).toEqual(['c.react']);
  });

  it('credits a load that is still waiting to be collected', () => {
    spool({ sid: 's9', ev: 'prompt', decision: 9, offered: ['c.sql'] });
    spool({ sid: 's9', ev: 'tool', tool: 'Skill', subject: 'syn-sql-tuning' });
    expect(recordVerdict(sys, { decisionId: 9, verdict: 'good', evidence: 'user-verdict' }).capabilityIds).toEqual(['c.sql']);
  });

  it('refuses a verdict on a decision that never was', () => {
    expect(() => recordVerdict(sys, { decisionId: 4242, verdict: 'good', evidence: 'user-verdict' })).toThrow('unknown decision 4242');
    expect(sys.db.get("SELECT 1 FROM events WHERE type = 'signal.verdict'")).toBeUndefined();
  });

  it('is bounded, damped while thin, and has no entry without verdicts', () => {
    spool({ sid: 's1', ev: 'prompt', decision: 1, offered: ['c.sql'] });
    collectHostEvents(sys);
    expect(learnedPriors(sys).size).toBe(0);
    recordVerdict(sys, { capabilityId: 'c.vitest', verdict: 'good', evidence: 'user-verdict' });
    const one = learnedPriors(sys).get('c.vitest')!;
    expect(one.adjust).toBeCloseTo(((2 / 3 - 0.5) * 0.08) / 2, 4);
    for (let i = 0; i < 40; i++) recordVerdict(sys, { capabilityId: 'c.vitest', verdict: 'good', evidence: 'user-verdict' });
    for (let i = 0; i < 40; i++) recordVerdict(sys, { capabilityId: 'c.react', verdict: 'bad', evidence: 'test-result' });
    const p = learnedPriors(sys);
    expect(p.get('c.vitest')!.adjust).toBeLessThanOrEqual(0.04);
    expect(p.get('c.react')!.adjust).toBeGreaterThanOrEqual(-0.04);
    expect(p.get('c.react')!.confidencePenalty).toBe(0.05);
    expect(p.get('c.react')!.reason).toMatch(/from 0 good and 40 bad \(user verdicts and test results; offered 0, loaded 0\)/);
    expect(() => recordVerdict(sys, { capabilityId: 'c.nope', verdict: 'good', evidence: 'user-verdict' })).toThrow(/unknown capability/);
  });
});
