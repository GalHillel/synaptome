import { afterEach, beforeEach, expect, it } from 'vitest';
import { type RouteDecision, tempSystem, upsertCapability } from '@synaptome/core';
import { type MeaningMatch, decideRoute, droppedByMeaning, getDecision, joinMeaning, routeTask } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => { sys = tempSystem(); });
afterEach(() => sys.dispose());
const TASK = 'Build a FastAPI service in Python with pytest tests for the routers';
const add = (id: string, description: string) => upsertCapability(sys, { id: `t.${id}`, name: id, description, kind: 'skill', domain: 'backend', entryFile: 'SKILL.md' } as any, { status: 'approved' });
const matches = (ids: string[], closeness = 0.5): MeaningMatch[] => ids.map((id, i) => ({ capabilityId: `t.${id}`, score: 20 - i, sentence: closeness, part: closeness }));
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
  expect(offered(joinMeaning(sys, before, matches(['far-one'], 0.38)))).toEqual(['t.far-one']);
  expect(offered(joinMeaning(sys, before, matches(['far-one'], 0.36)))).toEqual([]);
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
