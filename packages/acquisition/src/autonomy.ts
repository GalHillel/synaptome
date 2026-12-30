import fs from 'node:fs';
import path from 'node:path';
import { AUTONOMY_MODES, type CapabilityRow, type Sys, assertMayChangeSetting, assertOwner, getCapability, getCandidate, comparablePath, defaultClaudeRoot, getPath, hashFiles, isInside, notify, parseFrontmatter, pj, realPathOf, setSetting, transitionCapability } from '@synaptome/core';
import { readHostPackage } from '@synaptome/connectors';
import { auditPackage, riskyKeys } from '@synaptome/security';
import { adoptHostCapability, hostTree } from './adopt';
import { anchorBase, anchored, anchoredAllowedToday, logAutonomy, verifyAutonomyLog } from './anchor';
import { riskClass, writeLedger } from './grants';
import { ownerWithdrawal } from './lineage';
import { type Deps, type GateOutcome, AcquisitionError, checkInstallations, install, promotionPolicy, rollback, getInstallation, uninstall } from './index';
import { codeHolder, decideByRules, deniedByPolicy, policyFacts, validatePolicySetting } from './policy';

export type Verdict = 'ALLOW' | 'DENY' | 'QUARANTINE' | 'RETRY';
export interface PolicyDecision {
  capabilityId: string;
  action: 'authorize';
  decision: Verdict;
  reasons: string[];
  evidence: Record<string, unknown>;
  kind: 'host-install' | 'discovered' | 'other';
  alreadyApproved: boolean;
}
export const POLICY_ACTOR = 'policy:autonomy';
const ACTING = new Set(['autonomous', 'extended']);

const allowedToday = (sys: Sys) => Math.max(anchoredAllowedToday(sys), sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM autonomy_log WHERE action='authorize' AND decision='ALLOW' AND substr(at,1,10)=? AND json_extract(evidence,'$.acted')=1", new Date().toISOString().slice(0, 10))!.n);
export function autonomyState(sys: Sys, o: { quick?: boolean } = {}) {
  const a = sys.settings().autonomy;
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const failures = sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM autonomy_log WHERE at >= ? AND decision='ROLLBACK'", since)!.n + sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM decision_ledger WHERE at >= ? AND action='suspend'", since)!.n;
  const tripped = failures >= a.failuresToTrip;
  const log = verifyAutonomyLog(sys, o);
  const effective = a.emergencyStop ? 'stopped' : a.mode === 'off' ? 'off' : !log.ok ? 'log-untrusted' : tripped && ACTING.has(a.mode) ? 'observe' : a.mode;
  const why = effective === 'log-untrusted' ? `the decision log failed its check (${log.reason}): nothing is authorized until the owner looks at it and accepts it at a terminal: synaptome autonomy reanchor --reason "<why>"` : null;
  const note = a.mode === 'extended' ? 'extended decides exactly like autonomous: Synaptome has no test that runs a package in isolation' : null;
  return { ...a, effective, why, note, tripped, failures24h: failures, allowedToday: allowedToday(sys), acting: ACTING.has(effective) };
}

