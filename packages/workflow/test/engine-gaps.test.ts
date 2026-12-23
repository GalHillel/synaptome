import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ModelProvider, listNotifications, openSystem, setSetting, tempSystem } from '@synaptome/core';
import { type Runners, approvalRunner, approveStep, committed, defaultRunners, estimateCall, getRun, modelRunner, noopRunner, resetStepEffect, runWorkflow, startRun, validateWorkflow } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

const wf = (steps: any[], extra: Record<string, unknown> = {}) => ({ id: 'test.gaps', title: 'Gaps', steps, ...extra });
const step = (runId: string, id: string) => getRun(sys, runId)!.steps.find((s) => s.id === id)!;

describe('a budget in USD', () => {
  type Answer = Awaited<ReturnType<ModelProvider['complete']>>;
  const answers = (list: Answer[]): Runners => {
    const provider: ModelProvider = { id: 'metered', title: 'fake', availability: async () => ({ available: true, authenticated: true, detail: '' }), complete: async () => list.shift()! };
    return { model: modelRunner(provider) };
  };
  const good: Answer = { ok: true, text: 'x', ms: 1, usage: { inputTokens: 1000, outputTokens: 1000 } };
  const flow = (usd: number) => wf([{ id: 'a', kind: 'model', permissions: ['api'], retry: { max: 1, backoffMs: 0 }, with: { prompt: 'hi', maxTokens: 1_000_000 } }], { permissions: ['api'], budget: { usd } });
  beforeEach(() => setSetting(sys.db, 'providers.prices', { metered: { input: 1, output: 1 } }));

  it('still allows the retry of a call that was turned away because of a rate limit', async () => {
    const id = startRun(sys, flow(1.5));
    const r = await runWorkflow(sys, id, { runners: answers([{ ok: false, text: '', ms: 1, error: 'HTTP 429 rate limited' }, good]) });
    expect(step(id, 'a').error).toBeNull();
    expect(r.status).toBe('succeeded');
    expect(committed(sys, id).usd).toBeCloseTo(0.002);
  });

  it('counts a call of unknown cost at its estimate, as it does for tokens', async () => {
    const lost: Answer = { ok: false, text: '', ms: 1, error: 'HTTP 503 overloaded' };
    const fits = startRun(sys, flow(2.5));
    expect((await runWorkflow(sys, fits, { runners: answers([lost, good]) })).status).toBe('succeeded');
    const full = startRun(sys, flow(1.5));
    expect((await runWorkflow(sys, full, { runners: answers([lost, good]) })).status).toBe('failed');
    expect(step(full, 'a').error).toMatch(/USD budget: 1\.0\d+ committed/);
  });
});

it('the estimate of a call grows with the script of its text', () => {
  const english = estimateCall(sys, 'metered', 'a'.repeat(3000), 10).tokens;
  const hebrew = estimateCall(sys, 'metered', 'א'.repeat(3000), 10).tokens;
  expect(english).toBe(1010);
  expect(hebrew).toBeGreaterThan(1500);
});

it('a model step with a limit that is not a number of tokens fails and calls nobody', async () => {
  let calls = 0;
  const provider: ModelProvider = { id: 'metered', title: 'fake', availability: async () => ({ available: true, authenticated: true, detail: '' }), complete: async () => (calls++, { ok: true, text: 'x', ms: 1 }) };
  for (const maxTokens of ['many', -5]) {
    const id = startRun(sys, wf([{ id: 'a', kind: 'model', permissions: ['api'], with: { prompt: 'hi', maxTokens } }], { permissions: ['api'], budget: { tokens: 10 } }));
    await runWorkflow(sys, id, { runners: { model: modelRunner(provider) } });
    expect(step(id, 'a').error).toMatch(/maxTokens/);
  }
  expect(calls).toBe(0);
});

