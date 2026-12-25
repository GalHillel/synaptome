import { describe, expect, it } from 'vitest';
import { failureIn } from '../src/failure';

const NODE = `\u001b[31m✖ adds two numbers (1.42ms)\u001b[39m
✔ subtracts (0.2ms)
ℹ tests 2
ℹ pass 1
ℹ fail 1
ℹ duration_ms 91.2
✖ failing tests:
✖ adds two numbers (1.42ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  3 !== 2
      at TestContext.<anonymous> (file:///work/a.test.js:4:20)
      at Test.runInAsyncScope (node:async_hooks:214:14)
    actual: 3,
    expected: 2,`;
const PYTEST = `=================================== FAILURES ===================================
    def test_sum():
>       assert add(1, 1) == 2
E       assert 3 == 2
tests/test_a.py:4: AssertionError
=========================== short test summary info ============================
FAILED tests/test_a.py::test_sum - assert 3 == 2
========================= 1 failed, 4 passed in 0.03s ==========================`;

describe('the reason of a failure', () => {
  it('names the test and both values, once, without colours, counts and library lines', () => {
    expect(failureIn(NODE)).toBe('✖ adds two numbers\nAssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n3 !== 2\nactual: 3,\nexpected: 2,');
    expect(failureIn(PYTEST)).toBe('>       assert add(1, 1) == 2\nE       assert 3 == 2\ntests/test_a.py:4: AssertionError\nFAILED tests/test_a.py::test_sum - assert 3 == 2');
  });

  it('is the same for two runs that differ only in time', () => {
    expect(failureIn(NODE.replaceAll('1.42ms', '7.9ms').replace('91.2', '80.1'))).toBe(failureIn(NODE));
  });

  it('is never longer than 600 characters', () => {
    const long = Array.from({ length: 80 }, (_, i) => `error ${i}: ${'x'.repeat(300)}`).join('\n');
    expect(failureIn(long).length).toBeLessThanOrEqual(600);
    expect(failureIn(long)).toMatch(/^error 0: x+\nerror 1: x+/);
  });

  it('is the end of the output when no line says why, and empty for no output', () => {
    expect(failureIn('one\ntwo\n\nthree')).toBe('one\ntwo\nthree');
    expect(failureIn('')).toBe('');
  });
});