export function setAutonomyProfile(sys: Sys, patch: Partial<ReturnType<Sys['settings']>['autonomy']>, opts: { origin: string; claudeRoot?: string }) {
  if (patch.localInventory === true && opts.claudeRoot && patch.inventoryRoots === undefined && !sys.settings().autonomy.inventoryRoots.length) patch = { ...patch, inventoryRoots: [opts.claudeRoot] };
  const cur = sys.settings().autonomy as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) assertMayChangeSetting(`autonomy.${k}`, v, cur[k], opts.origin);
  if (patch.mode !== undefined && !AUTONOMY_MODES.includes(patch.mode)) throw new Error(`autonomy mode must be one of ${AUTONOMY_MODES.join(', ')}`);
  logAutonomy(sys, { action: 'profile', decision: 'RECORDED', actor: opts.origin, origin: opts.origin, reasons: [`profile changed: ${Object.keys(patch).join(', ')}`], evidence: { patch } }, () => {
    for (const [k, v] of Object.entries(patch)) setSetting(sys.db, `autonomy.${k}`, (k === 'installRoots' || k === 'inventoryRoots') && Array.isArray(v) ? v.map((p) => (typeof p === 'string' && p.trim() ? realPathOf(p) : p)) : v);
  });
  return autonomyState(sys);
}
export function changeSetting(sys: Sys, key: string, value: unknown, opts: { origin: string; claudeRoot?: string }) {
  if (key === 'autonomy' || key.startsWith('autonomy.')) return void setAutonomyProfile(sys, (key === 'autonomy' ? value : { [key.slice('autonomy.'.length)]: value }) as any, { ...opts, claudeRoot: opts.claudeRoot ?? defaultClaudeRoot() });
  assertMayChangeSetting(key, value, getPath(sys.settings(), key), opts.origin);
  const problems = validatePolicySetting(key, value);
  if (problems.length) throw new Error(problems.join('\n'));
  setSetting(sys.db, key, value);
}
export function emergencyStop(sys: Sys, opts: { origin: string; reason?: string }) {
  logAutonomy(sys, { action: 'stop', decision: 'RECORDED', actor: opts.origin, origin: opts.origin, reasons: [opts.reason || 'emergency stop'] }, () => setSetting(sys.db, 'autonomy.emergencyStop', true));
  return autonomyState(sys);
}
export function resumeAutonomy(sys: Sys, opts: { origin: string }) {
  assertOwner(opts.origin, 'Resuming after an emergency stop');
  logAutonomy(sys, { action: 'resume', decision: 'RECORDED', actor: opts.origin, origin: opts.origin, reasons: ['resumed by the owner'] }, () => setSetting(sys.db, 'autonomy.emergencyStop', false));
  return autonomyState(sys);
}

const RISKY_PERMS = ['shell', 'network', 'credentials', 'browser', 'installation', 'configuration', 'publishing', 'api', 'write', 'delete'];

const ASKED_BY_RULE = 'policy rule requires a person: ';
function askedByRule(sys: Sys, cap: CapabilityRow): string | null {
  const match = decideByRules(sys.settings(), policyFacts(sys, cap));
  return match.effect === 'require-approval' ? `${ASKED_BY_RULE}${match.explanation}` : null;
}

export function placementRefusal(sys: Sys, cap: CapabilityRow): string | null {
  if (cap.status === 'approved') return null;
  if (ACTING.has(sys.settings().autonomy.mode)) return 'autonomous mode places only approved capabilities';
  const withdrawn = ownerWithdrawal(sys, cap);
  if (withdrawn) return withdrawn.why;
  const denied = deniedByPolicy(sys, cap);
  if (denied) return denied;
  const rule = askedByRule(sys, cap);
  if (rule) return `quarantined by policy (${rule})`;
  const last = sys.db.get<{ decision: string; reasons: string; hash: string | null }>("SELECT decision, reasons, json_extract(evidence,'$.contentHash') hash FROM autonomy_log WHERE capability_id=? AND action='authorize' AND instr(reasons, ?) = 0 ORDER BY id DESC LIMIT 1", cap.id, ASKED_BY_RULE);
  if (last && (last.decision === 'QUARANTINE' ? !last.hash || last.hash === cap.contentHash : last.decision === 'DENY' && last.hash === cap.contentHash)) return `${last.decision === 'DENY' ? 'denied' : 'quarantined'} by policy (${pj<string[]>(last.reasons, []).join('; ')})`;
  return null;
}

