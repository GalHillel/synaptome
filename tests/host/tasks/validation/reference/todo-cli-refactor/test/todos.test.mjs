import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, addTodo, completeTodo, removeTodo, formatList } from '../lib/todos.mjs';

const NOW = new Date('2026-03-01T10:00:00.000Z');

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

test('emptyState', () => {
  assert.deepEqual(emptyState(), { nextId: 1, items: [] });
});

test('addTodo trims text, assigns ids and does not mutate', () => {
  const s0 = deepFreeze(emptyState());
  const { state: s1, item } = addTodo(s0, '  Buy milk ', NOW);
  assert.deepEqual(item, { id: 1, text: 'Buy milk', done: false, createdAt: '2026-03-01T10:00:00.000Z' });
  assert.deepEqual(s1, { nextId: 2, items: [item] });
  assert.deepEqual(s0, { nextId: 1, items: [] });
  assert.throws(() => addTodo(s1, '   ', NOW), Error);
});

test('completeTodo', () => {
  const s1 = deepFreeze(addTodo(emptyState(), 'a', NOW).state);
  const r = completeTodo(s1, 1);
  assert.equal(r.alreadyDone, false);
  assert.equal(r.item.done, true);
  assert.equal(s1.items[0].done, false);
  const again = completeTodo(deepFreeze(r.state), 1);
  assert.equal(again.alreadyDone, true);
  assert.throws(() => completeTodo(s1, 9), { message: 'No todo with id 9' });
});

test('removeTodo keeps ids unique', () => {
  let s = emptyState();
  s = addTodo(s, 'a', NOW).state;
  s = addTodo(s, 'b', NOW).state;
  const r = removeTodo(deepFreeze(s), 2);
  assert.equal(r.item.text, 'b');
  assert.deepEqual(r.state.items.map((i) => i.id), [1]);
  assert.equal(addTodo(r.state, 'c', NOW).item.id, 3);
  assert.throws(() => removeTodo(s, 7), { message: 'No todo with id 7' });
});

test('formatList', () => {
  assert.deepEqual(formatList(emptyState(), { all: false }), ['Nothing to do.', '0 open, 0 done']);
  let s = emptyState();
  s = addTodo(s, 'a', NOW).state;
  s = addTodo(s, 'b', NOW).state;
  s = completeTodo(s, 1).state;
  assert.deepEqual(formatList(s, { all: false }), ['[ ] #2 b', '1 open, 1 done']);
  assert.deepEqual(formatList(s, { all: true }), ['[x] #1 a', '[ ] #2 b', '1 open, 1 done']);
});
