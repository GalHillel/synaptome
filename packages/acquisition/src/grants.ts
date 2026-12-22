import crypto from 'node:crypto';
import { type Sys, emit, getCandidate, getCapability, notify, nowIso, parseFrontmatter, transitionCapability } from '@synaptome/core';
import { readCapabilityEntry } from './index';
import { ownerWithdrawal, withdrawCopies } from './lineage';

/* =====================================================================
 * Policy engine (plan NG §5, M6): staged decisions, six separate permissions, standing grants, a decision ledger.
 *
 * Stages 1–10 are facts about a capability version; 11–15 are permissions, granted by a standing grant the owner
 * configured or by a person. Nothing beyond indexing and quarantine is automatic without a grant: the default is to
 * ask. A grant names its permissions, publishers, projects, risk classes, daily budget and expiry; it is listed and
 * revocable. Every automatic action writes the decision ledger (what, why it qualified, which rule, evidence, changes,
 * undo command). A new version that differs materially drops back and is decided again; feedback never lifts a block.
 * ===================================================================== */

export const GRANT_PERMISSIONS = ['approve-static-skill', 'materialize-skill', 'stage-executable', 'install-mcp', 'auto-upgrade'] as const;
export type GrantPermission = (typeof GRANT_PERMISSIONS)[number];
/** The six permissions of plan §5; index-metadata is always on, invocation stays with the host's own prompts. */
export const PERMISSIONS_6 = [
  { id: 'index-metadata', label: '(a) index metadata', grantable: false, note: 'always on for permitted sources' },
  { id: 'approve-static-skill', label: '(b) approve an instruction-only skill for recommendation and routing', grantable: true, note: '' },
  { id: 'materialize-skill', label: '(c) materialise it as a native skill in a named project', grantable: true, note: '' },
  { id: 'stage-executable', label: '(d) stage an executable in a verified isolation provider', grantable: true, note: 'no verified provider on this machine: inert' },
  { id: 'install-mcp', label: '(e) install an MCP server live in a named project', grantable: true, note: 'requires (d) to have passed: inert while (d) is unavailable' },
  { id: 'invoke', label: "(f) invocation of an installed server's tools", grantable: false, note: "governed by Claude Code's own permission prompts; never pre-approved" },
] as const;

/** Preset templates (plan §5). Choosing one shows every rule; the owner still names publishers, projects, budget and expiry. */
export const PRESETS: Record<'conservative' | 'balanced' | 'advanced', { permissions: GrantPermission[]; riskClasses: string[]; rules: string[] }> = {
  conservative: { permissions: [], riskClasses: [], rules: ['nothing beyond metadata and quarantine is automatic; every approval asks'] },
  balanced: {
    permissions: ['approve-static-skill', 'materialize-skill', 'auto-upgrade'],
    riskClasses: ['instruction-only'],
    rules: [
      '(b) instruction-only skills from the named publishers are approved for recommendation and routing when every gate check passes',
      '(c) such skills may be materialised into the named projects',
      'automatic upgrade of something already auto-approved when publisher, licence, permissions and dependencies are unchanged and the audit passes again',
      'everything with scripts, hooks, MCP, credentials, shell, network or an unlisted publisher still asks',
    ],
  },
  advanced: {
    permissions: ['approve-static-skill', 'materialize-skill', 'auto-upgrade', 'stage-executable', 'install-mcp'],
    riskClasses: ['instruction-only', 'isolated-executable'],
    rules: [
      'as Balanced, plus (d) staging executables and (e) installing MCP servers that passed isolation testing, are pinned with a hash, need no credentials and run no install scripts',
      'no isolation provider is verified on this machine, so (d) and (e) stay inert here',
    ],
  },
};

export interface StandingGrant {
  id: string;
  preset: string;
  permissions: GrantPermission[];
  publishers: string[];
  projects: string[];
  riskClasses: string[];
  kinds: string[];
  dailyBudget: number;
  expiresAt: string;
  createdAt: string;
  createdBy: string;
  revokedAt: string | null;
  revokeReason: string | null;
}

