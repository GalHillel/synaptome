import fs from 'node:fs';
import path from 'node:path';
import { type Sys, assertMayChangeSetting, assertOwner, getCapability, getCandidate, hashFiles, j, nowIso, parseFrontmatter, pj, setSetting, sha256, transitionCapability } from '@synaptome/core';
import { readHostPackage } from '@synaptome/connectors';
import { auditPackage } from '@synaptome/security';
import { adoptHostCapability, hostTree } from './adopt';
import { codeHolder, riskClass, writeLedger } from './grants';
import { type Deps, type GateOutcome, AcquisitionError, checkInstallations, install, promotionPolicy, rollback } from './index';
import { decideByRules, policyFacts, probeIsolation } from './policy';

/* =====================================================================
 * Autonomous Policy Engine (D-075).
 *
 *   recommend (routing, agents) -> evaluate (here, deterministic, no writes) -> authorize (here) -> act (adopt /
 *   approve / install: existing code) -> verify (fingerprints, installation checks) -> record (hash-chained log)
 *
 * Nothing here reads instructions from a capability's text or metadata: the decision is a function of the audit, the
 * licence verdict, provenance, the risk class, requested permissions, the owner's scope and budgets. A capability that
 * asks to be approved, or asks for more, gains nothing. Every decision is attributed to `policy:autonomy` (never to a
 * person) and appended to a hash-chained log. The owner's scope is changed only through the owner's channel.
 * ===================================================================== */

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

/* ---------- the tamper-evident decision log ---------- */

const GENESIS = '0'.repeat(64);
const entryHash = (prev: string, e: Record<string, unknown>) => sha256(`${prev}\n${JSON.stringify(e)}`);
export function logAutonomy(sys: Sys, e: { capabilityId?: string | null; action: string; decision: string; actor: string; origin: string; taskId?: string | null; reasons: string[]; evidence?: Record<string, unknown> }) {
  return sys.db.tx(() => {
    const prev = sys.db.get<{ hash: string }>('SELECT hash FROM autonomy_log ORDER BY id DESC LIMIT 1')?.hash ?? GENESIS;
    const row = { at: nowIso(), capabilityId: e.capabilityId ?? null, action: e.action, decision: e.decision, mode: String(sys.settings().autonomy.mode), actor: e.actor, origin: e.origin, taskId: e.taskId ?? null, reasons: e.reasons, evidence: e.evidence ?? {} };
    const hash = entryHash(prev, row);
    return Number(sys.db.run('INSERT INTO autonomy_log (at, capability_id, action, decision, mode, actor, origin, task_id, reasons, evidence, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', row.at, row.capabilityId, row.action, row.decision, row.mode, row.actor, row.origin, row.taskId, j(row.reasons), j(row.evidence), prev, hash).lastInsertRowid);
  });
}
const mapLog = (r: any) => ({ id: r.id as number, at: r.at as string, capabilityId: r.capability_id as string | null, action: r.action as string, decision: r.decision as string, mode: r.mode as string, actor: r.actor as string, origin: r.origin as string, taskId: r.task_id as string | null, reasons: pj<string[]>(r.reasons, []), evidence: pj<Record<string, unknown>>(r.evidence, {}), prevHash: r.prev_hash as string, hash: r.hash as string });
export function listAutonomyLog(sys: Sys, o: { limit?: number; capabilityId?: string } = {}) {
  return sys.db.all<any>(`SELECT * FROM autonomy_log ${o.capabilityId ? 'WHERE capability_id=?' : ''} ORDER BY id DESC LIMIT ?`, ...(o.capabilityId ? [o.capabilityId] : []), o.limit ?? 100).map(mapLog);
}
/** Recomputes the chain. Detects a row edited or removed in the middle by someone who does not recompute the hashes.
 *  It does NOT detect removal of the newest rows (no external anchor), nor a rewrite by anyone able to recompute
 *  every hash (no key): tamper-evident against casual edits only (review F7). */