describe('definitions', () => {
  it('may name the same dependency twice', async () => {
    const r = await runWorkflow(sys, startRun(sys, wf([{ id: 'a', kind: 'noop' }, { id: 'b', kind: 'noop', needs: ['a', 'a'] }])), { runners: { noop: noopRunner } });
    expect(r.status).toBe('succeeded');
  });

  it('cannot refer to inputs that only exist as names of the language', () => {
    expect(validateWorkflow(wf([{ id: 'a', kind: 'noop', with: { x: '${inputs.constructor}' } }]))).toMatchObject({ ok: false, errors: [expect.stringMatching(/undeclared input "constructor"/)] });
    expect(() => startRun(sys, wf([{ id: 'a', kind: 'noop' }]), { constructor: 1 })).toThrow(/unknown input "constructor"/);
  });
});

it('an approval step tells the owner that it waits, and the notice goes away with the answer', async () => {
  const waiting = () => listNotifications(sys, { unreadOnly: true }).filter((n) => n.kind === 'workflow.approval');
  const runners: Runners = { approval: approvalRunner };
  const id = startRun(sys, wf([{ id: 'ask', title: 'Ask', kind: 'approval', with: { question: 'Send it?', to: 'team' } }]));
  await runWorkflow(sys, id, { runners });
  expect(waiting()).toHaveLength(1);
  expect(waiting()[0].body).toMatch(/Send it\?[\s\S]*to: "team"/);
  approveStep(sys, id, 'ask', { by: 'tester', approve: true });
  expect(waiting()).toHaveLength(0);
  expect((await runWorkflow(sys, id, { runners })).status).toBe('succeeded');
});

it('an approval given while the run is about to stop and wait is not lost', async () => {
  const id = startRun(sys, wf([{ id: 'a', kind: 'noop', permissions: ['delete'], with: { value: 1 } }], { permissions: ['delete'] }));
  const other = openSystem(sys.home);
  const read = sys.db.all.bind(sys.db);
  let given = false;
  sys.db.all = ((sql: string, ...p: unknown[]) => {
    const rows = read(sql, ...(p as []));
    if (!given && /FROM step_runs/.test(sql) && (rows as any[]).some((r) => r.status === 'waiting') && !sys.db.raw.isTransaction) {
      given = true;
      approveStep(other, id, 'a', { by: 'tester', approve: true });
    }
    return rows;
  }) as typeof sys.db.all;
  try {
    const r = await runWorkflow(sys, id, { runners: { noop: noopRunner } });
    expect(given).toBe(true);
    expect(getRun(sys, id)!.error).toBeNull();
    expect(r.status).toBe('succeeded');
  } finally {
    other.close();
  }
});

it('a run that breaks off stops the steps that are still working', async () => {
  const id = startRun(sys, wf([{ id: 'slow', kind: 'noop' }, { id: 'quick', kind: 'approval' }]));
  let stopped = false;
  const runners: Runners = {
    noop: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => ((stopped = true), reject(new Error('aborted'))))),
    approval: async () => {
      const run = sys.db.run.bind(sys.db);
      sys.db.run = ((sql: string, ...p: unknown[]) => {
        if (/^UPDATE step_runs/.test(sql) && p.at(-1) === 'quick') throw new Error('database is locked');
        return run(sql, ...(p as []));
      }) as typeof sys.db.run;
      return { output: 1 };
    },
  };
  await expect(runWorkflow(sys, id, { runners })).rejects.toThrow('database is locked');
  expect(stopped).toBe(true);
});

it('a side effect cannot be released for another attempt while the run is working', async () => {
  const def = wf([{ id: 'act', kind: 'api-call', permissions: ['network'], with: { command: 'updates.check' } }], { permissions: ['network'] });
  const id = startRun(sys, def);
  let refused: unknown;
  const api = { commands: { 'updates.check': { kind: 'action' as const, title: '' } }, call: async () => {
    try {
      resetStepEffect(sys, id, 'act');
    } catch (e) {
      refused = e;
    }
    return {};
  } };
  await runWorkflow(sys, id, { runners: defaultRunners({ api }) });
  expect(refused).toMatchObject({ code: 'busy' });
  expect(sys.db.get<any>('SELECT state FROM step_effects WHERE run_id = ?', id)?.state).toBe('done');
});
