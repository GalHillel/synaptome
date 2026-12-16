/* =====================================================================
 * Provider failure classes (plan NG M11). A failed model call says what kind of failure it was, so callers retry
 * only what a retry can fix, wait as long as the provider asks, and stop at once on credentials or spending limits.
 * ===================================================================== */

export type FailureClass = 'auth' | 'quota' | 'rate-limited' | 'server' | 'bad-request' | 'timeout' | 'network' | 'cancelled' | 'unknown';

export interface ProviderFailure {
  class: FailureClass;
  /** Whether trying again (after `retryAfterMs`, when given) can succeed. */
  retryable: boolean;
  retryAfterMs?: number;
}

const QUOTA = /\b(quota|billing|insufficient[_ ](?:quota|funds|credit)|credit balance|spending limit|payment required)\b/i;
const USAGE_LIMIT = /\b(usage limit|limit reached|5-hour limit|weekly limit)\b/i;
const RATE = /\b(rate[_ -]?limit|too many requests|overloaded)\b/i;
const AUTH = /\b(unauthori[sz]ed|invalid[_ ]api[_ ]key|authentication|not logged in|forbidden|permission denied)\b/i;

/** `Retry-After` as seconds or an HTTP date; null when absent or unreadable. Capped at one hour. */
export function retryAfterMs(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const s = Number(value);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 3_600_000) : null;
}

/**
 * Classifies a failed call from its HTTP status (when there was a response), the provider's message, and its
 * Retry-After header. A subscription usage limit (Claude plan windows) is not retried: the window is hours long.
 */
export function classifyProviderFailure(f: { status?: number | null; text?: string | null; retryAfter?: string | null; timedOut?: boolean; cancelled?: boolean; networkError?: boolean }): ProviderFailure {
  const text = f.text ?? '';
  if (f.cancelled) return { class: 'cancelled', retryable: false };
  if (f.timedOut) return { class: 'timeout', retryable: true };
  if (f.networkError) return { class: 'network', retryable: true };
  const after = retryAfterMs(f.retryAfter) ?? undefined;
  const status = f.status ?? null;
  if (status === 402 || QUOTA.test(text)) return { class: 'quota', retryable: false };
  if (USAGE_LIMIT.test(text)) return { class: 'rate-limited', retryable: false };
  if (status === 401 || status === 403 || (status == null && AUTH.test(text))) return { class: 'auth', retryable: false };
  if (status === 429 || (status == null && RATE.test(text))) return { class: 'rate-limited', retryable: true, ...(after != null ? { retryAfterMs: after } : {}) };
  if (status != null && (status >= 500 || status === 408 || status === 409)) return { class: 'server', retryable: true, ...(after != null ? { retryAfterMs: after } : {}) };
  if (status != null && status >= 400) return { class: 'bad-request', retryable: false };
  return { class: 'unknown', retryable: true };
}
