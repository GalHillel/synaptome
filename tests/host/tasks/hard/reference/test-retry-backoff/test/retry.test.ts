import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retry, type RetryOptions } from '../src/retry.ts';

function recorder() {
  const delays: number[] = [];
  const sleep = async (ms: number) => {
    delays.push(ms);
  };
  return { delays, sleep };
}

function failing(times: number, value = 'ok') {
  const attempts: number[] = [];
  const fn = async (attempt: number) => {
    attempts.push(attempt);
    if (attempts.length <= times) throw new Error(`fail ${attempts.length}`);
    return value;
  };
  return { fn, attempts };
}

const base = (extra: Partial<RetryOptions> = {}): RetryOptions => ({ retries: 3, baseDelayMs: 100, maxDelayMs: 10_000, ...extra });

test('resolves on first success without sleeping', async () => {
  const { delays, sleep } = recorder();
  const { fn, attempts } = failing(0, 'v');
  assert.equal(await retry(fn, base({ sleep })), 'v');
  assert.deepEqual(attempts, [1]);
  assert.deepEqual(delays, []);
});

test('makes at most retries + 1 attempts and rejects with the last error', async () => {
  const { delays, sleep } = recorder();
  const { fn, attempts } = failing(100);
  await assert.rejects(retry(fn, base({ retries: 3, sleep })), { message: 'fail 4' });
  assert.deepEqual(attempts, [1, 2, 3, 4]);
  assert.deepEqual(delays, [100, 200, 400], 'one sleep between consecutive attempts, none after the last');
});

test('succeeds on the last allowed attempt', async () => {
  const { sleep } = recorder();
  const { fn, attempts } = failing(2, 'late');
  assert.equal(await retry(fn, base({ retries: 2, sleep })), 'late');
  assert.deepEqual(attempts, [1, 2, 3]);
});

test('retries: 0 means a single attempt', async () => {
  const { delays, sleep } = recorder();
  const { fn, attempts } = failing(5);
  await assert.rejects(retry(fn, base({ retries: 0, sleep })), { message: 'fail 1' });
  assert.deepEqual(attempts, [1]);
  assert.deepEqual(delays, []);
});

test('exponential delays are capped at maxDelayMs', async () => {
  const { delays, sleep } = recorder();
  const { fn } = failing(100);
  await assert.rejects(retry(fn, { retries: 6, baseDelayMs: 50, maxDelayMs: 500, sleep }), { message: 'fail 7' });
  assert.deepEqual(delays, [50, 100, 200, 400, 500, 500]);
});

test('shouldRetry receives the error and the 1-based failed attempt; false stops immediately', async () => {
  const { delays, sleep } = recorder();
  const seen: Array<[string, number]> = [];
  const { fn, attempts } = failing(100);
  await assert.rejects(
    retry(fn, base({ retries: 5, sleep, shouldRetry: (err, attempt) => {
      seen.push([(err as Error).message, attempt]);
      return attempt < 2;
    } })),
    { message: 'fail 2' },
  );
  assert.deepEqual(seen, [['fail 1', 1], ['fail 2', 2]]);
  assert.deepEqual(attempts, [1, 2]);
  assert.deepEqual(delays, [100]);
});

test('shouldRetry false on the first failure rejects with that error without sleeping', async () => {
  const { delays, sleep } = recorder();
  const { fn, attempts } = failing(100);
  await assert.rejects(retry(fn, base({ sleep, shouldRetry: () => false })), { message: 'fail 1' });
  assert.deepEqual(attempts, [1]);
  assert.deepEqual(delays, []);
});

test('already aborted signal: fn never called, rejects with signal.reason', async () => {
  const ac = new AbortController();
  const reason = new Error('cancelled by user');
  ac.abort(reason);
  const { fn, attempts } = failing(0);
  const { sleep } = recorder();
  await assert.rejects(retry(fn, base({ signal: ac.signal, sleep })), (err) => err === reason);
  assert.deepEqual(attempts, []);
});

test('abort during a wait rejects promptly with signal.reason even if sleep ignores the signal', async () => {
  const ac = new AbortController();
  const reason = new Error('stop');
  let sleeping!: () => void;
  const entered = new Promise<void>((r) => (sleeping = r));
  const neverEnding = (_ms: number) => {
    sleeping();
    return new Promise<void>(() => {});
  };
  const { fn, attempts } = failing(100);
  const keepAlive = setTimeout(() => {}, 2000);
  const p = retry(fn, base({ signal: ac.signal, sleep: neverEnding }));
  await entered;
  ac.abort(reason);
  await assert.rejects(p, (err) => err === reason);
  clearTimeout(keepAlive);
  assert.deepEqual(attempts, [1]);
});

test('abort during a wait with a sleep that resolves later starts no further attempt', async () => {
  const ac = new AbortController();
  const reason = new Error('stop2');
  let release!: () => void;
  const slow = (_ms: number) => new Promise<void>((r) => (release = r));
  const { fn, attempts } = failing(100);
  const p = retry(fn, base({ signal: ac.signal, sleep: slow }));
  await new Promise((r) => setImmediate(r));
  ac.abort(reason);
  release();
  await assert.rejects(p, (err) => err === reason);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(attempts, [1]);
});

test('default reason is an AbortError when abort() has no argument', async () => {
  const ac = new AbortController();
  ac.abort();
  const { fn } = failing(0);
  await assert.rejects(retry(fn, base({ signal: ac.signal })), (err) => err === ac.signal.reason);
});
