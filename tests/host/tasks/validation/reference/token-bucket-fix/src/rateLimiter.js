/**
 * Token-bucket rate limiter (one bucket per key, e.g. per API key).
 *
 * createRateLimiter({ capacity, refillPerSecond, now = () => Date.now() })
 *   - capacity: maximum tokens a bucket can hold (> 0). refillPerSecond: tokens added per
 *     second (> 0). now: clock in milliseconds, injectable for tests.
 *   - Each key gets its own bucket, which starts full.
 *   - Tokens refill continuously: after t ms a bucket has gained t / 1000 * refillPerSecond
 *     tokens, fractions included, but it never holds more than `capacity`.
 *   - Separate limiter instances never share buckets.
 *
 * limiter.take(key, cost = 1) -> { allowed, remaining, retryAfterMs }
 *   - cost must be a number > 0 and <= capacity, otherwise RangeError.
 *   - If the bucket holds at least `cost` tokens, they are removed and allowed is true.
 *     Otherwise nothing is removed and allowed is false.
 *   - remaining: whole tokens left after the call (Math.floor).
 *   - retryAfterMs: 0 when allowed; otherwise the milliseconds until the bucket will hold
 *     `cost` tokens, rounded up to a whole millisecond.
 *
 * limiter.reset(key) refills that key's bucket to capacity.
 */

export function createRateLimiter({ capacity, refillPerSecond, now = () => Date.now() }) {
  if (!(capacity > 0) || !(refillPerSecond > 0)) {
    throw new RangeError('capacity and refillPerSecond must be > 0');
  }

  // Per-instance state: limiters must never share buckets.
  const buckets = new Map();

  function bucketFor(key) {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { tokens: capacity, last: now() };
      buckets.set(key, bucket);
    }
    return bucket;
  }

  function refill(bucket) {
    const t = now();
    const elapsedSeconds = Math.max(0, t - bucket.last) / 1000;
    // Keep fractional tokens and cap at capacity.
    bucket.tokens = Math.min(capacity, bucket.tokens + elapsedSeconds * refillPerSecond);
    bucket.last = t;
  }

  return {
    take(key, cost = 1) {
      if (typeof cost !== 'number' || !(cost > 0) || cost > capacity) {
        throw new RangeError(`cost must be > 0 and <= ${capacity}`);
      }
      const bucket = bucketFor(key);
      refill(bucket);
      if (bucket.tokens >= cost) {
        bucket.tokens -= cost;
        return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterMs: 0 };
      }
      const missing = cost - bucket.tokens;
      return {
        allowed: false,
        remaining: Math.floor(bucket.tokens),
        retryAfterMs: Math.ceil((missing / refillPerSecond) * 1000),
      };
    },

    reset(key) {
      buckets.set(key, { tokens: capacity, last: now() });
    },
  };
}
