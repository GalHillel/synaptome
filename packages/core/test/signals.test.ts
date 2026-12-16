import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type SpoolRecord, appendSpool, collectHostEvents, deriveSignals, learnedPriors, loadedForDecision, recordVerdict, tempSystem, upsertCapability, writeSnapshot } from '../src/index';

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

describe('learning signals (M10)', () => {
  it('derives offers and loads from observed host events only, idempotently', () => {
    spool({ sid: 's1', ev: 'prompt', decision: 7, offered: ['c.vitest', 'c.sql'], tokens: 300 });
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'syn-vitest-suite' }); // a placed project skill
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'pdf' }); // someone else's skill: not a capability
    spool({ sid: 's1', ev: 'tool', tool: 'mcp__synaptome__get_capability', subject: 'c.react' });
    spool({ sid: 's1', ev: 'tool-failed', tool: 'mcp__synaptome__get_capability', subject: 'c.react' });
    spool({ sid: 's1', ev: 'tool', tool: 'Bash' });
    collectHostEvents(sys); // derives as it stores
    const rows = sys.db.all<any>('SELECT capability_id, kind, evidence, decision_id FROM signals ORDER BY id');
    expect(rows.map((r) => [r.capability_id, r.kind])).toEqual([['c.vitest', 'offered'], ['c.sql', 'offered'], ['c.vitest', 'loaded'], ['c.react', 'loaded'], ['c.react', 'load-failed']]);
    expect(new Set(rows.map((r) => r.evidence))).toEqual(new Set(['host-event']));
    expect(rows[0].decision_id).toBe(7);
    // Running again adds nothing; resetting the cursor re-reads but the refs keep it idempotent.
    expect(deriveSignals(sys).added).toBe(0);
    sys.db.run('DELETE FROM signal_cursor');
    expect(deriveSignals(sys)).toMatchObject({ events: 6, added: 0 });
  });

  it("attributes a decision's verdict only to what was loaded after that offer and before the next prompt", () => {
    spool({ sid: 's1', ev: 'prompt', decision: 1, offered: ['c.vitest', 'c.sql'] });
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'syn-vitest-suite' });
    spool({ sid: 's1', ev: 'prompt', decision: 2, offered: ['c.react'] });
    spool({ sid: 's1', ev: 'tool', tool: 'Skill', subject: 'syn-react-patterns' });
    spool({ sid: 's2', ev: 'prompt', decision: 3, offered: ['c.sql'] }); // offered, never loaded
    collectHostEvents(sys);
    expect(loadedForDecision(sys, 1).capabilityIds).toEqual(['c.vitest']);
    expect(loadedForDecision(sys, 2).capabilityIds).toEqual(['c.react']);
    expect(recordVerdict(sys, { decisionId: 3, verdict: 'bad', evidence: 'user-verdict' })).toEqual({ capabilityIds: [], note: 'nothing was loaded for this decision; the verdict credits no capability' });
    expect(recordVerdict(sys, { decisionId: 1, verdict: 'good', evidence: 'test-result' }).capabilityIds).toEqual(['c.vitest']);
    expect(learnedPriors(sys).has('c.sql')).toBe(false); // offered twice, never loaded, no verdict: no penalty
  });

  it('is bounded, damped while thin, and has no entry without verdicts', () => {
    spool({ sid: 's1', ev: 'prompt', decision: 1, offered: ['c.sql'] });
    collectHostEvents(sys);
    expect(learnedPriors(sys).size).toBe(0);
    recordVerdict(sys, { capabilityId: 'c.vitest', verdict: 'good', evidence: 'user-verdict' });
    const one = learnedPriors(sys).get('c.vitest')!;
    expect(one.adjust).toBeCloseTo(((2 / 3 - 0.5) * 0.08) / 2, 4); // one verdict moves it by half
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
