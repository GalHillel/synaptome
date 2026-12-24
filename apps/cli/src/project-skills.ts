import type { Sys } from '@synaptome/core';
import { defaultStrategy } from '@synaptome/router';
import { type Materialized, eligibleForMaterialization, materializeSelection, removeWithdrawnPlaced } from './materialize';
import { type ProjectProfile, nameFitsProfile, profileProject, profileQueries } from './project-profile';

export function skillsForProject(sys: Sys, project: string): string[] {
  const profile = profileProject(project);
  const strategy = defaultStrategy(sys);
  const best = new Map<string, number>();
  for (const q of profileQueries(profile)) for (const s of strategy.route(q, {}).selected) if (nameFitsProfile(s.name, profile)) best.set(s.capabilityId, Math.max(best.get(s.capabilityId) ?? 0, Number(s.confidence ?? s.score ?? 0)));
  return [...best].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

export function preplaceForProject(sys: Sys, project: string, opts: { max?: number; now?: Date } = {}): { profile: ProjectProfile; queries: string[]; placed: Materialized[]; skipped: { capabilityId: string; reason: string }[] } {
  const max = opts.max ?? 6;
  const profile = profileProject(project);
  const queries = profileQueries(profile);
  const strategy = defaultStrategy(sys);
  const best = new Map<string, number>();
  for (const q of queries) {
    for (const s of strategy.route(q, {}).selected) {
      if (!eligibleForMaterialization(sys, s.capabilityId).ok || !nameFitsProfile(s.name, profile)) continue;
      const score = Number(s.confidence ?? s.score ?? 0);
      best.set(s.capabilityId, Math.max(best.get(s.capabilityId) ?? 0, score));
    }
  }
  const placed: Materialized[] = [];
  const skipped = removeWithdrawnPlaced(sys, project).kept;
  for (const [id] of [...best].sort((a, b) => b[1] - a[1])) {
    if (placed.length >= max) break;
    const r = materializeSelection(sys, project, [id], opts.now ?? new Date(), 'profile');
    placed.push(...r.placed);
    skipped.push(...r.skipped);
  }
  return { profile, queries, placed, skipped };
}
