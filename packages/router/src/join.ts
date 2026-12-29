import { type NearMatch, type RouteDecision, type RouteSelection, type Sys, domainById, getCapabilities, getCapability } from '@synaptome/core';
import { closestByWords, eligibleWhere, sharingWords } from './candidates';
import { FAILED_MEANING } from './gate';
import { type MeaningMatch, skillsVersion } from './meaning';
import { analyzeTask } from './index';
import { excerpt, qualifierConflict, ruledOut } from './v2';

const CLOSE_ENOUGH = 0.65;
const IN_A_SMALL_LIBRARY = 200;
const CLOSER_AS_IT_GROWS = 0.087;
const LESS_FOR_SHORT_WORK = 0.15;
const MORE_WHEN_IT_LOOKS_SMALL = 0.6;
const SURELY_WORK = -3;
const CLEARLY_CLOSEST = 3;
const CLEARLY_CLOSEST_IS_RIGHT = 0.9;
const MOST_OFFERED = 10;
const OFFERED_BESIDE = 3;
export const MEANINGS_ASKED = 30;
const ENOUGH_WORDS = 15;
const MORE_AS_IT_GROWS = 3.6;
const OFFERED_BY_WORDS = 3;
const FEW_SKILLS = 10;
const ENOUGH_SHARED = 2;

function fitting(sys: Sys, d: RouteDecision, matches: { capabilityId: string }[]): NearMatch[] {
  const text = excerpt(d.analysis.read ?? d.task);
  const names = new Set<string>();
  return getCapabilities(sys, matches.map((m) => m.capabilityId))
    .filter((c) => !qualifierConflict(c, text) && !ruledOut(c, text.toLowerCase(), d.analysis.terms))
    .filter((c) => !names.has(c.name) && names.add(c.name))
    .map((c) => ({ capabilityId: c.id, name: c.name, description: c.description }));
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

const NONE: ReadonlySet<string> = new Set();
const SHORT_WORK = { kind: 'substantive', reason: 'a short task' } as const;

const asShortWork = (smallness: number | null) => (smallness === null ? 0 : MORE_WHEN_IT_LOOKS_SMALL * Math.max(0, 1 - smallness / SURELY_WORK) - LESS_FOR_SHORT_WORK);

export const closeEnough = (skills: number) => CLOSE_ENOUGH + CLOSER_AS_IT_GROWS * Math.log(Math.max(1, skills / IN_A_SMALL_LIBRARY));

const planOf = (d: RouteDecision, left: ReadonlySet<string>) =>
  d.plan
    .map((p) => ({ ...p, capabilityIds: p.capabilityIds.filter((id) => left.has(id)) }))
    .filter((p) => p.capabilityIds.length)
    .map((p, i) => ({ ...p, step: i + 1 }));

export function joinWords(sys: Sys, d: RouteDecision): RouteDecision {
  if (d.analysis.intent && d.analysis.intent.kind !== 'substantive') return { ...d, near: [] };
  const skills = namesOf(sys).length;
  const few = skills < FEW_SKILLS;
  const found = (few ? sharingWords : closestByWords)(sys, d.analysis.terms, MOST_OFFERED);
  const enough = few ? ENOUGH_SHARED : Math.max(ENOUGH_WORDS, MORE_AS_IT_GROWS * Math.log(1 + skills));
  const closest = new Set(found.map((f) => f.capabilityId));
  const agreed = few ? d.selected : d.selected.some((s) => s.capabilityId === found[0]?.capabilityId) ? d.selected.filter((s) => closest.has(s.capabilityId)) : [];
  const left = new Set(agreed.map((s) => s.capabilityId));
  const dropped = d.selected.filter((s) => !left.has(s.capabilityId));
  return {
    ...d,
    selected: agreed,
    plan: planOf(d, left),
    excluded: [...dropped.map((s) => ({ capabilityId: s.capabilityId, name: s.name, reason: 'shares words with the task, but another skill shares more of what the task is about' })), ...d.excluded],
    near: fitting(sys, d, found.filter((f) => f.score > enough)).filter((n) => !left.has(n.capabilityId)).slice(0, OFFERED_BY_WORDS),
  };
}

export function joinMeaning(sys: Sys, d: RouteDecision, matches: MeaningMatch[], { unread = NONE, smallness = null }: { unread?: ReadonlySet<string>; smallness?: number | null } = {}): RouteDecision {
  if (!matches.length || (smallness === null && d.analysis.intent && d.analysis.intent.kind !== 'substantive')) return d;
  const closest = matches[0];
  const offered = new Set(matches.slice(0, MOST_OFFERED).map((m) => m.capabilityId));
  const needed = closest.sentence + closest.part > closeEnough(namesOf(sys).length) + asShortWork(smallness) || d.selected.some((s) => offered.has(s.capabilityId));
  const clear = needed && matches.length > 1 && closest.score - matches[1].score >= CLEARLY_CLOSEST && fitting(sys, d, [closest]).length > 0;
  const agreed = d.selected.filter((s) => s.capabilityId === closest.capabilityId);
  const byWords = d.selected.filter((s) => unread.has(s.capabilityId));
  const selected = !clear ? d.selected.filter((s) => agreed.includes(s) || byWords.includes(s)) : agreed.length ? agreed.map((s) => ({ ...s, parts: closest.parts })) : [selectionOf(sys, closest.capabilityId, closest.parts)];
  const far = d.selected.filter((s) => s.capabilityId !== closest.capabilityId && !byWords.includes(s));
  const left = new Set(selected.map((s) => s.capabilityId));
  return {
    ...d,
    analysis: smallness !== null ? { ...d.analysis, intent: SHORT_WORK } : d.analysis,
    selected,
    plan: planOf(d, left),
    excluded: [...far.map((s) => ({ capabilityId: s.capabilityId, name: s.name, reason: `${FAILED_MEANING} matched on words, but another skill is closer to what the task is about` })), ...d.excluded],
    near: needed ? [...fitting(sys, d, byWords), ...fitting(sys, d, matches)].filter((n) => !left.has(n.capabilityId)).slice(0, clear ? OFFERED_BESIDE : MOST_OFFERED) : [],
  };
}
