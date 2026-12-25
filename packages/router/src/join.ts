import { type NearMatch, type RouteDecision, type RouteSelection, type Sys, domainById, getCapabilities, getCapability } from '@synaptome/core';
import { eligibleWhere } from './candidates';
import { FAILED_MEANING } from './gate';
import { type MeaningMatch, skillsVersion } from './meaning';
import { analyzeTask } from './index';
import { excerpt, qualifierConflict, ruledOut } from './v2';

const CLOSE_ENOUGH = 0.65;
const IN_A_SMALL_LIBRARY = 200;
const CLOSER_AS_IT_GROWS = 0.087;
const CLEARLY_CLOSEST = 3;
const CLEARLY_CLOSEST_IS_RIGHT = 0.9;
const MOST_OFFERED = 10;
const OFFERED_BESIDE = 3;
export const MEANINGS_ASKED = 30;

function fitting(sys: Sys, d: RouteDecision, matches: MeaningMatch[]): NearMatch[] {
  const text = excerpt(d.analysis.read ?? d.task);
  const names = new Set<string>();
  return getCapabilities(sys, matches.map((m) => m.capabilityId))
    .filter((c) => !qualifierConflict(c, text) && !ruledOut(c, text.toLowerCase(), d.analysis.terms))
    .filter((c) => !names.has(c.name) && names.add(c.name))
    .map((c) => ({ capabilityId: c.id, name: c.name, description: c.description, covers: [] }));
}

function selectionOf(sys: Sys, id: string, parts: number[]): RouteSelection {
  const c = getCapability(sys, id)!;
  const score = CLEARLY_CLOSEST_IS_RIGHT;
  return { capabilityId: id, name: c.name, kind: c.kind as RouteSelection['kind'], role: domainById(c.domain)?.title ?? c.domain, score, confidence: score, evidence: ['meaning'], installed: c.installedHosts.length > 0, reasons: ['much closer in meaning than any other skill'], parts };
}

const skillNames = new WeakMap<Sys, { version: string; names: string[] }>();
const spoken = (text: string) => text.toLowerCase().replaceAll('-', ' ');

function namesOf(sys: Sys): string[] {
  const version = skillsVersion(sys);
  const before = skillNames.get(sys);
  if (before?.version === version) return before.names;
  const { sql, params } = eligibleWhere(sys);
  const names = sys.db.all<{ name: string }>(`SELECT DISTINCT c.name FROM capabilities c WHERE ${sql}`, ...params).map((c) => spoken(c.name));
  skillNames.set(sys, { version, names });
  return names;
}

export function namesASkill(sys: Sys, task: string): boolean {
  const words = ` ${spoken(task)} `;
  return namesOf(sys).some((name) => words.includes(` /${name} `) || (name.includes(' ') && words.includes(` ${name} `)));
}

export function smallStep(task: string): RouteDecision {
  const intent = { kind: 'trivial', reason: 'a small step that needs no skill' } as const;
  return { task, strategy: 'small-step', analysis: { ...analyzeTask(excerpt(task)), task, intent }, selected: [], near: [], excluded: [], gaps: [], plan: [], metrics: { ms: 0, candidates: 0, qualified: 0 } };
}

export const closeEnough = (skills: number) => CLOSE_ENOUGH + CLOSER_AS_IT_GROWS * Math.log(Math.max(1, skills / IN_A_SMALL_LIBRARY));

export function joinMeaning(sys: Sys, d: RouteDecision, matches: MeaningMatch[]): RouteDecision {
  if (!matches.length || (d.analysis.intent && d.analysis.intent.kind !== 'substantive')) return d;
  const closest = matches[0];
  const offered = new Set(matches.slice(0, MOST_OFFERED).map((m) => m.capabilityId));
  const needed = closest.sentence + closest.part > closeEnough(namesOf(sys).length) || d.selected.some((s) => offered.has(s.capabilityId));
  const clear = needed && matches.length > 1 && closest.score - matches[1].score >= CLEARLY_CLOSEST && fitting(sys, d, [closest]).length > 0;
  const agreed = d.selected.filter((s) => s.capabilityId === closest.capabilityId);
  const selected = !clear ? agreed : agreed.length ? agreed.map((s) => ({ ...s, parts: closest.parts })) : [selectionOf(sys, closest.capabilityId, closest.parts)];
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
    near: needed ? fitting(sys, d, matches).filter((n) => !left.has(n.capabilityId)).slice(0, clear ? OFFERED_BESIDE : MOST_OFFERED) : [],
  };
}
