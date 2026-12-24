import { type NearMatch, type RouteDecision, type Sys, getCapability } from '@synaptome/core';
import { FAILED_MEANING } from './gate';
import type { MeaningMatch } from './meaning';
import { excerpt, qualifierConflict, ruledOut } from './v2';

const CLOSE_ENOUGH = 0.74;
const MOST_OFFERED = 10;
export const MEANINGS_ASKED = 30;

function fitting(sys: Sys, d: RouteDecision, matches: MeaningMatch[]): NearMatch[] {
  const text = excerpt(d.analysis.read ?? d.task);
  const names = new Set<string>();
  return matches
    .map((m) => getCapability(sys, m.capabilityId))
    .filter((c) => c !== null)
    .filter((c) => !qualifierConflict(c, text) && !ruledOut(c, text.toLowerCase(), d.analysis.terms))
    .filter((c) => !names.has(c.name) && names.add(c.name))
    .map((c) => ({ capabilityId: c.id, name: c.name, description: c.description, covers: [] }));
}

export function joinMeaning(sys: Sys, d: RouteDecision, matches: MeaningMatch[]): RouteDecision {
  if (!matches.length || (d.analysis.intent && d.analysis.intent.kind !== 'substantive')) return d;
  const closest = matches[0];
  const offered = new Set(matches.slice(0, MOST_OFFERED).map((m) => m.capabilityId));
  const needed = closest.sentence + closest.part > CLOSE_ENOUGH || d.selected.some((s) => offered.has(s.capabilityId));
  const selected = d.selected.filter((s) => s.capabilityId === closest.capabilityId);
  const far = d.selected.filter((s) => s.capabilityId !== closest.capabilityId);
  const left = new Set(selected.map((s) => s.capabilityId));
  const plan = d.plan
    .map((p) => ({ ...p, capabilityIds: p.capabilityIds.filter((id) => left.has(id)) }))
    .filter((p) => p.capabilityIds.length)
    .map((p, i) => ({ ...p, step: i + 1 }));
  return {
    ...d,
    selected,
    plan,
    excluded: [...far.map((s) => ({ capabilityId: s.capabilityId, name: s.name, reason: `${FAILED_MEANING} matched on words, but another skill is closer to what the task is about` })), ...d.excluded],
    near: needed ? fitting(sys, d, matches).filter((n) => !left.has(n.capabilityId)).slice(0, MOST_OFFERED) : [],
  };
}
