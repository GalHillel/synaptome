import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ftsQuery, learnedPriors, listCapabilities, tempSystem, upsertCapability } from '../src/index';

const WORDS = ['release', 'notes', 'changelog', 'docker', 'kubernetes', 'terraform', 'react', 'hooks', 'testing', 'playwright', 'pytest', 'postgres', 'migration', 'index', 'query', 'cache', 'redis', 'oauth', 'jwt', 'webhook', 'stripe', 'invoice', 'pdf', 'excel', 'chart', 'report', 'audit', 'threat', 'model', 'review', 'refactor', 'lint', 'format', 'schema', 'api', 'graphql', 'grpc', 'queue', 'kafka', 'spark', 'notebook', 'pandas', 'figma', 'tokens', 'accessibility', 'i18n', 'seo', 'copy', 'email', 'status', 'update', 'leadership', 'incident', 'runbook', 'on-call', 'metrics', 'tracing', 'logging', 'alerts', 'budget', 'forecast', 'contract', 'privacy'];
const DOMAINS = ['docs', 'testing', 'devops', 'security', 'data', 'frontend', 'backend', 'design'];
let sys: ReturnType<typeof tempSystem>;
beforeAll(() => {
  sys = tempSystem();
  let s = 10000;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  sys.db.tx(() => {
    for (let i = 0; i < 10000; i++) {
      const w = Array.from({ length: 2 + Math.floor(r() * 2) }, () => pick(WORDS));
      const name = `${w.join('-')}-${i}`;
      upsertCapability(sys, { id: `perf.${name}`, name, description: `${w.join(' ')}: ${Array.from({ length: 10 }, () => pick(WORDS)).join(' ')} work`, kind: 'skill', domain: pick(DOMAINS), tags: w, entryFile: 'SKILL.md', quality: { total: 50 + Math.floor(r() * 50) }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } } as any, { status: r() < 0.5 ? 'approved' : 'registered' });
    }
  });
}, 120_000);
afterAll(() => sys.dispose());

const p95 = (fn: (i: number) => unknown, n = 40) => {
  for (let i = 0; i < 5; i++) fn(i);
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = performance.now();
    fn(i);
    t.push(performance.now() - a);
  }
  return t.sort((a, b) => a - b)[Math.floor(n * 0.95)];
};

describe('registry at 10k capabilities (M12)', () => {
  it('a plain search answered by the full-text index returns exactly what the joined query returns', () => {
    for (const word of ['release', 'kafka', 'on-call', 'privacy analytics']) {
      const fast = listCapabilities(sys, { q: word, limit: 200 });
      const q = ftsQuery(word);
      const total = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM capabilities_fts f JOIN capabilities c ON c.id = f.id WHERE capabilities_fts MATCH ?', q)!.n;
      const ids = sys.db.all<{ id: string }>('SELECT c.id FROM capabilities_fts f JOIN capabilities c ON c.id = f.id WHERE capabilities_fts MATCH ? ORDER BY -bm25(capabilities_fts, 0.0, 8.0, 4.0, 6.0, 1.0) DESC LIMIT 200', q).map((r) => r.id);
      expect(fast.total).toBe(total);
      expect(fast.items.map((c) => c.id)).toEqual(ids);
    }
    const filtered = listCapabilities(sys, { q: 'release', status: 'approved', limit: 500 });
    expect(filtered.items.every((c) => c.status === 'approved')).toBe(true);
    expect(filtered.total).toBeLessThan(listCapabilities(sys, { q: 'release' }).total);
  });

  it('meets the plan targets: one-word search and the first page p95 <= 50 ms', () => {
    const search = p95((i) => listCapabilities(sys, { q: WORDS[(i * 7) % WORDS.length], limit: 200 }));
    const first = p95(() => listCapabilities(sys, { limit: 200 }));
    const filtered = p95((i) => listCapabilities(sys, { q: WORDS[(i * 5) % WORDS.length], status: 'approved', limit: 200 }));
    expect.soft(search, `search p95 ${search.toFixed(1)} ms`).toBeLessThanOrEqual(50);
    expect.soft(first, `first page p95 ${first.toFixed(1)} ms`).toBeLessThanOrEqual(50);
    expect.soft(filtered, `filtered search p95 ${filtered.toFixed(1)} ms`).toBeLessThanOrEqual(150);
    console.info(`[scale 10k] search p95 ${search.toFixed(1)} ms; first page p95 ${first.toFixed(1)} ms; filtered search p95 ${filtered.toFixed(1)} ms`);
  });
});

it('learns from a few verdicts among 200,000 observed offers within 25 ms', () => {
  const at = new Date().toISOString();
  sys.db.tx(() => {
    for (let i = 0; i < 200_000; i++) sys.db.run("INSERT INTO signals (capability_id, kind, evidence, ref, ts) VALUES (?, 'offered', 'host-event', ?, ?)", `perf.${i % 900}`, `offer:${i}`, at);
    for (let i = 0; i < 20; i++) sys.db.run("INSERT INTO signals (capability_id, kind, evidence, ref, ts) VALUES (?, 'good', 'user-verdict', ?, ?)", `perf.${i}`, `verdict:${i}`, at);
  });
  expect(learnedPriors(sys).size).toBe(20);
  expect(learnedPriors(sys).get('perf.3')).toMatchObject({ offered: 223, good: 1, bad: 0 });
  expect(p95(() => learnedPriors(sys))).toBeLessThan(25);
});