const pj = <T>(s: string | null | undefined, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};
const mapGrant = (r: any): StandingGrant => ({
  id: r.id, preset: r.preset, permissions: pj(r.permissions, []), publishers: pj(r.publishers, []), projects: pj(r.projects, []), riskClasses: pj(r.risk_classes, []), kinds: pj(r.kinds, []),
  dailyBudget: r.daily_budget, expiresAt: r.expires_at, createdAt: r.created_at, createdBy: r.created_by, revokedAt: r.revoked_at, revokeReason: r.revoke_reason,
});

export class PolicyError extends Error {}

/** A grant from a preset template and the owner's choices; refused when it is not bounded. */
export function createGrant(sys: Sys, o: { preset: keyof typeof PRESETS; publishers: string[]; projects?: string[]; dailyBudget?: number; days?: number; by: string; now?: Date }): StandingGrant {
  const preset = PRESETS[o.preset];
  if (!preset) throw new PolicyError(`unknown preset "${o.preset}" (conservative, balanced, advanced)`);
  const publishers = [...new Set(o.publishers.map((p) => p.trim().toLowerCase()).filter(Boolean))];
  if (!publishers.length && preset.permissions.length) throw new PolicyError('a grant must name the publishers it covers (no grant covers every publisher)');
  const days = o.days ?? 30;
  if (!(days >= 1 && days <= 365)) throw new PolicyError('a grant expires within 1 to 365 days');
  const budget = o.dailyBudget ?? 10;
  if (!(budget >= 1 && budget <= 100)) throw new PolicyError('the daily budget is 1 to 100 automatic decisions');
  const now = o.now ?? new Date();
  const g: StandingGrant = {
    id: `grant-${crypto.randomBytes(4).toString('hex')}`, preset: o.preset, permissions: preset.permissions, publishers, projects: o.projects ?? [], riskClasses: preset.riskClasses,
    kinds: ['skill', 'agent', 'prompt', 'subagent'], dailyBudget: budget, expiresAt: new Date(now.getTime() + days * 864e5).toISOString(), createdAt: now.toISOString(), createdBy: o.by, revokedAt: null, revokeReason: null,
  };
  sys.db.run('INSERT INTO standing_grants (id, preset, permissions, publishers, projects, risk_classes, kinds, daily_budget, expires_at, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    g.id, g.preset, JSON.stringify(g.permissions), JSON.stringify(g.publishers), JSON.stringify(g.projects), JSON.stringify(g.riskClasses), JSON.stringify(g.kinds), g.dailyBudget, g.expiresAt, g.createdAt, g.createdBy);
  emit(sys.db, 'policy.grant-created', g.id, { preset: g.preset, publishers: g.publishers, expiresAt: g.expiresAt, by: o.by }, o.by);
  return g;
}
export function listGrants(sys: Sys, o: { all?: boolean } = {}): StandingGrant[] {
  return sys.db.all<any>(`SELECT * FROM standing_grants ${o.all ? '' : 'WHERE revoked_at IS NULL'} ORDER BY created_at DESC`).map(mapGrant);
}
export function revokeGrant(sys: Sys, id: string, by: string, reason: string) {
  if (!reason.trim()) throw new PolicyError('a reason is required to revoke a grant');
  const n = sys.db.run('UPDATE standing_grants SET revoked_at=?, revoke_reason=? WHERE id=? AND revoked_at IS NULL', nowIso(), reason, id).changes;
  if (!Number(n)) throw new PolicyError(`no active grant "${id}"`);
  emit(sys.db, 'policy.grant-revoked', id, { by, reason }, by);
}

/* ---------- what a capability version is ---------- */

/**
 * Instruction-only (plan §5, permission b): no scripts or executables (Tier A), no `allowed-tools`, `hooks`,
 * `mcpServers` or `model` keys in its frontmatter, no finding that it widens permissions, fetches or runs remote
 * content, exfiltrates or hides content, and a compatible licence.
 */
export function riskClass(sys: Sys, capId: string): { cls: 'instruction-only' | 'executable' | 'unknown'; reasons: string[] } {
  const cap = getCapability(sys, capId);
  if (!cap) return { cls: 'unknown', reasons: ['no capability'] };
  const reasons: string[] = [];
  if (cap.record.security.tier !== 'A') reasons.push(`Tier ${cap.record.security.tier} (scripts, hooks, MCP or install steps)`);
  if ((cap.record.executables?.length ?? 0) > 0) reasons.push(`${cap.record.executables.length} executable file(s)`);
  const fm = parseFrontmatter(readCapabilityEntry(sys, capId)?.content ?? '').data;
  for (const k of ['allowed-tools', 'allowedTools', 'hooks', 'mcpServers', 'mcp', 'model', 'context']) if (fm[k] != null) reasons.push(`frontmatter declares "${k}"`);
  const audit = sys.db.get<{ findings: string }>('SELECT findings FROM audits WHERE content_hash=? ORDER BY id DESC LIMIT 1', cap.contentHash);
  const risky = pj<any[]>(audit?.findings, []).filter((f) => ['injection', 'exfiltration', 'execution', 'network', 'obfuscation', 'credentials'].includes(f.category) && f.severity !== 'info');
  for (const f of risky.slice(0, 3)) reasons.push(`${f.category}: ${f.message}`);
  if (!audit) reasons.push('no audit of this version');
  if (cap.record.license.compatible !== 'yes') reasons.push(`licence ${cap.record.license.spdx || 'unknown'} not confirmed compatible`);
  if (!['skill', 'agent', 'prompt', 'subagent'].includes(cap.kind)) reasons.push(`kind ${cap.kind} is not instruction-only`);
  return { cls: reasons.length ? (cap.record.security.tier === 'A' ? 'unknown' : 'executable') : 'instruction-only', reasons };
}

/**
 * Who holds the code (plan NG M12, D-062): the identity recorded at discovery when it is the repository owner or a
 * registry-verified namespace; otherwise the owner of the candidate's repository. A publisher name a listing merely
 * states (an aggregator saying "by anthropics" for code in someone else's repository) is not an identity: null.
 */
export function codeHolder(cand: { repo?: string | null; publisherKey?: string | null }): string | null {
  const key = cand.publisherKey && !cand.publisherKey.startsWith('name:') ? cand.publisherKey : cand.repo && /^[\w.-]+\/[\w.-]+$/.test(cand.repo) ? `github:${cand.repo.split('/')[0]}` : null;
  return key ? key.slice(key.indexOf(':') + 1).toLowerCase() : null;
}

/** The active grant covering a permission for this capability, within its budget; or why none does. */
export function grantCovering(sys: Sys, capId: string, permission: GrantPermission, now = new Date()): { grant: StandingGrant | null; why: string } {
  const cap = getCapability(sys, capId);
  if (!cap) return { grant: null, why: 'no capability' };
  const cand = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
  // A grant names publishers the owner trusts; it covers only code those publishers hold, never a name a listing states.
  const holder = cand ? codeHolder(cand) : String(cap.record.publisher ?? '').toLowerCase() || null;
  const names = new Set(holder ? [holder] : []);
  const active = listGrants(sys).filter((g) => Date.parse(g.expiresAt) > now.getTime() && g.permissions.includes(permission));
  if (!active.length) return { grant: null, why: `no standing grant includes ${permission} (the default is to ask)` };
  const rc = riskClass(sys, capId);
  for (const g of active) {
    if (!g.publishers.some((p) => names.has(p))) continue;
    if (!g.kinds.includes(cap.kind)) continue;
    if (!g.riskClasses.includes(rc.cls)) return { grant: null, why: `${g.id} covers ${g.riskClasses.join(', ') || 'no risk class'}; this version is ${rc.cls}${rc.reasons.length ? ` (${rc.reasons.slice(0, 2).join('; ')})` : ''}` };
    const today = now.toISOString().slice(0, 10);
    const used = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM decision_ledger WHERE rule=? AND substr(at, 1, 10)=? AND undone_at IS NULL', g.id, today)!.n;
    if (used >= g.dailyBudget) return { grant: null, why: `${g.id} reached its daily budget of ${g.dailyBudget}` };
    return { grant: g, why: `${g.id} (${g.preset}) covers ${permission} for publisher ${[...names].find((n) => g.publishers.includes(n))}, risk class ${rc.cls}` };
  }
  return { grant: null, why: holder ? `no active grant names the publisher that holds this code (${holder}${cand?.publisher && cand.publisher.toLowerCase() !== holder ? `; the listing says ${cand.publisher}` : ''})` : `the publisher is only a name the listing states (${cand?.publisher ?? 'none'}); a grant covers code held by a named publisher` };
}

/* ---------- stages ---------- */

export interface Stage { n: number; id: string; label: string; status: 'pass' | 'fail' | 'unknown' | 'granted' | 'not-granted'; evidence: string }

/** The fifteen stages of one capability version (plan §5), computed from recorded facts and decisions. */
export function computeStages(sys: Sys, capId: string): Stage[] {
  const cap = getCapability(sys, capId);
  if (!cap) return [];
  const cand = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
  const src = cand ? sys.db.get<any>('SELECT * FROM sources WHERE id=?', cand.sourceId) : null;
  const gate = sys.db.get<any>('SELECT * FROM gate_results WHERE capability_id=? ORDER BY id DESC LIMIT 1', capId);
  const checks: any[] = pj<any>(gate?.checks, { checks: [] }).checks ?? [];
  const check = (id: string) => checks.find((c) => c.id === id);
  const rc = riskClass(sys, capId);
  const st: Stage[] = [];
  const add = (id: string, label: string, status: Stage['status'], evidence: string) => st.push({ n: st.length + 1, id, label, status, evidence });
  const fromCheck = (id: string) => (check(id) ? (check(id).result as Stage['status']) : 'unknown');
  add('discovered', 'Discovered', cand ? 'pass' : cap.origin === 'local' ? 'pass' : 'unknown', cand ? `${cand.sourceId}: ${cand.externalId}, first seen ${cand.firstSeenAt.slice(0, 10)}` : `origin ${cap.origin}`);
  add('source-validated', 'Source validated', src ? 'pass' : 'unknown', src ? `source ${src.id} (terms checked before every request)` : 'no source record');
  add('publisher-verified', 'Publisher verified', cand?.publisherVerified ? 'pass' : 'unknown', cand?.publisherBasis ?? 'no verified identity');
  add('metadata-indexed', 'Metadata indexed', 'pass', `capability ${cap.id}`);
  add('quarantined', 'Content quarantined', cand?.quarantinePath ? 'pass' : 'unknown', cand?.quarantinePath ? `content ${String(cap.contentHash).slice(0, 12)} read in quarantine` : 'no quarantine record');
  add('static-audit', 'Static audit passed', fromCheck('security'), check('security')?.evidence ?? 'no gate evaluation');
  add('dependency-review', 'Dependency review passed', fromCheck('reviewed'), check('reviewed')?.evidence ?? 'no gate evaluation');
  add('host-compatible', 'Host compatible', fromCheck('platform'), check('platform')?.evidence ?? 'no gate evaluation');
  add('functional', 'Functional evaluation passed', fromCheck('functional'), check('functional')?.evidence ?? 'no gate evaluation');
  add('safe-to-recommend', 'Safe to recommend', gate?.passed ? 'pass' : gate ? 'fail' : 'unknown', gate ? `gate ${gate.decision}${gate.passed ? '' : `: ${checks.filter((c) => c.result !== 'pass').map((c) => c.id).join(', ')}`}` : 'no gate evaluation');
  const lastApproval = sys.db.get<any>("SELECT * FROM decision_ledger WHERE capability_id=? AND action='approve' AND undone_at IS NULL ORDER BY id DESC LIMIT 1", capId);
  add('auto-approved', 'Approved for recommendation and routing (b)', cap.status === 'approved' ? 'granted' : 'not-granted', cap.status === 'approved' ? (lastApproval ? `by ${lastApproval.rule}: ${lastApproval.why}` : 'approved by a person (or by the gate before standing grants existed)') : `status ${cap.status}; ${rc.cls === 'instruction-only' ? 'eligible for a standing grant' : `not instruction-only: ${rc.reasons.slice(0, 2).join('; ')}`}`);
  const sandbox = sys.db.get<any>("SELECT id FROM installations WHERE capability_id=? AND scope='sandbox' AND status='installed' LIMIT 1", capId);
  add('staged', 'Staged in sandbox (d)', sandbox ? 'granted' : 'not-granted', sandbox ? `sandbox installation ${sandbox.id}` : 'not staged');
  const live = sys.db.get<any>("SELECT id, host FROM installations WHERE capability_id=? AND scope='real' AND status='installed' LIMIT 1", capId);
  add('live-install', 'Authorised for live project install (c/e)', live ? 'granted' : 'not-granted', live ? `installed for ${live.host} (${live.id})` : 'not installed in a project');
  add('invocation', 'Authorised for invocation (f)', 'not-granted', 'never pre-approved: the host asks its own permission prompts');
  const up = grantCovering(sys, capId, 'auto-upgrade');
  add('auto-upgrade', 'Authorised for automatic upgrade', up.grant ? 'granted' : 'not-granted', up.why);
  return st;
}

export function recordStages(sys: Sys, capId: string): Stage[] {
  const cap = getCapability(sys, capId);
  const stages = computeStages(sys, capId);
  if (!cap) return stages;
  const now = nowIso();
  sys.db.tx(() => {
    for (const s of stages)
      sys.db.run(
        `INSERT INTO stage_results (capability_id, content_hash, stage, n, status, evidence, at) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(capability_id, content_hash, stage) DO UPDATE SET status=excluded.status, evidence=excluded.evidence, at=excluded.at`,
        capId, cap.contentHash ?? '', s.id, s.n, s.status, s.evidence, now,
      );
  });
  return stages;
}

/* ---------- the decision ledger ---------- */

export interface LedgerEntry { id: number; at: string; capabilityId: string; version: string; action: string; permission: string | null; rule: string; why: string; evidence: string[]; changes: string; undo: string; actor: string; undoneAt: string | null }

export function writeLedger(sys: Sys, e: Omit<LedgerEntry, 'id' | 'at' | 'undoneAt'>, now = nowIso()): number {
  const id = Number(
    sys.db.run('INSERT INTO decision_ledger (at, capability_id, version, action, permission, rule, why, evidence, changes, undo, actor) VALUES (?,?,?,?,?,?,?,?,?,?,?)', now, e.capabilityId, e.version, e.action, e.permission, e.rule, e.why, JSON.stringify(e.evidence), e.changes, e.undo, e.actor).lastInsertRowid,
  );
  emit(sys.db, 'policy.decision', e.capabilityId, { ledgerId: id, action: e.action, rule: e.rule }, e.actor);
  return id;
}
export function listLedger(sys: Sys, o: { capabilityId?: string; limit?: number } = {}): LedgerEntry[] {
  return sys.db.all<any>(`SELECT * FROM decision_ledger ${o.capabilityId ? 'WHERE capability_id=?' : ''} ORDER BY id DESC LIMIT ?`, ...(o.capabilityId ? [o.capabilityId] : []), o.limit ?? 50).map((r) => ({
    id: r.id, at: r.at, capabilityId: r.capability_id, version: r.version, action: r.action, permission: r.permission, rule: r.rule, why: r.why, evidence: pj(r.evidence, []), changes: r.changes, undo: r.undo, actor: r.actor, undoneAt: r.undone_at,
  }));
}
/** Undoes an automatic approval: the capability goes back to registered (not routable); the entry stays, marked undone. */
export function undoDecision(sys: Sys, ledgerId: number, by: string): LedgerEntry {
  const r = sys.db.get<any>('SELECT * FROM decision_ledger WHERE id=?', ledgerId);
  if (!r) throw new PolicyError(`no decision #${ledgerId}`);
  if (r.undone_at) throw new PolicyError(`decision #${ledgerId} was already undone`);
  if (r.action !== 'approve') throw new PolicyError(`decision #${ledgerId} (${r.action}) has nothing to undo`);
  const cap = getCapability(sys, r.capability_id);
  sys.db.tx(() => {
    if (cap?.status === 'approved') transitionCapability(sys, r.capability_id, 'registered', { reason: `automatic approval #${ledgerId} undone by ${by}`, by });
    sys.db.run('UPDATE decision_ledger SET undone_at=? WHERE id=?', nowIso(), ledgerId);
    withdrawCopies(sys, by);
  });
  return listLedger(sys, { capabilityId: r.capability_id, limit: 1000 }).find((x) => x.id === ledgerId)!;
}

/* ---------- applying the policy ---------- */

/**
 * After the promotion gate: approve under a standing grant, or leave for a person. Approval needs the gate to have
 * passed every check AND a grant covering (b) for this publisher and risk class AND budget left today.
 */
export function applyStandingPolicy(sys: Sys, capId: string, gatePassed: boolean, gateSummary: string[], now = new Date()): { approved: boolean; why: string; ledgerId?: number } {
  const cap = getCapability(sys, capId);
  if (!cap) return { approved: false, why: 'no capability' };
  // A rejected, blocked or deprecated capability is lifted only by a person; no grant, score or feedback does it.
  if (cap.status !== 'registered') return { approved: false, why: `status ${cap.status}: only a person can change it` };
  // A host install is approved only by its owner after review (D-070); no grant covers it.
  if (cap.origin === 'host-inventory') return { approved: false, why: 'a host install is approved only by its owner after review' };
  // The emergency stop covers every automatic approval, and what the owner withdrew no grant brings back (D-079).
  if (sys.settings().autonomy.emergencyStop) return { approved: false, why: 'the emergency stop is on' };
  const withdrawn = ownerWithdrawal(sys, cap);
  if (withdrawn) return { approved: false, why: `${withdrawn.why}; only the owner approves it again` };
  if (!gatePassed) return { approved: false, why: 'the promotion gate did not pass every check' };
  const g = grantCovering(sys, capId, 'approve-static-skill', now);
  if (!g.grant) return { approved: false, why: g.why };
  transitionCapability(sys, capId, 'approved', { reason: `standing grant ${g.grant.id}: ${g.why}`, by: `grant:${g.grant.id}` });
  const ledgerId = writeLedger(
    sys,
    { capabilityId: capId, version: String(cap.contentHash ?? cap.version ?? ''), action: 'approve', permission: 'approve-static-skill', rule: g.grant.id, why: g.why, evidence: gateSummary, changes: `${capId}: registered → approved (recommended and routable; nothing installed)`, undo: '', actor: 'policy' },
    now.toISOString(),
  );
  sys.db.run('UPDATE decision_ledger SET undo=? WHERE id=?', `synaptome policy undo ${ledgerId}`, ledgerId);
  recordStages(sys, capId);
  return { approved: true, why: g.why, ledgerId };
}

/**
 * Continuous re-check (plan §5, "suspend or quarantine: automatic under every preset"): an approved capability whose
 * upstream was deprecated or deleted, whose publisher changed without a person accepting it, or whose latest audit of
 * its current content found a critical problem is suspended. Run after scans and audits; returns what it suspended.
 */
export function applySuspensions(sys: Sys): { capabilityId: string; reason: string }[] {
  const out: { capabilityId: string; reason: string }[] = [];
  for (const r of sys.db.all<any>("SELECT c.id, c.content_hash, k.upstream_status, k.signals FROM capabilities c JOIN candidates k ON k.id = c.candidate_id WHERE c.status='approved'")) {
    let reason = '';
    if (r.upstream_status === 'deprecated' || r.upstream_status === 'deleted') reason = `the source lists it as ${r.upstream_status}`;
    const moved = pj<any>(r.signals, {}).publisherChange;
    if (!reason && moved && !moved.acknowledgedAt) reason = `the upstream moved from ${moved.from?.repo ?? moved.from?.publisher} to ${moved.to?.repo ?? moved.to?.publisher}`;
    const audit = sys.db.get<{ critical: number }>('SELECT critical FROM audits WHERE content_hash=? ORDER BY id DESC LIMIT 1', r.content_hash);
    if (!reason && audit && audit.critical > 0) reason = 'a later audit of its content found a critical problem';
    if (reason && suspendCapability(sys, r.id, reason)) out.push({ capabilityId: r.id, reason });
  }
  return out;
}

/**
 * A new version of an approved capability, or a withdrawn upstream: the capability drops back to registered (not
 * routable) with the reason, the ledger records it, and a person is told. Nothing installed is removed.
 */
export function suspendCapability(sys: Sys, capId: string, reason: string, by = 'policy'): boolean {
  const cap = getCapability(sys, capId);
  if (!cap || cap.status !== 'approved') return false;
  transitionCapability(sys, capId, 'registered', { reason: `suspended: ${reason}`, by });
  writeLedger(sys, { capabilityId: capId, version: String(cap.contentHash ?? ''), action: 'suspend', permission: 'approve-static-skill', rule: 'automatic suspension', why: reason, evidence: [], changes: `${capId}: approved → registered (no longer recommended or routed; installed copies untouched)`, undo: `synaptome approve ${capId} (after review)`, actor: by });
  notify(sys, { level: 'warning', kind: 'policy', subject: capId, title: `${cap.name} suspended`, body: `${reason}. It is no longer recommended or routed; installed copies are untouched. Review: synaptome capability stages ${capId}`, dedupeKey: `suspend:${capId}:${cap.contentHash}` });
  return true;
}
