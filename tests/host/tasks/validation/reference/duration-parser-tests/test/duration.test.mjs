import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration, formatDuration } from '../src/duration.js';

test('rule 1: non-strings throw TypeError', () => {
  for (const v of [5, null, undefined, {}, ['1s'], 1000n]) {
    assert.throws(() => parseDuration(v), TypeError, `input ${String(v)}`);
  }
});

test('rule 2: surrounding whitespace is ignored, inner whitespace is invalid', () => {
  assert.equal(parseDuration(' 5s '), 5000);
  assert.equal(parseDuration('\t1h30m\n'), 5400000);
  assert.throws(() => parseDuration('1h 30m'), RangeError);
  assert.throws(() => parseDuration('1 h'), RangeError);
});

test('rule 3: segments are digits followed by a unit, leading zeros allowed', () => {
  assert.equal(parseDuration('05m'), 300000);
  assert.equal(parseDuration('0s'), 0);
  assert.equal(parseDuration('1h30m'), 5400000);
});

test('rule 4: unit sizes', () => {
  assert.equal(parseDuration('1d'), 86400000);
  assert.equal(parseDuration('2h'), 7200000);
  assert.equal(parseDuration('3m'), 180000);
  assert.equal(parseDuration('4s'), 4000);
  assert.equal(parseDuration('250ms'), 250);
  assert.equal(parseDuration('1d1h1m1s1ms'), 90061001);
});

test('rule 5: units in descending order, each at most once', () => {
  assert.equal(parseDuration('2d4h'), 2 * 86400000 + 4 * 3600000);
  assert.equal(parseDuration('1s500ms'), 1500);
  assert.throws(() => parseDuration('30m1h'), RangeError);
  assert.throws(() => parseDuration('1m1m'), RangeError);
  assert.throws(() => parseDuration('1ms1s'), RangeError);
  assert.throws(() => parseDuration('1h1h'), RangeError);
});

test('rule 6: invalid text throws RangeError', () => {
  for (const s of ['', '   ', '10', 'h', '1H', '1w', '-5s', '+5s', '1.5h', '5sec', 's5', '1h30']) {
    assert.throws(() => parseDuration(s), RangeError, `input ${JSON.stringify(s)}`);
  }
});

test('rule 7: totals above MAX_SAFE_INTEGER throw RangeError', () => {
  assert.throws(() => parseDuration('999999999999d'), RangeError);
  assert.equal(parseDuration(`${Number.MAX_SAFE_INTEGER}ms`), Number.MAX_SAFE_INTEGER);
});

test('rule 8: formatDuration rejects negative, fractional and unsafe numbers', () => {
  for (const v of [-1, -1000, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '5']) {
    assert.throws(() => formatDuration(v), RangeError, `value ${String(v)}`);
  }
});

test('rule 9: canonical output, largest unit first, zero units omitted', () => {
  assert.equal(formatDuration(90061001), '1d1h1m1s1ms');
  assert.equal(formatDuration(3600000), '1h');
  assert.equal(formatDuration(86400000 + 5), '1d5ms');
  assert.equal(formatDuration(999), '999ms');
  assert.equal(formatDuration(5400000), '1h30m');
});

test('rule 10: zero is "0ms"', () => {
  assert.equal(formatDuration(0), '0ms');
});

test('round trip', () => {
  for (const ms of [1, 999, 1000, 61001, 3600000, 90061001, 7 * 86400000 + 1]) {
    assert.equal(parseDuration(formatDuration(ms)), ms);
  }
});
