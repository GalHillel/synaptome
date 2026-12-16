import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { debounce } from '../src/debounce.ts';

function useFakeTimers(t: TestContext): (ms: number) => void {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return (ms: number) => t.mock.timers.tick(ms);
}

function spy<R>(impl: (...args: unknown[]) => R = () => undefined as R) {
  const calls: { args: unknown[]; self: unknown }[] = [];
  const fn = function (this: unknown, ...args: unknown[]): R {
    calls.push({ args, self: this });
    return impl(...args);
  };
  return { fn, calls };
}

test('rule 1: validation', () => {
  assert.throws(() => debounce('nope' as unknown as () => void, 10), TypeError);
  assert.throws(() => debounce(() => {}, -1), RangeError);
  assert.throws(() => debounce(() => {}, -0.5), RangeError);
  assert.throws(() => debounce(() => {}, NaN), RangeError);
  assert.throws(() => debounce(() => {}, Infinity), RangeError);
  assert.throws(() => debounce(() => {}, 100, { maxWait: 50 }), RangeError);
  assert.doesNotThrow(() => debounce(() => {}, 0));
  assert.doesNotThrow(() => debounce(() => {}, 100, { maxWait: 100 }));
});

test('rule 2: trailing invocation after the last call, with the latest args and this', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100);
  const ctx1 = { name: 'first' };
  const ctx3 = { name: 'third' };
  d.call(ctx1, 'a');
  tick(60);
  d.call({}, 'b');
  tick(60);
  d.call(ctx3, 'c', 3);
  tick(99);
  assert.equal(calls.length, 0, 'every call must restart the wait timer');
  tick(1);
  assert.equal(calls.length, 1, 'fn must run once when the wait expires');
  assert.deepEqual(calls[0].args, ['c', 3], 'fn must receive the most recent arguments');
  assert.equal(calls[0].self, ctx3, 'fn must receive the most recent this');
  tick(500);
  assert.equal(calls.length, 1, 'no further invocations after the burst');
});

test('rule 2: a new burst after the previous one ended invokes again', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 50);
  d(1);
  tick(50);
  d(2);
  tick(50);
  assert.deepEqual(calls.map((c) => c.args), [[1], [2]]);
});

test('rule 3: leading invokes immediately; single call invokes exactly once', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100, { leading: true });
  d('only');
  assert.equal(calls.length, 1, 'leading call must invoke immediately');
  assert.deepEqual(calls[0].args, ['only']);
  assert.equal(d.pending(), false, 'leading call leaves nothing pending');
  tick(1000);
  assert.equal(calls.length, 1, 'a single-call burst must invoke fn exactly once');
});

test('rule 3: leading plus trailing when more calls follow', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100, { leading: true });
  d('a');
  tick(30);
  d('b');
  tick(30);
  d('c');
  assert.equal(calls.length, 1);
  tick(100);
  assert.deepEqual(calls.map((c) => c.args), [['a'], ['c']]);
});

test('rule 3: leading is off by default', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100);
  d('x');
  assert.equal(calls.length, 0);
  tick(100);
  assert.equal(calls.length, 1);
});

test('rule 4: maxWait forces invocations during a continuous burst', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100, { maxWait: 200 });
  let n = 0;
  d(n++); // t=0
  for (let i = 0; i < 9; i++) {
    tick(50);
    d(n++); // t=50..450
  }
  // timers due at t=200 and t=400 fire before the call made at that same tick:
  // forced at t=200 with the call from t=150 (3), at t=400 with the call from t=350 (7)
  assert.deepEqual(calls.map((c) => c.args), [[3], [7]], 'maxWait must fire at 200 and again at 400');
  tick(100); // t=550: trailing with last args (9)
  assert.deepEqual(calls.map((c) => c.args), [[3], [7], [9]]);
  tick(1000);
  assert.equal(calls.length, 3);
});

test('rule 4: without maxWait a continuous burst never invokes early', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100);
  for (let i = 0; i < 10; i++) {
    d(i);
    tick(50);
  }
  assert.equal(calls.length, 0);
  tick(50);
  assert.equal(calls.length, 1);
});

test('rule 5: returns the result of the most recent invocation', (t) => {
  const tick = useFakeTimers(t);
  let counter = 0;
  const d = debounce((x: number) => x * 10 + counter++, 100);
  assert.equal(d(1), undefined, 'undefined before the first invocation');
  tick(100);
  assert.equal(d(2), 10, 'returns the last result');
  tick(100);
  assert.equal(d(3), 21);
  const lead = debounce((x: number) => `r${x}`, 100, { leading: true });
  assert.equal(lead(7), 'r7', 'a leading call returns the result it just produced');
});

test('rule 6: cancel drops the pending call and ends the burst', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100);
  d('x');
  assert.equal(d.pending(), true);
  d.cancel();
  assert.equal(d.pending(), false, 'pending() must be false after cancel');
  tick(500);
  assert.equal(calls.length, 0, 'fn must not run for a cancelled call');
  assert.equal(d.flush(), undefined, 'nothing left to flush after cancel');
  assert.equal(calls.length, 0);
});

test('rule 6: after cancel the next call starts a new burst (leading fires again)', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy();
  const d = debounce(fn, 100, { leading: true });
  d('a');
  tick(10);
  d('b');
  d.cancel();
  d('c');
  assert.deepEqual(calls.map((c) => c.args), [['a'], ['c']], 'leading must fire again after cancel');
  tick(200);
  assert.equal(calls.length, 2);
});

test('rule 7: flush invokes the pending call immediately and ends the burst', (t) => {
  const tick = useFakeTimers(t);
  const { fn, calls } = spy((x) => `done:${String(x)}`);
  const d = debounce(fn, 100);
  d('a');
  d('b');
  assert.equal(d.flush(), 'done:b', 'flush returns the result');
  assert.deepEqual(calls.map((c) => c.args), [['b']]);
  assert.equal(d.pending(), false);
  tick(500);
  assert.equal(calls.length, 1, 'no trailing invocation after flush');
  assert.equal(d.flush(), 'done:b', 'flush with nothing pending returns the last result');
  assert.equal(calls.length, 1);
});

test('rule 8: pending() tracks waiting calls', (t) => {
  const tick = useFakeTimers(t);
  const { fn } = spy();
  const d = debounce(fn, 100);
  assert.equal(d.pending(), false);
  d();
  assert.equal(d.pending(), true);
  tick(100);
  assert.equal(d.pending(), false);
});
