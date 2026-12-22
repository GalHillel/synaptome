import { type Deps, applyAutonomy, autonomyState, logAutonomy } from '@synaptome/acquisition';
import { type Sys, getCapability, sha256 } from '@synaptome/core';
import { routeTask } from './index';
import { evidenceStrategy } from './v2';

/**
 * One task, end to end inside the owner's scope (D-075):
 *   1. propose: route as if every registered capability were eligible (a recommendation; nothing is served from it);
 *   2. decide: the policy engine evaluates each proposed capability that is not approved yet and, when acting,
 *      authorizes those that meet policy (per-task and daily budgets apply);
 *   3. route: the normal route, which in autonomous mode serves only approved capabilities, is what the host gets.
 * The router never authorizes anything itself; the proposal is recorded as a proposal.
 */
export function autonomyForTask(sys: Sys, deps: Deps, task: string, opts: { origin: string; dryRun?: boolean; host?: string }) {
  // The same task is the same id on every call and surface, so its budget binds across calls (D-079).
  const taskId = `t-${sha256(task.trim().toLowerCase().replace(/\s+/g, ' ')).slice(0, 12)}`;
  const registered = new Set(sys.db.all<{ id: string }>("SELECT id FROM capabilities WHERE status='registered'").map((r) => r.id));
  const proposal = evidenceStrategy(sys, { assumeEligible: registered }).route(task);
  const proposed = proposal.selected.map((s) => s.capabilityId);
  if (!opts.dryRun) logAutonomy(sys, { action: 'proposal', decision: 'RECORDED', actor: 'router', origin: opts.origin, taskId, reasons: [proposed.length ? `proposed ${proposed.join(', ')}` : 'nothing proposed'], evidence: { task: task.slice(0, 300) } });
  const decisions = proposed.filter((id) => getCapability(sys, id)?.status !== 'approved').map((id) => applyAutonomy(sys, deps, id, { origin: opts.origin, taskId, dryRun: opts.dryRun }));
  const final = opts.dryRun ? null : routeTask(sys, task, { origin: opts.origin, host: opts.host });
  return {
    taskId,
    effective: autonomyState(sys).effective,
    proposed,
    decisions: decisions.map((d) => ({ capabilityId: d.capabilityId, decision: d.decision, acted: d.acted, reasons: d.reasons })),
    served: final ? final.selected.map((s) => ({ capabilityId: s.capabilityId, confidence: s.confidence })) : [],
    decisionId: final?.id ?? null,
  };
}