export function evaluateAutonomy(sys: Sys, deps: Deps, capabilityId: string, opts: { taskId?: string } = {}): PolicyDecision {
  const a = sys.settings().autonomy;
  const cap = getCapability(sys, capabilityId);
  const out = (decision: Verdict, reasons: string[], evidence: Record<string, unknown> = {}, kind: PolicyDecision['kind'] = 'other'): PolicyDecision => ({ capabilityId, action: 'authorize', decision, reasons, evidence, kind, alreadyApproved: cap?.status === 'approved' });
  if (!cap) return out('DENY', ['no such capability']);
  if (cap.status === 'approved') return out('ALLOW', ['already approved'], {}, cap.origin === 'host-inventory' ? 'host-install' : 'discovered');
  if (cap.status === 'blocked') return out('DENY', ['blocked by the security audit']);
  if (cap.status === 'rejected') return out('DENY', ['rejected: only a person reconsiders a rejection']);
  if (cap.status === 'deprecated') return out('DENY', ['deprecated']);
  const withdrawn = ownerWithdrawal(sys, cap);
  if (withdrawn) return out('DENY', [`${withdrawn.why}; only the owner approves it again`]);
  const denied = deniedByPolicy(sys, cap);
  if (denied) return out('DENY', [denied]);
  const rule = askedByRule(sys, cap);
  if (rule) return out('QUARANTINE', [rule]);

  if (cap.origin === 'host-inventory') {
    if (!a.localInventory) return out('DENY', ["host installs are outside the owner's autonomy scope (autonomy.localInventory is off)"], {}, 'host-install');
    const dir = cap.record.installLocations[0];
    let tree: ReturnType<typeof hostTree>;
    try {
      const where = realPathOf(path.dirname(dir));
      if (a.inventoryRoots.length && !a.inventoryRoots.some((r) => isInside(where, r))) return out('DENY', [`it is outside the folder the owner's scope covers (${a.inventoryRoots.join(', ')})`], {}, 'host-install');
      if (!a.inventoryRoots.length && !cap.record.platforms.includes('claude-code')) return out('DENY', [`it is in a folder of other agents (${cap.record.platforms.join(', ')}), which the owner's scope does not name; add it to autonomy.inventoryRoots`], {}, 'host-install');
      tree = hostTree(dir);
    } catch (e: any) {
      return out('DENY', [`cannot be read: ${e.message}`], {}, 'host-install');
    }
    const pkg = readHostPackage(dir);
    const audit = auditPackage({ kind: 'skill', files: pkg.files, skipped: pkg.skipped, publisher: cap.record.publisher, provenanceVerified: false, settings: sys.settings() });
    const contentHash = hashFiles(pkg.files);
    const text = pkg.files.find((f) => f.path === (cap.record.entryFile || 'SKILL.md'))?.content ?? '';
    const fm = parseFrontmatter(text).data;
    const evidence = { fingerprint: tree.fingerprint, contentHash, tier: audit.tier, critical: audit.critical, high: audit.high, licence: `${audit.licence.spdx || 'unknown'} (${audit.licence.compatible})` };
    const live = contentHash === cap.contentHash ? null : ownerWithdrawal(sys, cap, { contentHash, text, name: String(fm.name ?? '') });
    if (live) return out('DENY', [`${live.why}; only the owner approves it again`], evidence, 'host-install');
    if (audit.critical > 0 || audit.tier === 'C') return out('DENY', [`${audit.critical} critical finding(s), Tier ${audit.tier}`], evidence, 'host-install');
    if (tree.rootIsLink) return out('DENY', [`its folder is a link to ${tree.realPath}, which the owner's scope does not name`], evidence, 'host-install');
    if (tree.links.length) return out('DENY', [`${tree.links.length} symbolic link(s) inside it: their targets cannot be reviewed`], evidence, 'host-install');
    if (audit.licence.compatible === 'no') return out('DENY', [`licence ${audit.licence.spdx} is not on the allow list (never accepted automatically)`], evidence, 'host-install');
    const unread = pkg.skipped.map((s) => s.path);
    if (unread.length) return out('QUARANTINE', [`${unread.length} item(s) the audit could not read (${unread.slice(0, 3).join(', ')}): not reviewable automatically`], evidence, 'host-install');
    if (contentHash !== cap.contentHash) return out('QUARANTINE', ['its files changed since they were indexed: re-index, then it is evaluated again'], evidence, 'host-install');
    if (tree.truncated) return out('QUARANTINE', ['too large to review'], evidence, 'host-install');
    if (audit.licence.compatible !== 'yes') return out('QUARANTINE', ['licence not established: never accepted automatically; the owner may accept it by hand'], evidence, 'host-install');
    const asks = riskyKeys(fm);
    const perms = RISKY_PERMS.filter((p) => (audit.permissions as any)[p]);
    if (audit.executables.length || audit.tier !== 'A' || asks.length) return out('QUARANTINE', [`execution-capable (${[...audit.executables.slice(0, 3), ...asks].join(', ') || `Tier ${audit.tier}`}): a host skill's commands run in the host, outside any isolation Synaptome can enforce`], evidence, 'host-install');
    if (perms.length) return out('QUARANTINE', [`asks for ${perms.join(', ')}: not within an instruction-only scope`], evidence, 'host-install');
    if (audit.high > 0) return out('QUARANTINE', [`${audit.high} high finding(s)`], evidence, 'host-install');
    return budgets(sys, a, opts, out('ALLOW', ["instruction-only host install: Tier A, no findings above medium, compatible licence, no links, inside the owner's scope"], evidence, 'host-install'));
  }

  const cand = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
  const holder = cand ? codeHolder(cand) : null;
  if (!holder || !a.publishers.map((p) => p.toLowerCase()).includes(holder)) return out('DENY', [holder ? `publisher ${holder} is outside the owner's autonomy scope` : 'no verified code holder: a name a listing states is not an identity'], { holder }, 'discovered');
  if (!cap.record.provenance.verified) return out('QUARANTINE', ['provenance not verified'], { holder }, 'discovered');
  if (cap.record.license.compatible !== 'yes') return out(cap.record.license.compatible === 'no' ? 'DENY' : 'QUARANTINE', [`licence ${cap.record.license.spdx || 'unknown'} (${cap.record.license.compatible}): never accepted automatically`], { holder }, 'discovered');
  const gate = promotionPolicy(sys, deps).evaluate(cap.id, sys.settings().hosts.targets[0] ?? 'claude-code') as GateOutcome;
  const evidence = { holder, gate: gate.decision, failed: gate.checks.filter((c) => c.result === 'fail').map((c) => c.id), contentHash: cap.contentHash };
  if (gate.blockers.length) return out('DENY', [`gate blockers: ${gate.blockers.join('; ')}`], evidence, 'discovered');
  const security = gate.checks.find((c) => c.id === 'security');
  if (security?.result !== 'pass') return out('QUARANTINE', [`security check ${security?.result ?? 'missing'}`], evidence, 'discovered');
  const reviewed = gate.checks.find((c) => c.id === 'reviewed');
  if (reviewed?.result !== 'pass') return out('QUARANTINE', [`content the audit could not read: ${reviewed?.evidence ?? 'no audit recorded'}`], evidence, 'discovered');
  const rc = riskClass(sys, cap.id);
  if (rc.cls !== 'instruction-only') return out('QUARANTINE', [`${rc.cls}: ${rc.reasons.slice(0, 2).join('; ')}; a person must review it, because Synaptome has no test that runs a package in isolation`], evidence, 'discovered');
  const scope = gate.checks.filter((c) => ['deny-rules', 'publisher', 'permissions', 'tier', 'conflict'].includes(c.id) && c.result !== 'pass');
  if (scope.length) return out('QUARANTINE', scope.map((c) => `${c.id}: ${c.evidence}`), evidence, 'discovered');
  return budgets(sys, a, opts, out('ALLOW', ['instruction-only, verified provenance, compatible licence, gate without blockers, publisher in scope'], evidence, 'discovered'));
}
function budgets(sys: Sys, a: ReturnType<Sys['settings']>['autonomy'], opts: { taskId?: string }, d: PolicyDecision): PolicyDecision {
  if (allowedToday(sys) >= a.dailyBudget) return { ...d, decision: 'RETRY', reasons: [...d.reasons, `daily budget of ${a.dailyBudget} authorizations reached; retried tomorrow`] };
  if (opts.taskId) {
    const t = sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM autonomy_log WHERE action='authorize' AND decision='ALLOW' AND task_id=? AND json_extract(evidence,'$.acted')=1", opts.taskId)!.n;
    if (t >= a.perTaskBudget) return { ...d, decision: 'RETRY', reasons: [...d.reasons, `per-task budget of ${a.perTaskBudget} reached`] };
  }
  return d;
}

