import { describe, expect, it } from 'vitest';
import { type Session, analyse, analyseMixed, analyseRoutine, boundary, studentQuantile } from '../../../scripts/proof/analyse';

const TYPES = ['understand', 'fix', 'build', 'operate', 'repeat'];
const planned = Array.from({ length: 60 }, (_, i) => ({ task: `t${i}`, type: TYPES[i % 5] }));
const size = (i: number) => 40_000 + ((i * 7919) % 60) * 1000;

function mixed(change: (s: Session, i: number) => void = () => {}, rounds = 1): Session[] {
  return planned.flatMap((p, i) => (['clean', 'crowded'] as const).flatMap((environment) => [false, true].flatMap((synaptome) => Array.from({ length: rounds }, (_, r) => {
    const s: Session = { ...p, environment, synaptome, round: r + 1, solved: synaptome ? i % 10 !== 0 : i % 2 === 0, turns: synaptome ? 6 : 10, seconds: synaptome ? 60 : 100, total: synaptome ? size(i) * 0.3 : size(i) };
    change(s, i);
    return s;
  }))));
}
const plan = { environment: 'crowded' as const, families: ['sales', 'errors'], versions: 40, sampled: 10 };
const routine = (used = 500, solved = true): Session[] => plan.families.flatMap((type) => Array.from({ length: 50 }, (_, i): Session => ({
  task: `${type}-${i}`, type, environment: 'crowded', synaptome: i < 40, round: i < 40 ? i + 1 : i - 39, solved: i < 40 ? solved : true, turns: 1, seconds: 1, total: i >= 40 ? 50_000 + i : i === 0 ? 40_000 : used,
})));

describe('the analysis of the proof', () => {
  it('uses stricter limits for an early look and the right student values', () => {
    expect([1, 2, 3].map((k) => Number(boundary(k).toFixed(3)))).toEqual([3.471, 2.454, 2.004]);
    expect(studentQuantile(1.96, 9)).toBeCloseTo(2.262, 1);
    expect(studentQuantile(1.96, 59)).toBeCloseTo(2.001, 3);
  });

  it('reports saving and quality of the same sessions', () => {
    const r = analyseMixed(mixed(), planned, 'clean', 1);
    expect(r.saving.value).toBeCloseTo(0.7);
    expect(r.rates).toEqual({ plain: 0.5, with: 0.9 });
    expect(r.solved.value).toBeCloseTo(0.4);
    expect(r).toMatchObject({ savingPasses: true, qualityPasses: true, sessions: 120 });
  });

  it('counts failed sessions in full', () => {
    const r = analyseMixed(mixed((s) => { if (s.synaptome && !s.solved) s.total *= 10; }), planned, 'clean', 1);
    expect(r.saving.value).toBeLessThan(0.5);
    expect(r.savingPasses).toBe(false);
  });

  it('does not accept saving without quality, more turns, more time, or one harmed type', () => {
    const quality = (change: (s: Session, i: number) => void) => analyseMixed(mixed(change), planned, 'clean', 1);
    expect(quality((s, i) => { s.solved = i % 2 === 0; }).qualityPasses).toBe(false);
    expect(quality((s) => { if (s.synaptome) s.turns = 11; }).qualityPasses).toBe(false);
    expect(quality((s) => { if (s.synaptome) s.seconds = 101; }).qualityPasses).toBe(false);
    const harmed = quality((s, i) => { if (s.type === 'fix') s.solved = !s.synaptome || i % 10 === 1; else s.solved = s.synaptome; });
    expect(harmed.solved.low).toBeGreaterThan(0);
    expect(harmed.types.filter((t) => t.harmed).map((t) => t.type)).toEqual(['fix']);
    expect(harmed.qualityPasses).toBe(false);
  });

  it.each([
    ['a missing session', (list: Session[]) => list.slice(1), /1 sessions are missing.*\nt0, clean, without Synaptome, round 1: 0 sessions/s],
    ['a session that was counted twice', (list: Session[]) => [...list, list[0]], /round 1: 2 sessions/],
    ['a session without token counts', (list: Session[]) => list.with(0, { ...list[0], unmetered: 'the agent sent nothing to the model' }), /sent nothing/],
  ])('refuses %s', (_, change, message) => {
    expect(() => analyseMixed(change(mixed()), planned, 'clean', 1)).toThrow(message);
  });

  it('needs all rounds of a look', () => {
    expect(() => analyseMixed(mixed(), planned, 'clean', 2)).toThrow(/round 2/);
    expect(analyseMixed(mixed(undefined, 2), planned, 'clean', 2).sessions).toBe(240);
    expect(() => analyseMixed(mixed(), planned, 'clean', 4)).toThrow(/1 to 3/);
  });

  it('shows how the saving of repeated work grows, with the first run counted', () => {
    const r = analyseRoutine(routine(), plan);
    const saved = r.afterRepeats.map((x) => x.saving);
    expect(r.afterRepeats.map((x) => x.repeats)).toEqual([2, 5, 10, 20, 40]);
    expect(saved).toEqual([...saved].sort((a, b) => a - b));
    expect(saved[0]).toBeCloseTo(1 - 40_500 / 100_089, 3);
    expect(r).toMatchObject({ kind: 'computed', savingPasses: true, qualityPasses: true });
    expect(analyseRoutine(routine(6000), plan).savingPasses).toBe(false);
    expect(analyseRoutine(routine(500, false), plan).qualityPasses).toBe(false);
  });

  it('refuses a routine workload that lacks a family or a version', () => {
    const list = routine();
    expect(() => analyseRoutine(list.filter((s) => s.type === 'sales'), plan)).toThrow(/errors: 0 sessions/);
    expect(() => analyseRoutine(list.slice(1), plan)).toThrow(/sales: 39 sessions/);
    expect(() => analyseRoutine(list, { ...plan, families: ['sales'] })).toThrow(/not part of/);
  });

  it('passes only when every workload and environment passes', () => {
    const all = { mixed: planned, look: 1, routine: [plan] };
    expect(analyse([...mixed(), ...routine()], all)).toMatchObject({ G1: true, G2: true });
    expect(analyse([...mixed((s) => { if (s.environment === 'crowded' && s.synaptome) s.total *= 2; }), ...routine()], all)).toMatchObject({ G1: false, G2: true });
  });
});
