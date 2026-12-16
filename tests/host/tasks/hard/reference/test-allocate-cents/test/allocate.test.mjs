import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate } from '../src/allocate.js';

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

test('rule 1: total must be a safe integer (TypeError)', () => {
  for (const bad of [10.5, NaN, Infinity, -Infinity, 2 ** 53, '10', null, undefined]) {
    assert.throws(() => allocate(bad, [1, 1]), TypeError, `total=${String(bad)}`);
  }
});

test('rule 1: zero and negative totals are allowed', () => {
  assert.deepEqual(allocate(0, [1, 2]), [0, 0]);
  assert.deepEqual(allocate(-1, [1]), [-1]);
});

test('rule 2: invalid ratios throw RangeError', () => {
  assert.throws(() => allocate(10, []), RangeError);
  assert.throws(() => allocate(10, [0, 0]), RangeError);
  assert.throws(() => allocate(10, [0]), RangeError);
  assert.throws(() => allocate(10, [2, -1]), RangeError);
  assert.throws(() => allocate(10, [1, Infinity]), RangeError);
  assert.throws(() => allocate(10, [1, NaN]), RangeError);
  assert.throws(() => allocate(10, [1, '1']), RangeError);
});

test('rule 3: result is a new array of integers summing to total', () => {
  const cases = [
    [100, [1, 1, 1]],
    [5, [1, 1]],
    [7, [0.1, 0.2, 0.7]],
    [1001, [3, 3, 3, 1]],
    [-1001, [3, 3, 3, 1]],
    [1, [1, 1, 1, 1, 1]],
    [999999, [1, 2, 3, 4, 5, 6, 7]],
  ];
  for (const [total, ratios] of cases) {
    const r = allocate(total, ratios);
    assert.equal(r.length, ratios.length);
    assert.ok(r !== ratios, 'must return a new array');
    assert.ok(r.every(Number.isInteger), `integers expected: ${r}`);
    assert.equal(sum(r), total, `sum must be ${total}: ${r}`);
  }
});

test('rule 4: floor then largest remainders', () => {
  // 33.33 / 66.67 -> floors 33, 66, the leftover cent goes to the larger remainder
  assert.deepEqual(allocate(100, [1, 2]), [33, 67]);
  // 0.3 / 2.7 -> floors 0, 2, leftover to index 1
  assert.deepEqual(allocate(3, [1, 9]), [0, 3]);
  // 0.2 / 0.3 / 0.5 -> leftover to index 2
  assert.deepEqual(allocate(1, [2, 3, 5]), [0, 0, 1]);
  // 2.5 / 2.5 -> floors, not rounding
  assert.deepEqual(allocate(5, [1, 1]), [3, 2]);
});

test('rule 4: ties go to the lower index', () => {
  assert.deepEqual(allocate(1, [1, 1]), [1, 0]);
  assert.deepEqual(allocate(2, [1, 1, 1]), [1, 1, 0]);
  assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]);
});

test('rule 5: negative totals mirror positive ones', () => {
  assert.deepEqual(allocate(-5, [1, 1]), [-3, -2]);
  assert.deepEqual(allocate(-100, [1, 2]), [-33, -67]);
  assert.deepEqual(allocate(-100, [1, 1, 1]), [-34, -33, -33]);
});

test('rule 6: zero ratio gets zero', () => {
  assert.deepEqual(allocate(5, [0, 1, 1]), [0, 3, 2]);
  assert.deepEqual(allocate(7, [1, 0, 1, 0]), [4, 0, 3, 0]);
  const neg = allocate(-7, [1, 0, 1]);
  assert.equal(neg[1], 0);
});

test('rule 7: ratios are not modified', () => {
  const ratios = [3, 1, 2];
  const copy = [...ratios];
  allocate(100, ratios);
  allocate(-100, ratios);
  assert.deepEqual(ratios, copy);
  const frozen = Object.freeze([1, 2, 3]);
  assert.doesNotThrow(() => allocate(10, frozen));
});
