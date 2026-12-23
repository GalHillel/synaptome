import { type Deps, applyAutonomy, autonomyState, logAutonomy } from '@synaptome/acquisition';
import { type Sys, getCapability, sha256 } from '@synaptome/core';
import { defaultStrategy, routeTask } from './index';

export function autonomyForTask(sys: Sys, deps: Deps, task: string, opts: { origin: string; dryRun?: boolean; host?: string }) {
  const taskId = `t-${sha256(task.trim().toLowerCase().replace(/\s+/g, ' ')).slice(0, 12)}`;
  const registered = new Set(sys.db.all<{ id: string }>("SELECT id FROM capabilities WHERE status='registered'").map((r) => r.id));
  const proposal = defaultStrategy(sys, { assumeEligible: registered }).route(task);
  const proposed = proposal.selected.map((s) => s.capabilityId);
  if (!opts.dryRun) logAutonomy(sys, { action: 'proposal', decision: 'RECORDED', actor: 'router', origin: opts.origin, taskId, reasons: [proposed.length ? `proposed ${proposed.join(', ')}` : 'nothing proposed'] });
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
