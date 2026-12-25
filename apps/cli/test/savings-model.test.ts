import { describe, expect, it } from 'vitest';
import { LEVELS, gaps, measure, report, saving, withoutModel } from '../../../scripts/savings-model.mjs';

const run = (task: string, arm: string, turns: number, total: number, more = {}) => ({ type: 'fix', task, arm, turns, total, solved: true, ...more });

describe('savings model', () => {
  it('gives the saving of each level from its conditions', () => {
    for (const [level, conditions] of Object.entries(LEVELS)) expect(Math.abs(saving(conditions) * 100 - Number(level))).toBeLessThan(1.1);
    for (const level of ['90', '95', '99'] as const) expect(Math.abs(withoutModel(LEVELS[level] as { p: number; n: number; h: number; s: number }) - LEVELS[level].z)).toBeLessThan(0.02);
  });

  it('agrees with the counted tokens, whatever the mix of runs is', () => {
    const rows = [
      run('a', 'plain', 10, 100_000), run('a', 'with', 4, 12_000),
      run('b', 'plain', 5, 40_000, { family: 'x' }), run('b', 'with', 5, 45_000, { family: 'x' }),
      run('c', 'plain', 5, 60_000, { family: 'x' }), run('c', 'with', 0, 0, { family: 'x', capsule: true }),
    ];
    const m = measure(rows);
    expect(m).toMatchObject({ z: 0.3, t: 9 / 15, p: 0.5, n: 2, h: 1, s: 1 });
    expect(m.measured).toBeCloseTo(1 - 57_000 / 200_000, 10);
    expect(saving(m)).toBeCloseTo(m.measured, 10);
  });

  it('counts a repeat that code solved with one closing turn as work done without the model', () => {
    const rows = [
      run('a', 'plain', 10, 1000, { family: 'x' }), run('a', 'with', 8, 900, { family: 'x' }),
      run('b', 'plain', 10, 1000, { family: 'x' }), run('b', 'with', 1, 40, { family: 'x', capsule: true }),
    ];
    const m = measure(rows);
    expect(m).toMatchObject({ z: 0.48, t: 0.8, h: 1, s: 1 });
    expect(saving(m)).toBeCloseTo(m.measured, 10);
    const failed = measure(rows.map((r) => (r.total === 40 ? { ...r, solved: false } : r)));
    expect(failed).toMatchObject({ z: 0, s: 0 });
    expect(saving(failed)).toBeCloseTo(failed.measured, 10);
  });

  it('counts a recognised repeat that failed or needed the model as not succeeded', () => {
    const rows = ['a', 'b', 'c'].flatMap((task, i) => [run(task, 'plain', 5, 1000, { family: 'x' }), run(task, 'with', i === 2 ? 3 : 0, i === 2 ? 700 : 0, { family: 'x', capsule: i > 0, solved: i !== 1 })]);
    expect(measure(rows)).toMatchObject({ h: 1, s: 0 });
  });

  it('puts the condition that adds the most first and leaves out what is reached', () => {
    const list = gaps({ z: 0, t: 0.4, c: 0.9, p: 0.6, n: 20, h: 0, s: 0.95 }, '90');
    expect(list.map((g) => g.key)).toEqual(['c', 'z', 'h']);
    expect(list[0]).toMatchObject({ now: 0.9, needed: 0.4 });
    expect(list[0].points).toBeCloseTo(20, 6);
    expect(list[2].points).toBeGreaterThan(0);
  });

  it('reports each type apart and refuses runs without a partner', () => {
    const rows = [run('a', 'plain', 2, 300), run('a', 'with', 1, 100), { ...run('b', 'plain', 2, 100), type: 'log' }, { ...run('b', 'with', 2, 100), type: 'log' }];
    expect(report(rows, '75').map((r) => [r.type, r.share, r.measured])).toEqual([['fix', 0.75, 2 / 3], ['log', 0.25, 0]]);
    expect(() => measure([run('a', 'with', 1, 1)])).toThrow('no run without Synaptome for: a');
    expect(() => measure([run('a', 'plain', 1, 1)])).toThrow('no run with Synaptome for: a');
    expect(() => measure([run('a', 'plain', 1, 100), run('b', 'plain', 1, 1000), run('a', 'with', 1, 10), run('a', 'with', 1, 10)])).toThrow('more than one run with Synaptome for: a');
    expect(() => measure([run('a', 'plain', 1, 100), run('a', 'plain', 1, 1000), run('a', 'with', 1, 10)])).toThrow('more than one run without Synaptome for: a');
    expect(() => gaps({ z: 0, t: 1, c: 1 }, '42')).toThrow('no level 42');
  });
});
