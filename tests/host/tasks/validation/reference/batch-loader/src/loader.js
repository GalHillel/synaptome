/**
 * Batching + caching loader.
 *
 *   const users = createLoader(async (ids) => fetchUsersByIds(ids), { maxBatchSize: 100 });
 *   const [a, b] = await Promise.all([users.load(1), users.load(2)]); // one call to batchFn
 *
 * Contract:
 *  1. `loader.load(key)` returns a Promise. All load() calls made synchronously one after
 *     another (in the same turn of the event loop) are collected and dispatched together.
 *     The batch is dispatched no later than the next macrotask (e.g. via setImmediate).
 *  2. batchFn is called with an array of unique keys, in the order each key was first
 *     requested. Several load() calls for the same key share one entry in the batch and
 *     resolve to the same value.
 *  3. batchFn(keys) must return (or resolve to) an array with exactly one result per key:
 *     result[i] belongs to keys[i]. If result[i] is an Error instance, only the promise(s)
 *     for keys[i] reject with that error; the other keys still resolve.
 *  4. If batchFn throws synchronously or its promise rejects, every key of that batch
 *     rejects with that same error.
 *  5. If batchFn's result is not an array, or its length differs from the number of keys,
 *     every key of that batch rejects with a TypeError.
 *  6. options.maxBatchSize (default: no limit) caps the number of keys per batchFn call:
 *     a larger batch is split into consecutive chunks of at most maxBatchSize keys, in
 *     request order, each sent in its own batchFn call.
 *  7. Results are cached per key (keys compared like Map keys): a later load(key) returns
 *     the cached result without calling batchFn again. Failures are NOT cached: after a
 *     key's promise rejects, the next load(key) requests it again.
 *  8. `loader.loadMany(keys)` resolves to an array with, for each key, either its value or
 *     the Error it failed with. It never rejects.
 *  9. `loader.clear(key)` forgets one key, `loader.clearAll()` forgets every key, and
 *     `loader.prime(key, value)` stores a value for a key only if that key is not cached
 *     yet. Each of these three returns the loader itself.
 */
export function createLoader(batchFn, options = {}) {
  if (typeof batchFn !== 'function') throw new TypeError('batchFn must be a function');
  const maxBatchSize = options.maxBatchSize ?? Infinity;
  if (!(maxBatchSize >= 1)) throw new RangeError('maxBatchSize must be >= 1');

  const cache = new Map(); // key -> Promise
  let queue = null; // [{ key, resolve, reject }]

  async function runBatch(entries) {
    const keys = entries.map((e) => e.key);
    let results;
    try {
      results = await batchFn(keys);
    } catch (err) {
      for (const e of entries) e.reject(err);
      return;
    }
    if (!Array.isArray(results) || results.length !== keys.length) {
      const err = new TypeError(
        `batchFn must return an array of ${keys.length} result(s), got ${Array.isArray(results) ? results.length : typeof results}`,
      );
      for (const e of entries) e.reject(err);
      return;
    }
    entries.forEach((e, i) => {
      if (results[i] instanceof Error) e.reject(results[i]);
      else e.resolve(results[i]);
    });
  }

  function dispatch() {
    const entries = queue;
    queue = null;
    for (let i = 0; i < entries.length; i += maxBatchSize) {
      runBatch(entries.slice(i, i + maxBatchSize));
    }
  }

  const loader = {
    load(key) {
      const cached = cache.get(key);
      if (cached) return cached;
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      cache.set(key, promise);
      promise.catch(() => {
        if (cache.get(key) === promise) cache.delete(key);
      });
      if (!queue) {
        queue = [];
        setImmediate(dispatch);
      }
      queue.push({ key, resolve, reject });
      return promise;
    },
    loadMany(keys) {
      return Promise.all(Array.from(keys, (k) => loader.load(k).catch((err) => err)));
    },
    clear(key) {
      cache.delete(key);
      return loader;
    },
    clearAll() {
      cache.clear();
      return loader;
    },
    prime(key, value) {
      if (!cache.has(key)) cache.set(key, Promise.resolve(value));
      return loader;
    },
  };
  return loader;
}
