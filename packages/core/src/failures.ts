export type FailureClass = 'auth' | 'quota' | 'rate-limited' | 'server' | 'bad-request' | 'timeout' | 'network' | 'cancelled' | 'unknown';

export interface ProviderFailure {
  class: FailureClass;
  retryable: boolean;
  retryAfterMs?: number;
}

const QUOTA = /\b(quota|billing|insufficient[_ ](?:quota|funds|credit)|credit balance|spending limit|payment required)\b/i;
const USAGE_LIMIT = /\b(usage limit|limit reached|5-hour limit|weekly limit)\b/i;
const RATE = /\b(rate[_ -]?limit|too many requests|overloaded)\b/i;
const PER_MOMENT = /\bper[-_ ]?(sec(ond)?|min(ute)?)\b/i;
const WAIT = /\b(?:try again|retry|wait)(?: again)?(?: in| after)?:? (?:(\d+)\s*m(?:in(?:ute)?s?)?(?![a-z])\s*)?(?:(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b)?/i;
const SHORT_WAIT_MS = 10 * 60_000;
const AUTH = /\b(unauthori[sz]ed|invalid[_ ]api[_ ]key|authentication|not logged in|forbidden|permission denied)\b/i;

export function retryAfterMs(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const s = Number(value);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 3_600_000) : null;
}

function waitIn(text: string): number | null {
  const m = WAIT.exec(text);
  if (!m || (m[1] == null && m[2] == null)) return null;
  return Number(m[1] ?? 0) * 60_000 + Math.ceil(Number(m[2] ?? 0) * (/^m/i.test(m[3] ?? '') ? 1 : 1000));
}

export function classifyProviderFailure(f: { status?: number | null; text?: string | null; retryAfter?: string | null; timedOut?: boolean; cancelled?: boolean; networkError?: boolean }): ProviderFailure {
  const text = f.text ?? '';
  if (f.cancelled) return { class: 'cancelled', retryable: false };
  if (f.timedOut) return { class: 'timeout', retryable: true };
  if (f.networkError) return { class: 'network', retryable: true };
  const stated = waitIn(text);
  const after = retryAfterMs(f.retryAfter) ?? stated ?? undefined;
  const status = f.status ?? null;
  if (status != null && status >= 500) return { class: 'server', retryable: true, ...(after != null ? { retryAfterMs: after } : {}) };
  const wait = stated ?? (QUOTA.test(text) ? undefined : after);
  const passing = PER_MOMENT.test(text) || (wait != null && wait <= SHORT_WAIT_MS);
  if (passing && (status === 429 || (status == null && (RATE.test(text) || QUOTA.test(text) || USAGE_LIMIT.test(text))))) return { class: 'rate-limited', retryable: true, ...(after != null ? { retryAfterMs: after } : {}) };
  if (status === 402 || QUOTA.test(text)) return { class: 'quota', retryable: false };
  if (USAGE_LIMIT.test(text)) return { class: 'rate-limited', retryable: false };
  if (status === 401 || status === 403 || (status == null && AUTH.test(text))) return { class: 'auth', retryable: false };
  if (status === 429 || (status == null && RATE.test(text))) return { class: 'rate-limited', retryable: true, ...(after != null ? { retryAfterMs: after } : {}) };
  if (status != null && (status === 408 || status === 409)) return { class: 'server', retryable: true, ...(after != null ? { retryAfterMs: after } : {}) };
  if (status != null && status >= 400) return { class: 'bad-request', retryable: false };
  return { class: 'unknown', retryable: true };
}