export function verifyAutonomyLog(sys: Sys): { ok: boolean; entries: number; brokenAt: number | null } {
  let prev = GENESIS;
  const rows = sys.db.all<any>('SELECT * FROM autonomy_log ORDER BY id').map(mapLog);
  for (const r of rows) {
    const e = { at: r.at, capabilityId: r.capabilityId, action: r.action, decision: r.decision, mode: r.mode, actor: r.actor, origin: r.origin, taskId: r.taskId, reasons: r.reasons, evidence: r.evidence };
    if (r.prevHash !== prev || r.hash !== entryHash(prev, e)) return { ok: false, entries: rows.length, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, entries: rows.length, brokenAt: null };
}

/* ---------- the owner's profile, stop and breaker ---------- */

const allowedToday = (sys: Sys) => sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM autonomy_log WHERE action='authorize' AND decision='ALLOW' AND substr(at,1,10)=? AND json_extract(evidence,'$.acted')=1", new Date().toISOString().slice(0, 10))!.n;
export function autonomyState(sys: Sys) {
  const a = sys.settings().autonomy;
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const failures = sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM autonomy_log WHERE at >= ? AND decision='ROLLBACK'", since)!.n + sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM decision_ledger WHERE at >= ? AND action='suspend'", since)!.n;
  const tripped = failures >= a.failuresToTrip;
  const effective = a.emergencyStop ? 'stopped' : a.mode === 'off' ? 'off' : tripped && ACTING.has(a.mode) ? 'observe' : a.mode;
  return { ...a, effective, tripped, failures24h: failures, allowedToday: allowedToday(sys), acting: ACTING.has(effective) };
}

/** The owner changes the profile (loosening only through the owner's channel; tightening from anywhere). */
export function setAutonomyProfile(sys: Sys, patch: Partial<ReturnType<Sys['settings']>['autonomy']>, opts: { origin: string }) {
  const cur = sys.settings().autonomy as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) assertMayChangeSetting(`autonomy.${k}`, v, cur[k], opts.origin);
  for (const [k, v] of Object.entries(patch)) setSetting(sys.db, `autonomy.${k}`, k === 'installRoots' ? (v as string[]).map((p) => path.resolve(p)) : v);
  logAutonomy(sys, { action: 'profile', decision: 'RECORDED', actor: opts.origin, origin: opts.origin, reasons: [`profile changed: ${Object.keys(patch).join(', ')}`], evidence: { patch } });
  return autonomyState(sys);
}
/** Anyone may stop it. */
export function emergencyStop(sys: Sys, opts: { origin: string; reason?: string }) {
  setSetting(sys.db, 'autonomy.emergencyStop', true);
  logAutonomy(sys, { action: 'stop', decision: 'RECORDED', actor: opts.origin, origin: opts.origin, reasons: [opts.reason || 'emergency stop'] });
  return autonomyState(sys);
}
/** Only the owner resumes. */
export function resumeAutonomy(sys: Sys, opts: { origin: string }) {
  assertOwner(opts.origin, 'Resuming after an emergency stop');
  setSetting(sys.db, 'autonomy.emergencyStop', false);
  logAutonomy(sys, { action: 'resume', decision: 'RECORDED', actor: opts.origin, origin: opts.origin, reasons: ['resumed by the owner'] });
  return autonomyState(sys);
}

/* ---------- evaluation (no writes) ---------- */

const RISKY_KEYS = ['allowed-tools', 'allowedTools', 'hooks', 'mcpServers', 'mcp', 'model', 'context']; // as riskClass
const RISKY_PERMS = ['shell', 'network', 'credentials', 'browser', 'installation', 'configuration', 'publishing', 'api', 'write', 'delete'];