export function applyAutonomy(sys: Sys, deps: Deps, capabilityId: string, opts: ApplyOptions) {
  return opts.dryRun ? decide(sys, deps, capabilityId, opts) : anchored(sys, () => decide(sys, deps, capabilityId, opts));
}
interface ApplyOptions {
  origin: string;
  taskId?: string;
  dryRun?: boolean;
  checked?: boolean;
}
function decide(sys: Sys, deps: Deps, capabilityId: string, opts: ApplyOptions) {
  const st = autonomyState(sys, { quick: opts.checked });
  const d = evaluateAutonomy(sys, deps, capabilityId, opts);
  if (opts.dryRun) return { ...d, acted: false, simulated: true, effective: st.effective };
  if (st.effective === 'off') return { ...d, acted: false, simulated: false, effective: st.effective };
  const act = st.acting && d.decision === 'ALLOW' && !d.alreadyApproved;
  let decision: string = d.decision;
  const reasons = [...d.reasons];
  if (act) {
    try {
      if (d.kind === 'host-install') adoptHostCapability(sys, deps, capabilityId, { fingerprint: String(d.evidence.fingerprint), by: POLICY_ACTOR });
      else sys.db.tx(() => {
        const cap = getCapability(sys, capabilityId)!;
        transitionCapability(sys, capabilityId, 'approved', { reason: `authorized by policy (autonomy ${st.effective}): ${d.reasons.join('; ')}`, by: POLICY_ACTOR });
        writeLedger(sys, { capabilityId, version: String(cap.contentHash ?? ''), action: 'approve', permission: 'approve-static-skill', rule: 'autonomy', why: d.reasons.join('; '), evidence: [JSON.stringify(d.evidence)], changes: `${capabilityId}: registered → approved by policy (routable; nothing installed)`, undo: `synaptome reject ${capabilityId} --reason "<why>"`, actor: POLICY_ACTOR });
      });
    } catch (e: any) {
      decision = 'RETRY';
      reasons.push(`authorization did not complete: ${e.message}`);
    }
  } else if (!st.acting && d.decision === 'ALLOW' && !d.alreadyApproved) reasons.push(`not acted on: ${st.why ?? `autonomy is ${st.effective}${st.tripped ? ' (circuit breaker tripped)' : ''}`}`);
  if (!d.alreadyApproved) logAutonomy(sys, { capabilityId, action: 'authorize', decision, actor: POLICY_ACTOR, origin: opts.origin, taskId: opts.taskId, reasons, evidence: { ...d.evidence, acted: act && decision === 'ALLOW' ? 1 : 0, effective: st.effective } });
  return { ...d, decision: decision as Verdict, reasons, acted: act && decision === 'ALLOW', simulated: false, effective: st.effective };
}

