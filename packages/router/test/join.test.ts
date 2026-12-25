import { afterEach, beforeEach, expect, it } from 'vitest';
import { type RouteDecision, tempSystem, upsertCapability } from '@synaptome/core';
import { type MeaningMatch, decideRoute, droppedByMeaning, getDecision, joinMeaning, namesASkill, routeTask, smallStep } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => { sys = tempSystem(); });
afterEach(() => sys.dispose());
const TASK = 'Build a FastAPI service in Python with pytest tests for the routers';
const add = (id: string, description: string) => upsertCapability(sys, { id: `t.${id}`, name: id, description, kind: 'skill', domain: 'backend', entryFile: 'SKILL.md' } as any, { status: 'approved' });
const matches = (ids: string[], closeness = 0.5): MeaningMatch[] => ids.map((id, i) => ({ capabilityId: `t.${id}`, score: 20 - i, sentence: closeness, part: closeness, parts: [] }));
const chosen = (d: RouteDecision) => d.selected.map((s) => s.capabilityId);
const offered = (d: RouteDecision) => d.near?.map((n) => n.capabilityId);
const two = () => {
  add('fastapi-patterns', 'Patterns for FastAPI services: routers, dependencies, response models.');
  add('python-testing', 'Testing Python code with pytest: fixtures and parametrisation.');
  add('far-one', 'Prepare invoices for customers');
  const before = decideRoute(sys, TASK);
  expect(chosen(before).sort()).toEqual(['t.fastapi-patterns', 't.python-testing']);
  return before;
};

it('keeps the skill that words and meaning agree on, and offers the other one by name', () => {
  const before = two();
  const d = joinMeaning(sys, before, matches(['fastapi-patterns', 'python-testing'], 0.1));
  expect(chosen(d)).toEqual(['t.fastapi-patterns']);
  expect(offered(d)).toEqual(['t.python-testing']);
  expect(droppedByMeaning(d)).toEqual(['t.python-testing']);
  expect(d.plan.flatMap((p) => p.capabilityIds)).toEqual(['t.fastapi-patterns']);
  expect(d.plan.map((p) => p.step)).toEqual(d.plan.map((_, i) => i + 1));
});

it('offers what is close in meaning also when no word matched, and nothing when nothing is close', () => {
  add('far-one', 'Prepare invoices for customers');
  const before = decideRoute(sys, 'Summarise the quarterly numbers for our accountant please');
  expect(chosen(before)).toEqual([]);
  expect(offered(joinMeaning(sys, before, matches(['far-one'], 0.33)))).toEqual(['t.far-one']);
  expect(offered(joinMeaning(sys, before, matches(['far-one'], 0.32)))).toEqual([]);
});

it('asks for more closeness in a larger library', () => {
  const near = (closeness: number) => offered(joinMeaning(sys, decideRoute(sys, 'Summarise the quarterly numbers for our accountant please'), matches(['bills'], closeness)));
  add('bills', 'Prepare invoices for customers');
  expect(near(0.39)).toEqual(['t.bills']);
  sys.db.tx(() => { for (let i = 0; i < 1004; i++) add(`more-${i}`, 'Prepare invoices for customers'); });
  expect(near(0.39)).toEqual([]);
  expect(near(0.4)).toEqual(['t.bills']);
});

it('drops a skill that shares words with the task but is not among the ten closest', () => {
  const before = two();
  const others = Array.from({ length: 10 }, (_, i) => `other-${i}`);
  others.forEach((id) => add(id, 'Something else entirely'));
  const d = joinMeaning(sys, before, matches([...others, 'fastapi-patterns'], 0.1));
  expect([chosen(d), offered(d), d.plan]).toEqual([[], [], []]);
  expect(offered(joinMeaning(sys, before, matches([...others.slice(1), 'fastapi-patterns'], 0.1)))).toHaveLength(10);
});

