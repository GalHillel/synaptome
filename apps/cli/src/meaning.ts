import { type RouteDecision, type Sys, env, openForHook } from '@synaptome/core';
import { ENCODER } from '@synaptome/language';
import { MEANINGS_ASKED, joinMeaning, notLearnedYet } from '@synaptome/router';
import { askRanker, startRanker } from './ranker-client';

export function wakeRanker(sys: Sys, launcher = env('LAUNCHER')): boolean {
  return sys.settings().routing.meaning.enabled && startRanker(sys.home, launcher);
}

export function wakeRankerOf(home: string | undefined, launcher?: string): void {
  const sys = openForHook(home);
  if (!sys) return;
  try {
    wakeRanker(sys, launcher);
  } finally {
    sys.close();
  }
}

export async function meaningFor(sys: Sys, task: string, launcher?: string, meanwhile?: () => unknown): Promise<{ filter: (d: RouteDecision) => RouteDecision; ms: number } | null> {
  const { enabled, waitMs } = sys.settings().routing.meaning;
  if (!enabled) return null;
  const started = performance.now();
  const matches = await askRanker(sys.home, task, MEANINGS_ASKED, waitMs, meanwhile);
  if (matches) return { filter: (d) => joinMeaning(sys, d, matches, { unread: notLearnedYet(sys, ENCODER, d.selected) }), ms: Number((performance.now() - started).toFixed(1)) };
  wakeRanker(sys, launcher);
  return null;
}