export function runAutonomy(sys: Sys, deps: Deps, opts: { origin: string; dryRun?: boolean; ids?: string[]; limit?: number }) {
  const a = sys.settings().autonomy;
  const ids = opts.ids ?? sys.db.all<{ id: string }>(`SELECT id FROM capabilities WHERE status='registered' AND (${a.localInventory ? "origin='host-inventory' OR " : ''}origin='discovered') ORDER BY id LIMIT ?`, opts.limit ?? 5000).map((r) => r.id);
  const results = ids.map((id, i) => {
    try {
      return applyAutonomy(sys, deps, id, { ...opts, checked: i > 0 });
    } catch (e: any) {
      return { capabilityId: id, action: 'authorize' as const, decision: 'RETRY' as Verdict, reasons: [`could not be evaluated: ${e.message}`], evidence: {}, kind: 'other' as const, alreadyApproved: false, acted: false, simulated: !!opts.dryRun, effective: autonomyState(sys, { quick: true }).effective };
    }
  });
  const count = (v: string) => results.filter((r) => r.decision === v).length;
  return { evaluated: results.length, allow: count('ALLOW'), authorized: results.filter((r) => r.acted).length, deny: count('DENY'), quarantine: count('QUARANTINE'), retry: count('RETRY'), effective: autonomyState(sys).effective, results };
}

