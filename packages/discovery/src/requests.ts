import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { env } from '@synaptome/core';

export interface RequestScope {
  count: number;
  answers?: number;
  signal?: AbortSignal;
}

const requests = new AsyncLocalStorage<RequestScope>();
export const withRequests = <T>(scope: RequestScope, fn: () => T): T => requests.run(scope, fn);

export function countRequest(): AbortSignal | undefined {
  const scope = requests.getStore();
  if (scope) scope.count++;
  return scope?.signal;
}

export function countAnswer(): void {
  const scope = requests.getStore();
  if (scope) scope.answers = (scope.answers ?? 0) + 1;
}

const milliseconds = (name: string, fallback: number) => {
  const n = Number(env(name));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
export const scanStallMs = () => milliseconds('SCAN_STALL_MS', 15 * 60_000);
export const checkStallMs = () => Math.min(60_000, scanStallMs());
const stopMs = () => milliseconds('SCAN_STOP_MS', 10_000);
const spoken = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} minute(s)` : `${ms / 1000} s`);

export const pause = (ms: number, signal: AbortSignal) => wait(ms, undefined, { signal }).catch(() => undefined);

export function whileAnswering<T>(who: string, work: (o: { signal: AbortSignal; progress: () => void }) => Promise<T>, o: { stallMs: number; stop?: AbortSignal }): Promise<T> {
  const ended = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let stall: NodeJS.Timeout;
    let grace: NodeJS.Timeout | undefined;
    let over = false;
    const leave = (message: string) => {
      const e = new Error(message);
      done();
      ended.abort(e);
      reject(e);
    };
    const progress = () => {
      clearTimeout(stall);
      if (!over) stall = setTimeout(() => leave(`no answer from ${who} within ${spoken(o.stallMs)}`), o.stallMs);
    };
    const onStop = () => {
      grace = setTimeout(() => leave(`stopped while ${who} had not answered`), stopMs());
    };
    const done = () => {
      over = true;
      clearTimeout(stall);
      clearTimeout(grace);
      o.stop?.removeEventListener('abort', onStop);
    };
    progress();
    if (o.stop?.aborted) onStop();
    else o.stop?.addEventListener('abort', onStop, { once: true });
    Promise.resolve()
      .then(() => work({ signal: ended.signal, progress }))
      .then(
        (v) => (done(), resolve(v)),
        (e) => (done(), reject(e)),
      );
  });
}
