import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrapText } from '../src/wrap.mjs';

test('keeps a short sentence on one line', () => {
  assert.equal(wrapText('hello world', 20), 'hello world');
});

test('rule 1: width must be an integer >= 1', () => {
  assert.throws(() => wrapText('abc', 0), RangeError);
  assert.throws(() => wrapText('abc', -3), RangeError);
  assert.throws(() => wrapText('abc', 2.5), RangeError);
  assert.throws(() => wrapText('abc', '5'), RangeError);
  assert.equal(wrapText('abc', 1), 'a\nb\nc');
});

test('rule 2: CRLF is treated as LF and hard breaks are kept', () => {
  assert.equal(wrapText('one two\r\nthree', 20), 'one two\nthree');
  assert.equal(wrapText('a\nb', 20), 'a\nb');
});

test('rule 3: runs of spaces collapse; no leading or trailing spaces', () => {
  assert.equal(wrapText('  alpha    beta  ', 20), 'alpha beta');
  assert.equal(wrapText('aaa   bbb', 3), 'aaa\nbbb');
});

test('rule 3: only U+0020 separates words (tabs stay inside words)', () => {
  assert.equal(wrapText('a\tb c', 10), 'a\tb c');
});

test('rule 4: a line of exactly width characters is allowed', () => {
  assert.equal(wrapText('ab cd', 5), 'ab cd');
  assert.equal(wrapText('ab cd ef', 5), 'ab cd\nef');
  assert.equal(wrapText('abcde', 5), 'abcde');
});

test('rule 4: width is counted in code points', () => {
  assert.equal(wrapText('😀😀😀 ab', 3), '😀😀😀\nab');
  assert.equal(wrapText('😀😀 😀', 5), '😀😀 😀');
  assert.equal(wrapText('😀😀😀😀', 2), '😀😀\n😀😀');
});

test('rule 5: greedy packing', () => {
  assert.equal(wrapText('the quick brown fox jumps', 10), 'the quick\nbrown fox\njumps');
});

test('rule 6: long words are split into width-sized chunks', () => {
  assert.equal(wrapText('abcdefgh', 3), 'abc\ndef\ngh');
  assert.equal(wrapText('hi abcdefgh', 3), 'hi\nabc\ndef\ngh');
});

test('rule 6: the last chunk of a split word can be followed by more words', () => {
  assert.equal(wrapText('abcdefg hi', 5), 'abcde\nfg hi');
  assert.equal(wrapText('abcdefghij x', 5), 'abcde\nfghij\nx');
});

test('rule 7: empty and space-only paragraphs are preserved as empty lines', () => {
  assert.equal(wrapText('a\n\nb', 10), 'a\n\nb');
  assert.equal(wrapText('a\n   \nb', 10), 'a\n\nb');
  assert.equal(wrapText('', 10), '');
});