export function autonomyInstall(sys: Sys, deps: Deps, capabilityId: string, opts: { origin: string; host?: string; dryRun?: boolean }) {
  const st = autonomyState(sys);
  const host = opts.host ?? 'claude-code';
  const cap = getCapability(sys, capabilityId);
  const refuse = (decision: string, reason: string) => {
    if (!opts.dryRun) logAutonomy(sys, { capabilityId, action: 'install', decision, actor: POLICY_ACTOR, origin: opts.origin, reasons: [reason] });
    return { capabilityId, decision, reasons: [reason], installed: false };
  };
  if (!cap) return refuse('DENY', 'no such capability');
  if (cap.status !== 'approved') return refuse('DENY', `not approved (status ${cap.status})`);
  if (cap.origin === 'host-inventory') return { capabilityId, decision: 'ALLOW', reasons: ['already installed on the host; served from its reviewed snapshot'], installed: false };
  if (!st.acting) return refuse('DENY', `autonomy is ${st.effective}${st.why ? `: ${st.why}` : ''}`);
  const denied = deniedByPolicy(sys, cap);
  if (denied) return refuse('DENY', denied);
  const authorized = sys.db.all<{ evidence: string }>("SELECT evidence FROM autonomy_log WHERE capability_id=? AND id > ? AND action='authorize' AND decision='ALLOW' AND json_extract(evidence,'$.acted')=1 ORDER BY id DESC LIMIT 1", capabilityId, anchorBase(sys))[0];
  if (!authorized || pj<any>(authorized.evidence, {}).contentHash !== cap.contentHash) return refuse('DENY', 'not authorized by policy for this content: automatic installs are limited to what the policy engine authorized');
  if (riskClass(sys, capabilityId).cls !== 'instruction-only') return refuse('QUARANTINE', 'only instruction-only capabilities are installed automatically');
  const where = () => {
    const to = realPathOf(deps.adapters.get(host).targetFor(cap as any, 'real', sys.paths.sandboxHosts));
    const roots = st.installRoots.filter((r) => { try { return comparablePath(realPathOf(r)) === comparablePath(r); } catch { return false; } });
    if (!roots.some((r) => isInside(to, r))) throw new AcquisitionError('blocked', `target ${to} is outside the owner-authorized install roots (${roots.join(', ') || 'none'})`);
    return to;
  };
  let target: string;
  try {
    target = where();
  } catch (e: any) {
    return refuse('DENY', e instanceof AcquisitionError ? e.message : `no real target: ${e.message}`);
  }
  const movedSince = () => {
    try {
      return where() === target ? '' : 'the install target moved while it was being installed';
    } catch (e: any) {
      return String(e.message);
    }
  };
  if (opts.dryRun) return { capabilityId, decision: 'ALLOW', reasons: [`would install into ${target}`], installed: false };
  try {
    install(sys, deps, capabilityId, { host, scope: 'sandbox', by: POLICY_ACTOR });
    const moved = movedSince();
    if (moved) throw new AcquisitionError('blocked', moved);
    const real = install(sys, deps, capabilityId, { host, scope: 'real', confirmReal: true, by: POLICY_ACTOR });
    const check = checkInstallations(sys, deps).find((c) => c.id === real.id);
    const problem = movedSince() || (check && check.state !== 'ok' ? check.state : '');
    if (problem) {
      try {
        rollback(sys, deps, real.id, { force: true });
      } catch (e: any) {
        const reason = `verification failed after install (${problem}) and its files could not be taken back from ${target}: ${e.message}`;
        logAutonomy(sys, { capabilityId, action: 'install', decision: 'QUARANTINE', actor: POLICY_ACTOR, origin: opts.origin, reasons: [reason], evidence: { target } });
        notify(sys, { level: 'warning', kind: 'policy', subject: capabilityId, title: `${capabilityId} was placed on the host and needs a person`, body: reason, dedupeKey: `left:${real.id}` });
        return { capabilityId, decision: 'QUARANTINE', reasons: [reason], installed: true, installationId: real.id };
      }
      logAutonomy(sys, { capabilityId, action: 'install', decision: 'ROLLBACK', actor: POLICY_ACTOR, origin: opts.origin, reasons: [`verification failed after install (${problem}); rolled back`], evidence: { target } });
      return { capabilityId, decision: 'ROLLBACK', reasons: ['verification failed; rolled back'], installed: false };
    }
    logAutonomy(sys, { capabilityId, action: 'install', decision: 'ALLOW', actor: POLICY_ACTOR, origin: opts.origin, reasons: [`staged, installed and verified in ${target}`], evidence: { target, installationId: real.id } });
    return { capabilityId, decision: 'ALLOW', reasons: [`installed into ${target}`], installed: true, installationId: real.id };
  } catch (e: any) {
    const decision = e instanceof AcquisitionError && e.code !== 'failed' ? 'DENY' : 'ROLLBACK';
    logAutonomy(sys, { capabilityId, action: 'install', decision, actor: POLICY_ACTOR, origin: opts.origin, reasons: [`install did not complete: ${e.message}`], evidence: { target } });
    return { capabilityId, decision, reasons: [e.message], installed: false };
  }
}

