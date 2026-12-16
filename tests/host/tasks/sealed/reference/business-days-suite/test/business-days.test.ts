import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addBusinessDays, countBusinessDays } from '../src/business-days.ts';

// 2024-01-01 is a Monday; 2024-01-05 a Friday; 2024-01-06/07 the weekend.

test('rule 1: weekends are skipped (Friday + 1 = Monday)', () => {
  assert.equal(addBusinessDays('2024-01-05', 1), '2024-01-08');
  assert.equal(addBusinessDays('2024-01-08', 5), '2024-01-15');
  assert.equal(addBusinessDays('2024-02-28', 2), '2024-03-01');
});

test('rule 1: holidays are skipped when adding', () => {
  assert.equal(addBusinessDays('2024-01-05', 1, ['2024-01-08']), '2024-01-09');
  assert.equal(addBusinessDays('2024-12-24', 1, ['2024-12-25', '2024-12-26']), '2024-12-27');
});

test('rule 2: invalid or malformed dates throw RangeError', () => {
  assert.throws(() => addBusinessDays('2023-02-29', 1), RangeError);
  assert.throws(() => addBusinessDays('2024-13-01', 1), RangeError);
  assert.throws(() => addBusinessDays('2024-04-31', 1), RangeError);
  assert.throws(() => addBusinessDays('2024-1-5', 1), RangeError);
  assert.throws(() => countBusinessDays('2024-01-01', '2024-01-5'), RangeError);
  assert.throws(() => addBusinessDays('2024-01-05', 1, ['2023-02-29']), RangeError);
  assert.equal(addBusinessDays('2024-02-29', 1), '2024-03-01');
});

test('rule 3: n must be an integer', () => {
  assert.throws(() => addBusinessDays('2024-01-05', 1.5), RangeError);
  assert.throws(() => addBusinessDays('2024-01-05', Number.NaN), RangeError);
});

test('rule 3: n = 0 returns start unchanged even on a weekend or holiday', () => {
  assert.equal(addBusinessDays('2024-01-06', 0), '2024-01-06');
  assert.equal(addBusinessDays('2024-01-08', 0, ['2024-01-08']), '2024-01-08');
});

test('rule 4: negative n moves backward', () => {
  assert.equal(addBusinessDays('2024-01-08', -1), '2024-01-05');
  assert.equal(addBusinessDays('2024-01-10', -3, ['2024-01-08']), '2024-01-04');
  assert.equal(addBusinessDays('2024-01-07', -1), '2024-01-05');
});

test('rule 5: start excluded, end included', () => {
  assert.equal(countBusinessDays('2024-01-05', '2024-01-08'), 1);
  assert.equal(countBusinessDays('2024-01-01', '2024-01-31'), 22);
  assert.equal(countBusinessDays('2024-01-06', '2024-01-07'), 0);
});

test('rule 5: reversed ranges are negative, equal dates are zero', () => {
  assert.equal(countBusinessDays('2024-01-08', '2024-01-05'), -1);
  assert.equal(countBusinessDays('2024-01-31', '2024-01-01'), -22);
  assert.equal(countBusinessDays('2024-01-05', '2024-01-05'), 0);
});

test('rule 5: holidays reduce the count', () => {
  assert.equal(countBusinessDays('2024-01-05', '2024-01-10', ['2024-01-09']), 2);
});

test('rule 6: weekend holidays are not counted twice', () => {
  assert.equal(countBusinessDays('2024-01-05', '2024-01-08', ['2024-01-06']), 1);
  assert.equal(countBusinessDays('2024-01-01', '2024-01-31', ['2024-01-13', '2024-01-14']), 22);
  assert.equal(addBusinessDays('2024-01-05', 1, ['2024-01-06']), '2024-01-08');
});
