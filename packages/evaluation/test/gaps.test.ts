import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type ModelProvider, recentEvents, tempSystem } from '@synaptome/core';
import { addEvalCases, claudeCliProvider, gradeOutput, listEvalCases, modelRunner, removeEvalCase } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => void (sys = tempSystem()));
afterEach(() => sys.dispose());

const model = (complete: ModelProvider['complete']): ModelProvider => ({ id: 'm', title: 'Model', availability: async () => ({ available: true, authenticated: true, detail: '' }), complete });
const one = { cases: [{ id: 'a', prompt: 'p', must: ['done'] }], variants: [{ id: 'baseline' }] };

it('a failed run of the headless program still reports the tokens it used', async () => {
  const stdout = JSON.stringify({ result: 'stopped at the turn limit', is_error: true, usage: { input_tokens: 10, cache_read_input_tokens: 40000, output_tokens: 900 } });
  const r = await claudeCliProvider({ exec: (async () => ({ code: 1, stdout, stderr: '', timedOut: false })) as any }).complete({ prompt: 'x' });
  expect(r).toMatchObject({ ok: false, usage: { inputTokens: 40010, outputTokens: 900 } });
});

it('does not repeat a call that cannot succeed, and repeats one that can', async () => {
  let calls = 0;
  const failing = (failure: any) => modelRunner(model(async () => (calls++, { ok: false, text: '', error: 'no', ms: 1, failure }))).run(one);
  expect(await failing({ class: 'auth', retryable: false })).toMatchObject({ status: 'blocked', blocker: expect.stringMatching(/failed on case a: no/) });
  expect(calls).toBe(1);
  calls = 0;
  expect(await failing({ class: 'server', retryable: true })).toMatchObject({ status: 'blocked', blocker: expect.stringMatching(/failed twice/) });
  expect(calls).toBe(2);
});

it('says when an answer that failed its case was cut off', async () => {
  const r = await modelRunner(model(async () => ({ ok: true, text: 'half of it', truncated: true, ms: 1 }))).run(one);
  expect(r.results[0]).toMatchObject({ passed: false, detail: expect.stringMatching(/cut off at the output limit/) });
});

it('turns down one misshaped case by name and keeps the others', () => {
  const cases = [
    { kind: 'behaviour', prompt: 'text instead of a list', must: 'x' },
    { kind: 'behaviour', prompt: 'a pattern that everything meets', must: [''] },
    { kind: 'behaviour', prompt: 'good', must: ['x'] },
  ] as any;
  const r = addEvalCases(sys, 's', cases, { split: 'train', author: 'me' });
  expect(r).toMatchObject({ added: 1, rejected: [{ why: expect.stringMatching(/list/) }, { why: expect.stringMatching(/empty pattern/) }] });
  expect(listEvalCases(sys, 's').map((c) => c.prompt)).toEqual(['good']);
});

it('two cases never share a file name on a disk that ignores letter case', () => {
  const pair = ['Case-1', 'case-1'].map((id, i) => ({ id, kind: 'behaviour' as const, prompt: `prompt ${i}`, must: ['x'] }));
  expect(addEvalCases(sys, 'names', pair, { split: 'train', author: 'me' }).added).toBe(2);
  expect(new Set(listEvalCases(sys, 'names').map((c) => c.id.toLowerCase())).size).toBe(2);
});

it('a split that does not exist is refused, so a held-out case is never lost under another name', () => {
  const cases = [{ kind: 'behaviour' as const, prompt: 'a', must: ['x'] }];
  expect(() => addEvalCases(sys, 'splits', cases, { split: 'held-out' as any, author: 'run-1', generatedBy: 'run-1' })).toThrow(/held-out.*train or heldout/);
  expect(listEvalCases(sys, 'splits')).toEqual([]);
});

it('a pattern means the same in every script, however it is escaped', () => {
  const fits = (pattern: string, text: string) => gradeOutput({ id: 'a', prompt: '', must: [pattern] }, text).passed;
  for (const [pattern, text] of [['^[^\\W\\d]+$', 'שלום'], ['\\bשלום\\-עולם\\b', 'אמרתי שלום-עולם היום'], ['^[\\w-.]+$', 'שלום-עולם.txt'], ['^[.-\\w]+$', 'שלום-עולם'], ['^\\w+ {$', 'פונקציה {'], ['^\\w+\\"$', 'שלום"'], ['^\\w{2,4}$', 'שלום'], ['^[\\W]+$', '-‿. ']]) expect(fits(pattern, text), pattern).toBe(true);
  for (const [pattern, text] of [['^[^\\W\\d]+$', 'שלום 1'], ['^[\\W]+$', 'ש'], ['^\\w{2,3}$', 'שלום'], ['^[\\w-.]+$', 'א+ב']]) expect(fits(pattern, text), pattern).toBe(false);
});

it('a warning beside a good answer does not hide the program', async () => {
  const provider = (stdout: string) => claudeCliProvider({ exec: (async () => ({ code: 0, stdout, stderr: 'config file not found, using defaults', timedOut: false })) as any }).availability();
  expect(await provider(JSON.stringify({ result: 'OK', is_error: false }))).toMatchObject({ available: true, authenticated: true });
  expect(await provider('')).toMatchObject({ available: false });
});

it('one prompt that two processes add at the same time is stored once, and a removed case leaves a trace', () => {
  const add = () => addEvalCases(sys, 's', [{ kind: 'positive', prompt: 'write the notes' }], { split: 'heldout', author: 'me' });
  const tx = sys.db.tx.bind(sys.db);
  vi.spyOn(sys.db, 'tx').mockImplementationOnce((fn) => {
    add();
    return tx(fn);
  });
  expect(add()).toMatchObject({ added: 0, rejected: [{ prompt: 'write the notes' }] });
  const [only, ...more] = listEvalCases(sys, 's');
  expect(more).toEqual([]);
  expect([removeEvalCase(sys, 's', only.id), removeEvalCase(sys, 's', only.id)]).toEqual([true, false]);
  expect(recentEvents(sys.db, 10).filter((e) => e.type === 'eval.case-removed')).toMatchObject([{ subject: 's', payload: { case: only.id, split: 'heldout' } }]);
});