export function autonomyVerifyInstalls(sys: Sys, deps: Deps, opts: { origin: string }) {
  if (!verifyAutonomyLog(sys).ok) return [];
  const ids = new Set(sys.db.all<{ id: string }>("SELECT json_extract(evidence,'$.installationId') id FROM autonomy_log WHERE action='install' AND decision='ALLOW'").map((r) => r.id));
  const out: { installationId: string; state: string; rolledBack: boolean; needsPerson?: string }[] = [];
  for (const c of checkInstallations(sys, deps)) {
    if (!ids.has(c.id)) continue;
    if (c.state === 'unreadable') {
      out.push({ installationId: c.id, state: c.state, rolledBack: false, needsPerson: c.detail });
      continue;
    }
    if (c.state === 'ok') {
      out.push({ installationId: c.id, state: 'ok', rolledBack: false });
      continue;
    }
    try {
      const installed = getInstallation(sys, c.id);
      (c.state === 'missing' || installed?.previousId || installed?.backupPath ? uninstall : rollback)(sys, deps, c.id, { force: true });
    } catch (e: any) {
      notify(sys, { level: 'warning', kind: 'policy', subject: c.capabilityId, title: `${c.capabilityId} changed on the host and was left there`, body: `${c.target}: ${e.message}`, dedupeKey: `drift:${c.id}:${c.state}` });
      out.push({ installationId: c.id, state: c.state, rolledBack: false, needsPerson: e.message });
      continue;
    }
    if (c.state === 'missing') {
      logAutonomy(sys, { capabilityId: c.capabilityId, action: 'uninstall', decision: 'RECORDED', actor: POLICY_ACTOR, origin: opts.origin, reasons: [`its files were deleted from ${c.target}; they are not put back`] });
      out.push({ installationId: c.id, state: c.state, rolledBack: false });
      continue;
    }
    logAutonomy(sys, { capabilityId: c.capabilityId, action: 'rollback', decision: 'ROLLBACK', actor: POLICY_ACTOR, origin: opts.origin, reasons: [`drift: ${c.state}`] });
    out.push({ installationId: c.id, state: c.state, rolledBack: true });
  }
  return out;
}

export function autonomyOverview(sys: Sys) {
  const n = (sql: string) => sys.db.get<{ n: number }>(sql)!.n;
  const allowed = "SELECT capability_id FROM autonomy_log WHERE action='authorize' AND decision='ALLOW' AND json_extract(evidence,'$.acted')=1";
  return {
    state: autonomyState(sys),
    discovered: n('SELECT COUNT(*) n FROM capabilities'),
    evaluated: n("SELECT COUNT(DISTINCT capability_id) n FROM autonomy_log WHERE action='authorize'"),
    autoAuthorized: n(`SELECT COUNT(*) n FROM capabilities WHERE status='approved' AND id IN (${allowed})`),
    installed: n("SELECT COUNT(DISTINCT capability_id) n FROM autonomy_log WHERE action='install' AND decision='ALLOW' AND json_extract(evidence,'$.installationId') IS NOT NULL"),
    loaded: n(`SELECT COUNT(DISTINCT capability_id) n FROM activations WHERE capability_id IN (${allowed})`),
    applied: n(`SELECT COUNT(DISTINCT capability_id) n FROM signals WHERE kind='good' AND capability_id IN (${allowed})`),
    rejected: n("SELECT COUNT(DISTINCT capability_id) n FROM autonomy_log WHERE action='authorize' AND decision='DENY'"),
    quarantined: n("SELECT COUNT(DISTINCT capability_id) n FROM autonomy_log WHERE action='authorize' AND decision='QUARANTINE'"),
    rolledBack: n("SELECT COUNT(*) n FROM autonomy_log WHERE decision='ROLLBACK'"),
    log: verifyAutonomyLog(sys),
  };
}
