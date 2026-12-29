import { describe, expect, it } from 'vitest';
import { costOf, PRICES_AS_OF, PRICE_LISTS } from '../src/prices';
import { type Call, sumBy } from '../src/index';

const MILLION = 1_000_000;
const used = (some: object) => ({ input: 0, cacheRead: 0, cacheWrite: 0, longWrite: 0, output: 0, ...some });

describe('the cost of a call at the public prices', () => {
  it.each([
    ['claude-opus-5-6', { input: 10_000, cacheRead: 40_000, output: 15_000 }, 0.348],
    ['claude-sonnet-4-5-20250929', { input: MILLION }, 3],
    ['claude-sonnet-4-20250514', { output: MILLION }, 15],
    ['claude-opus-4-6[1m]', { cacheRead: MILLION }, 0.5],
    ['claude-opus-5', { cacheWrite: 2 * MILLION, longWrite: MILLION }, 16.25],
    ['claude-opus-5', { cacheWrite: MILLION, longWrite: null }, 6.25],
    ['gpt-5.3-codex', { input: MILLION, cacheRead: MILLION }, 1.925],
    ['gpt-6.2-sol', { cacheWrite: 100_000, longWrite: null }, 0.25],
  ])('%s %j', (model, tokens, dollars) => {
    expect(costOf(model, used(tokens))).toBeCloseTo(dollars, 9);
  });

  it('is higher for a long request, and only for that request', () => {
    expect(costOf('claude-haiku-5-5', used({ cacheRead: 100_000 }))).toBeCloseTo(0.001, 9);
    expect(costOf('claude-haiku-5-5', used({ cacheRead: 100_000, input: 1 }))).toBeCloseTo(0.005 + 0.5 / MILLION, 9);
    expect(costOf('gpt-6-sol', used({ input: 272_000, output: 1000 }))).toBeCloseTo(0.554, 9);
    expect(costOf('gpt-6-sol', used({ input: 272_001, output: 1000 }))).toBeCloseTo(1.088004 + 0.015, 9);
  });

  it('counts the fast mode, a fixed region and searches', () => {
    expect(costOf('claude-opus-5-6', used({ input: MILLION }), { speed: 'fast' })).toBeCloseTo(8, 9);
    expect(costOf('claude-opus-5-6', used({ input: MILLION }), { inference_geo: 'us' })).toBeCloseTo(4.4, 9);
    expect(costOf('claude-opus-5-6', used({}), { server_tool_use: { web_search_requests: 3 } })).toBeCloseTo(0.03, 9);
  });

  it.each([null, 'claude-opus-9', 'us.anthropic.claude-opus-4-6-v1', 'my-claude-opus-5-6', 'gpt-5.3', 'constructor', 'fable'])('is not known for %s', (model) => {
    expect(costOf(model, used({ input: 5 }))).toBeNull();
  });

  it('comes from lists with an address and a date', () => {
    expect(PRICES_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const address of PRICE_LISTS) expect(new URL(address).protocol).toBe('https:');
  });
});

it('adds up what is known and says how many calls have no price', () => {
  const call = (cost: number | null): Call => ({ host: 'codex', session: 's', project: null, at: '2026-12-01', model: 'm', ...used({ input: 1 }), reasoning: null, helper: false, cost });
  expect(sumBy([call(0.25), call(null), call(0.5)], 'day')).toMatchObject([{ cost: 0.75, unpriced: 1 }]);
});