it('never offers more than ten, a name twice, a skill that is gone, or one that rules the task out', () => {
  add('no-python', 'Build web services. Never: python');
  sys.db.run("UPDATE capabilities SET record = json_set(record, '$.activation', json('[\"never: python\"]')) WHERE id = 't.no-python'");
  add('same', 'Web services one');
  upsertCapability(sys, { id: 'u.same', name: 'same', description: 'Web services two', kind: 'skill', domain: 'backend', entryFile: 'SKILL.md' } as any, { status: 'approved' });
  for (let i = 0; i < 12; i++) add(`many-${i}`, 'Web services');
  const list = matches(['no-python', 'gone', 'same', ...Array.from({ length: 12 }, (_, i) => `many-${i}`)]);
  list.splice(3, 0, { ...list[2], capabilityId: 'u.same' });
  const near = offered(joinMeaning(sys, { ...decideRoute(sys, TASK), selected: [], plan: [] }, list))!;
  expect(near).toHaveLength(10);
  expect(near.slice(0, 2)).toEqual(['t.same', 't.many-0']);
});

it('leaves a decision alone when there is no ranking or the message is not a task', () => {
  const before = two();
  expect(joinMeaning(sys, before, [])).toBe(before);
  const thanks = decideRoute(sys, 'thanks, that is all for today');
  expect(thanks.analysis.intent?.kind).not.toBe('substantive');
  expect(joinMeaning(sys, thanks, matches(['fastapi-patterns']))).toBe(thanks);
});

it('stores why a skill was dropped', () => {
  two();
  const d = routeTask(sys, TASK, { origin: 'test', filter: (x) => joinMeaning(sys, x, matches(['fastapi-patterns'], 0.1)) });
  const stored = getDecision(sys, d.id)!;
  expect(chosen(stored as any)).toEqual(['t.fastapi-patterns']);
  expect(JSON.stringify(stored)).toContain('meaning check: matched on words, but another skill is closer');
});

const clearly = (ids: string[], gap: number, closeness = 0.5): MeaningMatch[] => matches(ids, closeness).map((m, i) => ({ ...m, score: 20 - i * gap, parts: [2, 0] }));

it('chooses the skill that is much closer than every other, with its closest parts', () => {
  for (const id of ['bills', 'a-one', 'b-two', 'c-three', 'd-four']) add(id, 'Prepare invoices for customers');
  const ids = ['bills', 'a-one', 'b-two', 'c-three', 'd-four'];
  const before = decideRoute(sys, 'Summarise the quarterly numbers for our accountant please');
  const d = joinMeaning(sys, before, clearly(ids, 3.05));
  expect(d.selected).toMatchObject([{ capabilityId: 't.bills', confidence: 0.9, parts: [2, 0] }]);
  expect(offered(d)).toEqual(['t.a-one', 't.b-two', 't.c-three']);
  const unsure = joinMeaning(sys, before, clearly(ids, 2.95));
  expect(unsure.selected).toEqual([]);
  expect(offered(unsure)).toHaveLength(5);
  expect(joinMeaning(sys, before, clearly(ids, 9, 0.3)).selected).toEqual([]);
  expect(joinMeaning(sys, before, clearly(['bills'], 9)).selected).toEqual([]);
});

it('keeps the reasons of a skill that words chose too, and never chooses one that rules the task out', () => {
  const before = two();
  const words = before.selected.find((s) => s.capabilityId === 't.fastapi-patterns')!;
  expect(joinMeaning(sys, before, clearly(['fastapi-patterns', 'python-testing'], 5)).selected).toEqual([{ ...words, parts: [2, 0] }]);
  add('no-python', 'Build web services. Never: python');
  sys.db.run("UPDATE capabilities SET record = json_set(record, '$.activation', json('[\"never: python\"]')) WHERE id = 't.no-python'");
  expect(chosen(joinMeaning(sys, before, clearly(['no-python', 'fastapi-patterns'], 5)))).toEqual([]);
});

it('gives nothing for a small step', () => {
  expect(smallStep('Set the port to 8080')).toMatchObject({ task: 'Set the port to 8080', selected: [], near: [], plan: [], gaps: [], analysis: { intent: { kind: 'trivial' } } });
});

it('knows when the person named a skill that may be used', () => {
  add('python-testing', 'Testing Python code');
  add('ship', 'Ship a change');
  const named = (task: string) => namesASkill(sys, task);
  expect(['use python-testing here', 'Python testing please', '/ship', 'ship it', 'my-python-testing-list', '/shipping'].map(named)).toEqual([true, true, true, false, true, false]);
  add('year-in-review', 'Look back at a year');
  expect(named('my year in review')).toBe(true);
  sys.db.run("UPDATE capabilities SET status = 'blocked' WHERE id = 't.ship'");
  expect(named('/ship')).toBe(false);
});
