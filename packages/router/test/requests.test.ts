import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { estimateTokens, tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { classifyIntent, evidenceStrategy, listGaps, near, nearMatches, recordOutcome, renderHostContext, routeTask } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

function skill(id: string, name: string, description: string, o: { domain?: string; tags?: string[]; exclusion?: string[] } = {}) {
  const content = `---\nname: ${name}\ndescription: ${description}\n---\nbody`;
  upsertCapability(sys, { id, name, description, kind: 'skill', domain: o.domain ?? 'backend', tags: o.tags ?? [], exclusion: o.exclusion ?? [], entryFile: 'SKILL.md' } as any, { status: 'approved', ...writeSnapshot(sys, id, [{ path: 'SKILL.md', content, size: content.length }]), body: 'body' });
}
const pick = (task: string) => evidenceStrategy(sys).route(task).selected.map((s) => s.capabilityId);

describe('which requests count as work', () => {
  it.each([
    'Great, now write Playwright tests for the checkout flow',
    'Export the sales data to an xlsx spreadsheet with formulas',
    'Move the settings page to Vue 3 composition API',
    'Install and configure Terraform for the staging account',
    '为结账流程编写Playwright端到端测试',
    'チェックアウトのPlaywrightエンドツーエンドテストを書いてください',
  ])('%s', (task) => {
    expect(classifyIntent(task).kind).toBe('substantive');
  });

  it.each(['great, thanks', 'ok, run it', 'move the pdf to the downloads folder', 'export the logs'])('not work: %s', (task) => {
    expect(classifyIntent(task).kind).not.toBe('substantive');
  });
});

describe('requests that mix languages', () => {
  it('selects the skill of a technology named inside a request in another script', () => {
    skill('t.playwright', 'playwright-e2e', 'Write Playwright end-to-end browser tests', { domain: 'testing', tags: ['playwright', 'e2e'] });
    expect(pick('תכתוב לי בדיקות Playwright לתהליך ה-checkout באתר')).toEqual(['t.playwright']);
    expect(pick('为结账流程编写Playwright端到端测试')).toEqual(['t.playwright']);
  });
});

describe('words that only look like a match', () => {
  it('a condition matches whole words', () => {
    skill('t.api', 'rest-api-design', 'Design REST API resources, pagination and errors', { tags: ['rest', 'api'], exclusion: ['never: ui'] });
    expect(pick('Build a REST API with pagination for the product catalogue')).toEqual(['t.api']);
    expect(pick('Build a REST API with pagination for the ui of the catalogue')).toEqual([]);
  });

  it('the verb "go" is not the Go language, and "Go" still is', () => {
    skill('t.go', 'go-concurrency', 'Goroutines, channels and context cancellation in Go services', { tags: ['go', 'channels', 'context'] });
    expect(pick('Before we go live, review the marketing channels and the context of the campaign')).toEqual([]);
    expect(pick('Write a Go service that closes its channels when the context is cancelled')).toEqual(['t.go']);
  });

  it.each([['express', 'expression'], ['react', 'reaction'], ['swift', 'swiftly'], ['dart', 'darts']])('%s is not %s', (a, b) => {
    expect(near(a, b)).toBe(false);
  });
});

describe('the same registry gives the same answer', () => {
  it('equal scores are ordered by id, not by the order of insertion', () => {
    const text = 'Extract totals from invoice PDF files into tables';
    skill('b.twin', 'invoice-reader', text, { tags: ['invoice', 'pdf'] });
    skill('a.twin', 'invoice-reader', text, { tags: ['invoice', 'pdf'] });
    expect(pick('Extract the totals from these invoice PDF files into a table')[0]).toBe('a.twin');
    expect(nearMatches(sys, 'Extract the totals from these invoice PDF files into a table')[0].capabilityId).toBe('a.twin');
  });
});

describe('long prompts', () => {
  it('a very long paste is read at both ends and does not hold up the prompt', () => {
    skill('t.invoice', 'invoice-reader', 'Extract totals from invoice PDF files into tables', { tags: ['invoice', 'pdf'] });
    const paste = Array.from({ length: 40_000 }, (_, i) => `w${i.toString(36)}x`).join(' ');
    const words: string[] = [];
    const get = sys.db.get.bind(sys.db);
    sys.db.get = ((sql: string, ...p: any[]) => (/MATCH/.test(sql) && words.push(String(p[0])), get(sql, ...p))) as typeof sys.db.get;
    evidenceStrategy(sys).route(`Extract the totals from these invoice PDF files into a table\n${paste}`);
    expect(words.length).toBeLessThan(6000);
    sys.db.get = get;
    const request = 'Extract the totals from these invoice PDF files into a table';
    for (const text of [`${request}\n${paste}`, `${paste}\n${request}`]) expect(evidenceStrategy(sys).route(text).selected.map((x) => x.capabilityId), text.slice(0, 20)).toEqual(['t.invoice']);
  });
});

describe('the size of what is added to the conversation', () => {
  it('counts letters of other scripts by how tokenizers treat them, and keeps the budget for them', () => {
    const latin = estimateTokens('a'.repeat(400));
    expect(estimateTokens('ש'.repeat(400))).toBeGreaterThanOrEqual(latin * 2);
    expect(estimateTokens('文'.repeat(400))).toBeGreaterThanOrEqual(latin * 4);
    for (let i = 0; i < 4; i++) skill(`t.he${i}`, `playwright-e2e-${i}`, `Playwright ${'בדיקות דפדפן מקצה לקצה '.repeat(60)}`, { domain: 'testing', tags: ['playwright', 'e2e', 'browser', 'checkout'] });
    const d = routeTask(sys, 'Write Playwright e2e browser tests for the checkout flow');
    expect(d.selected.length).toBeGreaterThan(0);
    expect(estimateTokens(renderHostContext(sys, d).text)).toBeLessThanOrEqual(800);
  });
});

describe('gaps and outcomes', () => {
  const NEED = 'Write a COBOL batch program that reconciles ledger records nightly';

  it('records a need outside the built-in subjects without keeping it for an outside search', () => {
    routeTask(sys, NEED);
    expect(listGaps(sys)).toHaveLength(1);
    expect(listGaps(sys)[0]).toMatchObject({ domain: 'unclassified', status: 'open' });
  });

  it('opens a closed gap again when the need comes back', () => {
    routeTask(sys, NEED);
    sys.db.run("UPDATE gaps SET status = 'closed'");
    routeTask(sys, NEED);
    expect(listGaps(sys)[0]).toMatchObject({ status: 'open', hits: 2 });
  });

  it('refuses an outcome for a decision that does not exist', () => {
    expect(() => recordOutcome(sys, { decisionId: 99_999, outcome: 'success' })).toThrow(/99999/);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM events WHERE type = 'route.outcome'")!.n).toBe(0);
  });
});