/** The policy verdict for authorizing one capability. Reads only; the capability's own text is never obeyed. */
export function evaluateAutonomy(sys: Sys, deps: Deps, capabilityId: string, opts: { taskId?: string } = {}): PolicyDecision {
  const a = sys.settings().autonomy;
  const cap = getCapability(sys, capabilityId);
  const out = (decision: Verdict, reasons: string[], evidence: Record<string, unknown> = {}, kind: PolicyDecision['kind'] = 'other'): PolicyDecision => ({ capabilityId, action: 'authorize', decision, reasons, evidence, kind, alreadyApproved: cap?.status === 'approved' });
  if (!cap) return out('DENY', ['no such capability']);
  if (cap.status === 'approved') return out('ALLOW', ['already approved'], {}, cap.origin === 'host-inventory' ? 'host-install' : 'discovered');
  if (cap.status === 'blocked') return out('DENY', ['blocked by the security audit']);
  if (cap.status === 'rejected') return out('DENY', ['rejected: only a person reconsiders a rejection']);
  if (cap.status === 'deprecated') return out('DENY', ['deprecated']);
  // D-076 (review F6): what the owner revoked, or an automatic approval the owner undid, only the owner re-approves.
  if ((cap.record as any).adoption?.revokedAt) return out('DENY', [`its approval was revoked by ${(cap.record as any).adoption.revokedBy}: only the owner approves it again`]);
  if (sys.db.get("SELECT 1 FROM decision_ledger WHERE capability_id=? AND action='approve' AND undone_at IS NOT NULL", capabilityId)) return out('DENY', ['an automatic approval of it was undone by the owner: only the owner approves it again']);
  const pol = sys.settings().policy;
  if (pol.denyPublishers.map((p) => p.toLowerCase()).includes(String(cap.record.publisher).toLowerCase()) || pol.denyNamePatterns.some((p) => { try { return new RegExp(p, 'i').test(cap.name); } catch { return false; } })) return out('DENY', ['a deny rule matches its publisher or name']);
  const source = cap.candidateId ? sys.db.get<{ source_id: string }>('SELECT source_id FROM candidates WHERE id = ?', cap.candidateId)?.source_id ?? null : null;
  const rule = decideByRules(sys.settings(), policyFacts(cap, source));
  if (rule.effect === 'deny') return out('DENY', [`policy rule: ${rule.explanation}`]);
  if (rule.effect === 'require-approval') return out('QUARANTINE', [`policy rule requires a person: ${rule.explanation}`]);

  if (cap.origin === 'host-inventory') {
    if (!a.localInventory) return out('DENY', ["host installs are outside the owner's autonomy scope (autonomy.localInventory is off)"], {}, 'host-install');
    const dir = cap.record.installLocations[0];
    let tree: ReturnType<typeof hostTree>;
    try {
      tree = hostTree(dir);
    } catch (e: any) {
      return out('DENY', [`cannot be read: ${e.message}`], {}, 'host-install');
    }
    const pkg = readHostPackage(dir);
    const audit = auditPackage({ kind: 'skill', files: pkg.files, skipped: pkg.skipped, publisher: cap.record.publisher, provenanceVerified: false, settings: sys.settings() });
    const contentHash = hashFiles(pkg.files);
    const fm = parseFrontmatter(pkg.files.find((f) => f.path === (cap.record.entryFile || 'SKILL.md'))?.content ?? '').data;
    const evidence = { fingerprint: tree.fingerprint, contentHash, tier: audit.tier, critical: audit.critical, high: audit.high, licence: `${audit.licence.spdx || 'unknown'} (${audit.licence.compatible})` };
    if (audit.critical > 0 || audit.tier === 'C') return out('DENY', [`${audit.critical} critical finding(s), Tier ${audit.tier}`], evidence, 'host-install');
    if (tree.links.length) return out('DENY', [`${tree.links.length} symbolic link(s) inside it: their targets cannot be reviewed`], evidence, 'host-install');
    if (audit.licence.compatible === 'no') return out('DENY', [`licence ${audit.licence.spdx} is not on the allow list (never accepted automatically)`], evidence, 'host-install');
    // D-077 (review 2, M2): content the audit could not read (binaries, oversized files, node_modules, .git) is not
    // reviewed content; policy never allows what it cannot see.
    const unread = [...pkg.skipped.map((s) => s.path), ...['node_modules', '.git'].filter((d) => fs.existsSync(path.join(dir, d)))];
    if (unread.length) return out('QUARANTINE', [`${unread.length} item(s) the audit could not read (${unread.slice(0, 3).join(', ')}): not reviewable automatically`], evidence, 'host-install');
    // D-077 (review 2, M5): a revocation follows the content, so a copy elsewhere is not a way around it.
    const revokedSame = sys.db.get<{ id: string }>("SELECT id FROM capabilities WHERE json_extract(record,'$.adoption.revokedAt') IS NOT NULL AND json_extract(record,'$.adoption.contentHash')=?", contentHash);
    if (revokedSame) return out('DENY', [`the owner revoked this exact content (as ${revokedSame.id}): only the owner approves it again`], evidence, 'host-install');
    if (contentHash !== cap.contentHash) return out('QUARANTINE', ['its files changed since they were indexed: re-index, then it is evaluated again'], evidence, 'host-install');
    if (tree.truncated) return out('QUARANTINE', ['too large to review'], evidence, 'host-install');
    if (audit.licence.compatible !== 'yes') return out('QUARANTINE', ['licence not established: never accepted automatically; the owner may accept it by hand'], evidence, 'host-install');
    const asks = RISKY_KEYS.filter((k) => fm[k] != null);
    const perms = RISKY_PERMS.filter((p) => (audit.permissions as any)[p]);
    if (audit.executables.length || audit.tier !== 'A' || asks.length) return out('QUARANTINE', [`execution-capable (${[...audit.executables.slice(0, 3), ...asks].join(', ') || `Tier ${audit.tier}`}): a host skill's commands run in the host, outside any isolation Synaptome can enforce`], evidence, 'host-install');
    if (perms.length) return out('QUARANTINE', [`asks for ${perms.join(', ')}: not within an instruction-only scope`], evidence, 'host-install');
    if (audit.high > 0) return out('QUARANTINE', [`${audit.high} high finding(s)`], evidence, 'host-install');
    return budgets(sys, a, opts, out('ALLOW', ["instruction-only host install: Tier A, no findings above medium, compatible licence, no links, inside the owner's scope"], evidence, 'host-install'));
  }

  // Discovered capabilities: the existing promotion gate, plus scope and provenance.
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
  const rc = riskClass(sys, cap.id);
  if (rc.cls !== 'instruction-only') {
    const iso = probeIsolation();
    return out('QUARANTINE', [`${rc.cls}: ${rc.reasons.slice(0, 2).join('; ')}${a.mode === 'extended' && !iso.available ? '; extended mode needs a verified isolation provider and none is available' : ''}`], evidence, 'discovered');
  }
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

/* ---------- authorization (acts only in autonomous or extended mode, never in a dry run) ---------- */

export function applyAutonomy(sys: Sys, deps: Deps, capabilityId: string, opts: { origin: string; taskId?: string; dryRun?: boolean }) {
  const st = autonomyState(sys);
  const d = evaluateAutonomy(sys, deps, capabilityId, opts);
  if (opts.dryRun) return { ...d, acted: false, simulated: true, effective: st.effective };
  if (st.effective === 'off') return { ...d, acted: false, simulated: false, effective: st.effective };
  const act = st.acting && d.decision === 'ALLOW' && !d.alreadyApproved;
  let decision: string = d.decision;
  const reasons = [...d.reasons];
  if (act) {
    try {
      if (d.kind === 'host-install') adoptHostCapability(sys, deps, capabilityId, { fingerprint: String(d.evidence.fingerprint), by: POLICY_ACTOR });
      else {
        const cap = getCapability(sys, capabilityId)!;
        transitionCapability(sys, capabilityId, 'approved', { reason: `authorized by policy (autonomy ${st.effective}): ${d.reasons.join('; ')}`, by: POLICY_ACTOR });
        writeLedger(sys, { capabilityId, version: String(cap.contentHash ?? ''), action: 'approve', permission: 'approve-static-skill', rule: 'autonomy', why: d.reasons.join('; '), evidence: [JSON.stringify(d.evidence)], changes: `${capabilityId}: registered → approved by policy (routable; nothing installed)`, undo: `synaptome reject ${capabilityId} --reason "<why>"`, actor: POLICY_ACTOR });
      }
    } catch (e: any) {
      decision = 'RETRY';
      reasons.push(`authorization did not complete: ${e.message}`);
    }
  } else if (!st.acting && d.decision === 'ALLOW' && !d.alreadyApproved) reasons.push(`not acted on: autonomy is ${st.effective}${st.tripped ? ' (circuit breaker tripped)' : ''}`);
  if (!d.alreadyApproved) logAutonomy(sys, { capabilityId, action: 'authorize', decision, actor: POLICY_ACTOR, origin: opts.origin, taskId: opts.taskId, reasons, evidence: { ...d.evidence, acted: act && decision === 'ALLOW' ? 1 : 0, effective: st.effective } });
  return { ...d, decision: decision as Verdict, reasons, acted: act && decision === 'ALLOW', simulated: false, effective: st.effective };
}

/** Evaluates (and, when acting, authorizes) every registered capability in scope. */
export function runAutonomy(sys: Sys, deps: Deps, opts: { origin: string; dryRun?: boolean; ids?: string[]; limit?: number }) {
  const a = sys.settings().autonomy;
  const ids = opts.ids ?? sys.db.all<{ id: string }>(`SELECT id FROM capabilities WHERE status='registered' AND (${a.localInventory ? "origin='host-inventory' OR " : ''}origin='discovered') ORDER BY id LIMIT ?`, opts.limit ?? 5000).map((r) => r.id);
  const results = ids.map((id) => applyAutonomy(sys, deps, id, opts));
  const count = (v: string) => results.filter((r) => r.decision === v).length;
  return { evaluated: results.length, allow: count('ALLOW'), authorized: results.filter((r) => r.acted).length, deny: count('DENY'), quarantine: count('QUARANTINE'), retry: count('RETRY'), effective: autonomyState(sys).effective, results };
}

/* ---------- installation into an owner-authorized root, verified, rolled back on failure ---------- */

export function autonomyInstall(sys: Sys, deps: Deps, capabilityId: string, opts: { origin: string; host?: string; dryRun?: boolean }) {
  const st = autonomyState(sys);
  const host = opts.host ?? 'claude-code';
  const cap = getCapability(sys, capabilityId);
  const refuse = (decision: string, reason: string) => {
    if (!opts.dryRun) logAutonomy(sys, { capabilityId, action: 'install', decision, actor: POLICY_ACTOR, origin: opts.origin, reasons: [reason] });
    return { capabilityId, decision, reasons: [reason], installed: false };
  };
  if (!cap) return refuse('DENY', 'no such capability');
  if (cap.origin === 'host-inventory') return { capabilityId, decision: 'ALLOW', reasons: ['already installed on the host; served from its reviewed snapshot'], installed: false };
  if (cap.status !== 'approved') return refuse('DENY', `not approved (status ${cap.status})`);
  if (!st.acting) return refuse('DENY', `autonomy is ${st.effective}`);
  // D-076 (review F3): the engine installs only what it authorized itself, for this exact content; an approval made
  // anywhere else is not a reason for an automatic install (the owner installs those by hand).
  const authorized = sys.db.all<{ evidence: string }>("SELECT evidence FROM autonomy_log WHERE capability_id=? AND action='authorize' AND decision='ALLOW' AND json_extract(evidence,'$.acted')=1 ORDER BY id DESC LIMIT 1", capabilityId)[0];
  if (!authorized || pj<any>(authorized.evidence, {}).contentHash !== cap.contentHash) return refuse('DENY', 'not authorized by policy for this content: automatic installs are limited to what the policy engine authorized');
  if (riskClass(sys, capabilityId).cls !== 'instruction-only') return refuse('QUARANTINE', 'only instruction-only capabilities are installed automatically');
  let target: string;
  try {
    target = path.resolve(deps.adapters.get(host).targetFor(cap as any, 'real', sys.paths.sandboxHosts));
  } catch (e: any) {
    return refuse('DENY', `no real target: ${e.message}`);
  }
  // D-077 (review 2, L7): compare real paths, so a junction or link inside an authorized root cannot point elsewhere.
  const real = (p: string): string => {
    const missing: string[] = [];
    let cur = path.resolve(p);
    while (!fs.existsSync(cur) && path.dirname(cur) !== cur) (missing.unshift(path.basename(cur)), (cur = path.dirname(cur)));
    return path.join(fs.realpathSync.native(cur), ...missing).toLowerCase();
  };
  const roots = st.installRoots.map(real);
  target = real(target);
  if (!roots.some((r) => target === r || target.startsWith(r + path.sep))) return refuse('DENY', `target ${target} is outside the owner-authorized install roots (${roots.join(', ') || 'none'})`);
  if (opts.dryRun) return { capabilityId, decision: 'ALLOW', reasons: [`would install into ${target}`], installed: false };
  try {
    install(sys, deps, capabilityId, { host, scope: 'sandbox', by: POLICY_ACTOR });
    const real = install(sys, deps, capabilityId, { host, scope: 'real', confirmReal: true, by: POLICY_ACTOR });
    const check = checkInstallations(sys, deps).find((c) => c.id === real.id);
    if (check && check.state !== 'ok') {
      rollback(sys, deps, real.id, { force: true });
      logAutonomy(sys, { capabilityId, action: 'install', decision: 'ROLLBACK', actor: POLICY_ACTOR, origin: opts.origin, reasons: [`verification failed after install (${check.state}); rolled back`], evidence: { target } });
      return { capabilityId, decision: 'ROLLBACK', reasons: ['verification failed; rolled back'], installed: false };
    }
    logAutonomy(sys, { capabilityId, action: 'install', decision: 'ALLOW', actor: POLICY_ACTOR, origin: opts.origin, reasons: [`staged, installed and verified in ${target}`], evidence: { target, installationId: real.id } });
    return { capabilityId, decision: 'ALLOW', reasons: [`installed into ${target}`], installed: true, installationId: real.id };
  } catch (e: any) {
    const decision = e instanceof AcquisitionError && ['budget', 'conflict'].includes(e.code) ? 'DENY' : 'ROLLBACK';
    logAutonomy(sys, { capabilityId, action: 'install', decision, actor: POLICY_ACTOR, origin: opts.origin, reasons: [`install did not complete: ${e.message}`], evidence: { target } });
    return { capabilityId, decision, reasons: [e.message], installed: false };
  }
}

/** Re-verifies what policy installed; anything that no longer matches is rolled back (drift). */
export function autonomyVerifyInstalls(sys: Sys, deps: Deps, opts: { origin: string }) {
  const ids = new Set(sys.db.all<{ id: string }>("SELECT json_extract(evidence,'$.installationId') id FROM autonomy_log WHERE action='install' AND decision='ALLOW'").map((r) => r.id));
  const out: { installationId: string; state: string; rolledBack: boolean }[] = [];
  for (const c of checkInstallations(sys, deps)) {
    if (!ids.has(c.id)) continue;
    if (c.state === 'ok') {
      out.push({ installationId: c.id, state: 'ok', rolledBack: false });
      continue;
    }
    rollback(sys, deps, c.id, { force: true });
    logAutonomy(sys, { capabilityId: c.capabilityId, action: 'rollback', decision: 'ROLLBACK', actor: POLICY_ACTOR, origin: opts.origin, reasons: [`drift: ${c.state}`] });
    out.push({ installationId: c.id, state: c.state, rolledBack: true });
  }
  return out;
}

/** Counts per stage for the Autonomous Operations view. */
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
