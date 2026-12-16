/**
 * Run `fn(item, index)` over `items` with at most `limit` calls in flight.
 *
 * Contract:
 *  1. Resolves to an array of results in the same order as `items` (not completion order).
 *  2. Never has more than `limit` calls running at the same time, and keeps up to `limit` running
 *     while there is work left.
 *  3. `fn` is called exactly once per item, with (item, index). It may return a promise or a plain
 *     value, and it may throw synchronously.
 *  4. If any call fails (rejects or throws), the returned promise rejects with the first error and no
 *     new calls are started; calls already in flight are left to finish.
 *  5. `limit` must be an integer >= 1, otherwise the returned promise rejects with a RangeError.
 *  6. An empty `items` array resolves to [] without calling `fn`.
 */
export function mapWithConcurrency(items, limit, fn) {
  return new Promise((resolve, reject) => {
    if (!Number.isInteger(limit) || limit < 1) {
      reject(new RangeError('limit must be an integer >= 1'));
      return;
    }
    const results = new Array(items.length);
    let next = 0;
    let active = 0;
    let done = 0;
    let failed = false;

    if (items.length === 0) {
      resolve(results);
      return;
    }

    const launch = () => {
      while (!failed && active < limit && next < items.length) {
        const index = next++;
        active++;
        // Promise.resolve().then(...) turns synchronous throws and plain values into a promise.
        Promise.resolve()
          .then(() => fn(items[index], index))
          .then(
            (value) => {
              active--;
              if (failed) return;
              results[index] = value;
              done++;
              if (done === items.length) resolve(results);
              else launch();
            },
            (err) => {
              active--;
              if (failed) return;
              failed = true;
              reject(err);
            },
          );
      }
    };
    launch();
  });
}
