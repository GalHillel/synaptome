import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordVerdict, tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { compareCapabilities, overlappingPairs, routeTask, supersede } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
  sys.db.run("INSERT INTO sources (id, kind, title, official, enabled, created_at) VALUES ('reg','registry','reg',0,1,'2026-01-01')");
});
afterEach(() => sys.dispose());

const seed = (id: string, name: string, description: string, o: { domain?: string; trust?: string; tier?: string; quality?: number; status?: string; upstream?: string } = {}) => {
  const files = [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: ${description}\n---\nbody`, size: 1 }];
  const snap = writeSnapshot(sys, id, files);
  upsertCapability(sys, { id, name, description, kind: 'skill', domain: o.domain ?? 'testing', tags: [], entryFile: 'SKILL.md', quality: { total: o.quality ?? 80 }, security: { tier: o.tier ?? 'A', trust: o.trust ?? 'REVIEWED_COMMUNITY' } } as any, { status: (o.status ?? 'approved') as any, contentHash: snap.contentHash, snapshotPath: snap.snapshotPath, body: 'body' });
  if (o.upstream) {
    sys.db.run('INSERT INTO candidates (id, source_id, external_id, kind, name, description, state, rank, rank_reasons, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', `cand-${id}`, 'reg', id, 'skill', name, description, 'acquired', 0, '[]', '2026-01-01', '2026-01-01');
    sys.db.run('UPDATE candidates SET upstream_status = ? WHERE id = ?', o.upstream, `cand-${id}`);
    sys.db.run('UPDATE capabilities SET candidate_id = ? WHERE id = ?', `cand-${id}`, id);
  }
};
const VITEST = 'Write fast unit tests with vitest, mocks, snapshots and coverage reports for TypeScript projects';

describe('overlapping capabilities (M10)', () => {
  it('finds pairs with the same purpose in a domain, or the same name anywhere; leaves out blocked ones and different purposes', () => {
    seed('pub-a.vitest', 'vitest-testing', VITEST);
    seed('pub-b.vitest', 'vitest-unit-tests', 'Write fast unit tests with vitest: mocks, snapshots and coverage reports in TypeScript');
    seed('pub-c.vitest', 'vitest-blocked', VITEST, { status: 'blocked' });
    seed('pub-a.sql', 'sql-tuning', 'Tune slow SQL queries with indexes and query plans', { domain: 'database' });
    seed('pub-z.sql', 'SQL Tuning', 'Index advice for PostgreSQL', { domain: 'database' });
    seed('pub-d.react', 'react-patterns', 'React component patterns and hooks', { domain: 'frontend' });
    const pairs = overlappingPairs(sys);
    expect(pairs.map((p) => [p.a, p.b, p.sameName])).toEqual([
      ['pub-a.sql', 'pub-z.sql', true],
      ['pub-a.vitest', 'pub-b.vitest', false],
    ]);
    expect(pairs[1].similarity).toBeGreaterThanOrEqual(0.5);
  });
});

describe('comparison and supersede suggestions (M10)', () => {
  it('suggests replacement only when one side is better and worse on nothing; quality alone never decides', () => {
    seed('a.vitest', 'vitest', VITEST, { trust: 'OFFICIAL_VERIFIED' });
    seed('b.vitest', 'vitest', VITEST, { trust: 'UNKNOWN', quality: 99 });
    const c = compareCapabilities(sys, 'b.vitest', 'a.vitest');
    expect(c.suggestion).toEqual({ supersede: 'b.vitest', by: 'a.vitest', reasons: ['trust OFFICIAL_VERIFIED over UNKNOWN'], command: 'synaptome supersede b.vitest --by a.vitest' });
    expect(c.differences).toEqual(expect.arrayContaining(['trust: OFFICIAL_VERIFIED / UNKNOWN', 'quality: 80 / 99']));
    seed('c.vitest', 'vitest', VITEST, { trust: 'OFFICIAL_VERIFIED', tier: 'B' });
    seed('d.vitest', 'vitest', VITEST, { trust: 'UNKNOWN', tier: 'A' });
    expect(compareCapabilities(sys, 'c.vitest', 'd.vitest').suggestion).toBeNull();
    seed('e.vitest', 'vitest', VITEST, { quality: 95 });
    seed('f.vitest', 'vitest', VITEST, { quality: 40 });
    expect(compareCapabilities(sys, 'e.vitest', 'f.vitest')).toMatchObject({ suggestion: null, note: expect.stringMatching(/quality scores and context size alone do not decide/) });
    expect(sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM comparisons')!.n).toBe(3);
  });

  it('uses upstream status and verdicts from people or checks; a same-name pair with different descriptions gets no suggestion', () => {
    seed('a.gone', 'vitest', VITEST, { upstream: 'deprecated' });
    seed('b.live', 'vitest', VITEST, { upstream: 'active' });
    expect(compareCapabilities(sys, 'a.gone', 'b.live').suggestion).toMatchObject({ supersede: 'a.gone', by: 'b.live', reasons: ['a.gone is deprecated upstream'] });
    seed('g.good', 'vitest', VITEST);
    seed('h.bad', 'vitest', VITEST);
    for (let i = 0; i < 4; i++) recordVerdict(sys, { capabilityId: 'g.good', verdict: 'good', evidence: 'user-verdict' });
    for (let i = 0; i < 4; i++) recordVerdict(sys, { capabilityId: 'h.bad', verdict: 'bad', evidence: 'test-result' });
    expect(compareCapabilities(sys, 'g.good', 'h.bad').suggestion).toMatchObject({ supersede: 'h.bad', by: 'g.good', reasons: ['verdicts 4/4 good against 0/4'] });
    seed('l.cosmos-py', 'azure-cosmos-py', 'Azure Cosmos DB SDK: containers, items, queries and partition keys', { tier: 'B' });
    seed('l.cosmos-rust', 'azure-cosmos-rust', 'Azure Cosmos DB SDK: containers, items, queries and partition keys', { tier: 'A' });
    expect(compareCapabilities(sys, 'l.cosmos-py', 'l.cosmos-rust')).toMatchObject({ suggestion: null, note: 'variants for different languages (python / rust): they complement each other; both stay' });
    expect(overlappingPairs(sys).some((p) => p.a === 'l.cosmos-py' && p.b === 'l.cosmos-rust')).toBe(false);
    seed('x.brain', 'brainstorming', 'Explore ideas with structured questions before building', { trust: 'OFFICIAL_VERIFIED' });
    seed('y.brain', 'brainstorming', 'Generate marketing slogans for product launches', { trust: 'UNKNOWN' });
    expect(compareCapabilities(sys, 'x.brain', 'y.brain')).toMatchObject({ sameName: true, suggestion: null, note: expect.stringMatching(/possibly different skills/) });
  });

  it('applies only when a person supersedes: the old one leaves routing, kept on record', () => {
    seed('a.vitest', 'vitest-old', VITEST);
    seed('b.vitest', 'vitest-new', VITEST);
    seed('z.blocked', 'vitest-blocked', VITEST, { status: 'blocked' });
    compareCapabilities(sys, 'a.vitest', 'b.vitest');
    expect(sys.db.get<{ status: string }>("SELECT status FROM capabilities WHERE id = 'a.vitest'")!.status).toBe('approved');
    expect(() => supersede(sys, 'a.vitest', 'z.blocked')).toThrow(/z\.blocked is blocked; approve it before/);
    expect(() => supersede(sys, 'a.vitest', 'a.vitest')).toThrow(/itself/);
    expect(supersede(sys, 'a.vitest', 'b.vitest')).toMatchObject({ from: 'approved', to: 'deprecated', reason: 'superseded by b.vitest' });
    const picked = routeTask(sys, 'write vitest unit tests with mocks and snapshots for this TypeScript project').selected.map((s) => s.capabilityId);
    expect(picked).not.toContain('a.vitest');
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM events WHERE type = 'capability.superseded' AND subject = 'a.vitest'")!.n).toBe(1);
  });

  it('refuses a replacement that is not approved, so the task keeps its skill', () => {
    seed('a.vitest', 'vitest-old', VITEST);
    seed('n.vitest', 'vitest-new', VITEST, { status: 'registered' });
    expect(() => supersede(sys, 'a.vitest', 'n.vitest')).toThrow(/n\.vitest is registered; approve it before/);
    expect(routeTask(sys, 'write vitest unit tests with mocks and snapshots for this TypeScript project').selected.map((s) => s.capabilityId)).toEqual(['a.vitest']);
  });

  it('counts passed evaluations by their result, and blocked ones apart', () => {
    seed('a.vitest', 'vitest', VITEST);
    seed('b.vitest', 'vitest', VITEST);
    const run = (status: string, summary: object) => sys.db.run('INSERT INTO eval_runs (subject_id, suite, status, runner, summary, results, created_at) VALUES (?,?,?,?,?,?,?)', 'a.vitest', 's', status, 'r', JSON.stringify(summary), '[]', '2026-01-01');
    run('completed', { passed: 3, total: 3 });
    run('completed', { passed: 2, total: 3 });
    run('completed', { positiveRate: 1, negativeRate: 1 });
    run('completed', { lift: 0.4 });
    run('blocked', {});
    expect(compareCapabilities(sys, 'a.vitest', 'b.vitest').a.evaluations).toMatchObject({ runs: 5, passed: 3, blocked: 1 });
  });

  it('names in other scripts are compared by their letters', () => {
    seed('a.he', 'בדיקות', 'Playwright browser tests');
    seed('b.he', 'חשבוניות', 'Invoice totals from PDF files');
    expect(compareCapabilities(sys, 'a.he', 'b.he').sameName).toBe(false);
  });
});
