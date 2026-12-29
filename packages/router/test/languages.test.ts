import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { estimateTokens, tempSystem, upsertCapability } from '@synaptome/core';
import { ENCODER, encoderFolder, readRequest, smallness } from '@synaptome/language';
import { Encoder } from '@synaptome/language/encoder';
import { BENCH_CAPABILITIES, BENCH_TASKS, LANGUAGE_TASKS, analyzeTask, decideRoute, evidenceStrategy, explain, joinMeaning, joinWords, learnMeaning, rankByMeaning, routeTask, runBenchmark, seedBenchmark, withoutMeaning } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeAll(() => {
  sys = tempSystem();
  seedBenchmark(sys);
});
afterAll(() => sys.dispose());

const route = (task: string) => evidenceStrategy(sys).route(task);
const ids = (task: string) => route(task).selected.map((s) => s.capabilityId);

function offered(task: string): string[] {
  const d = joinWords(sys, route(task));
  return [...d.selected, ...d.near!].map((s) => s.capabilityId);
}

describe('requests in Hebrew, by words alone', () => {
  const tasks = LANGUAGE_TASKS.filter((t) => t.language === 'he');

  it('finds the right skill for the development set and stays silent when none is needed', () => {
    const need = tasks.filter((t) => t.expect.length);
    const found = need.filter((t) => t.expect.flat().some((id) => offered(t.task).includes(id)));
    expect(need.length).toBeGreaterThanOrEqual(38);
    expect(found.length / need.length).toBeGreaterThanOrEqual(0.9);
    expect(tasks.filter((t) => !t.expect.length && offered(t.task).length).map((t) => t.id)).toEqual([]);
  });

  it('keeps the original request in the decision and shows how it was read', () => {
    const task = 'תכתוב בדיקות יחידה למחלקת החשבונית';
    const decision = routeTask(sys, task);
    expect(decision.task).toBe(task);
    expect(decision.analysis.read).toMatch(/^write unit tests/);
    expect(explain(decision)).toContain('Read as: write unit tests');
  });

  it('says that a language was not understood instead of staying silent', () => {
    const decision = route('Напиши модульные тесты для расчёта суммы');
    expect(decision.selected).toEqual([]);
    expect(decision.gaps).toEqual([]);
    expect(explain({ ...decision, id: 1 } as never)).toMatch(/Language not understood: Напиши/);
  });
});

describe.skipIf(!encoderFolder())('requests in eight other languages, with the encoder', () => {
  it('selects or lists the right skill for most of the development set and nothing for the rest', async () => {
    const encoder = await Encoder.open(encoderFolder()!);
    const known = new Map<string, string[]>();
    const tasks = LANGUAGE_TASKS.filter((t) => t.language !== 'he');
    try {
      for (const skill of withoutMeaning(sys, ENCODER, 1000)) await learnMeaning(sys, ENCODER, skill, '', (text) => encoder.encode(text));
      for (const { task } of tasks) {
        const vector = await encoder.encode(task);
        const d = joinMeaning(sys, decideRoute(sys, task), rankByMeaning(sys, ENCODER, vector, analyzeTask(task).terms, 30), { smallness: smallness(ENCODER, task, vector) });
        known.set(task, (smallness(ENCODER, task, vector) ?? 0) > 0 ? [] : [...d.selected, ...(d.near ?? [])].map((s) => s.capabilityId));
      }
    } finally {
      await encoder.close();
    }
    const offered = (task: string) => known.get(task)!;
    const need = tasks.filter((t) => t.expect.length);
    const found = need.filter((t) => t.expect.flat().some((id) => offered(t.task).includes(id)));
    expect(found.length / need.length).toBeGreaterThanOrEqual(0.6);
    expect(tasks.filter((t) => !t.expect.length && offered(t.task).length).map((t) => t.id)).toEqual([]);
  }, 60_000);
});

describe('the labelled English tasks', () => {
  it('are read exactly as written', () => {
    expect(BENCH_TASKS.filter((t) => readRequest(t.task).text !== t.task).map((t) => t.task)).toEqual([]);
  });

  it('keep their scores in a registry full of unapproved and blocked look-alikes', () => {
    const clean = runBenchmark(sys, evidenceStrategy(sys));
    const noisy = tempSystem();
    try {
      seedBenchmark(noisy);
      for (const status of ['registered', 'blocked'])
        for (const cap of BENCH_CAPABILITIES)
          for (let i = 0; i < 5; i++)
            upsertCapability(
              noisy,
              { id: `${status}-${i}.${cap.id}`, name: `${cap.name}-${i}`, description: cap.description, kind: 'skill', domain: cap.domain, tags: cap.tags, entryFile: 'SKILL.md', contextCost: estimateTokens(cap.description), quality: { total: 90 }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } } as never,
              { status, body: cap.description } as never,
            );
      const crowded = runBenchmark(noisy, evidenceStrategy(noisy));
      expect(crowded.all.precision).toBeGreaterThanOrEqual(0.85);
      expect(crowded.all.recall).toBeGreaterThanOrEqual(clean.all.recall - 0.02);
      expect(crowded.all.falseActivationRate).toBeLessThanOrEqual(0.05);
      expect(crowded.all.forbidViolations).toBe(0);
    } finally {
      noisy.dispose();
    }
  }, 60_000);
});

it('finds a skill that is written in the language of the request, also after the request was read as English', () => {
  const own = tempSystem();
  const add = (id: string, name: string, description: string) => upsertCapability(own, { id, name, description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' }, { status: 'approved' });
  add('t.he', 'סיכום-פגישות', 'כותב סיכום פגישות עבודה עם החלטות ומשימות פתוחות');
  add('t.zh', '会议纪要', '撰写会议纪要，整理决定和待办事项');
  for (const [id, task] of [['t.he', 'כתוב סיכום פגישות עם החלטות ומשימות פתוחות'], ['t.zh', '请撰写会议纪要，整理决定和待办事项']]) expect(routeTask(own, task, {}).selected.map((s) => s.capabilityId), task).toEqual([id]);
  own.dispose();
});
