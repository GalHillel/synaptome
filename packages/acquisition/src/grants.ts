import crypto from 'node:crypto';
import { type Sys, emit, getCandidate, getCapability, notify, nowIso, parseFrontmatter, transitionCapability, upsertCapability } from '@synaptome/core';
import { riskyKeys } from '@synaptome/security';
import { listDependencies, readCapabilityEntry } from './index';
import { isAutomatic, ownerWithdrawal, withdrawCopies } from './lineage';
import { codeHolder, criticalInContent, deniedByPolicy } from './policy';

export const GRANT_PERMISSIONS = ['approve-static-skill', 'auto-upgrade'] as const;
export type GrantPermission = (typeof GRANT_PERMISSIONS)[number];
export const PERMISSIONS_6 = [
  { id: 'index-metadata', label: '(a) index metadata', grantable: false, note: 'always on for permitted sources' },
  { id: 'approve-static-skill', label: '(b) approve an instruction-only skill for recommendation and routing', grantable: true, note: '' },
  { id: 'auto-upgrade', label: '(c) approve a new version of it when nothing material changed', grantable: true, note: '' },
  { id: 'install', label: '(d) install it into a host', grantable: false, note: 'a person confirms each install, or the owner names the folders with autonomy.installRoots' },
  { id: 'run-code', label: '(e) approve something that carries programs, hooks or an MCP server', grantable: false, note: 'always a person: Synaptome has no test that runs a package in isolation' },
  { id: 'invoke', label: "(f) invocation of an installed server's tools", grantable: false, note: "governed by the host's own permission prompts; never pre-approved" },
] as const;

export const PRESETS: Record<'conservative' | 'balanced', { permissions: GrantPermission[]; riskClasses: string[]; rules: string[] }> = {
  conservative: { permissions: [], riskClasses: [], rules: ['nothing beyond metadata and quarantine is automatic; every approval asks'] },
  balanced: {
    permissions: ['approve-static-skill', 'auto-upgrade'],
    riskClasses: ['instruction-only'],
    rules: [
      '(b) instruction-only skills from the named publishers are approved for recommendation and routing when every gate check passes',
      '(c) a new version is approved when publisher, licence, permissions, programs and dependencies are the same as in the last approved version and the audit passes again',
      'everything with scripts, hooks, MCP, credentials, shell, network or an unlisted publisher still asks',
    ],
  },
};

export interface StandingGrant {
  id: string;
  preset: string;
  permissions: GrantPermission[];
  publishers: string[];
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
  id: r.id, preset: r.preset, permissions: pj<string[]>(r.permissions, []).filter((p): p is GrantPermission => (GRANT_PERMISSIONS as readonly string[]).includes(p)), publishers: pj(r.publishers, []), riskClasses: pj(r.risk_classes, []), kinds: pj(r.kinds, []),
  dailyBudget: r.daily_budget, expiresAt: r.expires_at, createdAt: r.created_at, createdBy: r.created_by, revokedAt: r.revoked_at, revokeReason: r.revoke_reason,
});

export class PolicyError extends Error {}

export function createGrant(sys: Sys, o: { preset: keyof typeof PRESETS; publishers: string[]; dailyBudget?: number; days?: number; by: string; now?: Date }): StandingGrant {
  const preset = PRESETS[o.preset];
  if (!preset) throw new PolicyError(`unknown preset "${o.preset}" (${Object.keys(PRESETS).join(', ')})`);
  const publishers = [...new Set(o.publishers.map((p) => p.trim().toLowerCase()).filter(Boolean))];
  if (!publishers.length && preset.permissions.length) throw new PolicyError('a grant must name the publishers it covers (no grant covers every publisher)');
  const days = o.days ?? 30;
  if (!(days >= 1 && days <= 365)) throw new PolicyError('a grant expires within 1 to 365 days');
  const budget = o.dailyBudget ?? 10;
  if (!(budget >= 1 && budget <= 100)) throw new PolicyError('the daily budget is 1 to 100 automatic decisions');
  const now = o.now ?? new Date();
  const g: StandingGrant = {
    id: `grant-${crypto.randomBytes(4).toString('hex')}`, preset: o.preset, permissions: preset.permissions, publishers, riskClasses: preset.riskClasses,
    kinds: ['skill', 'agent', 'prompt', 'subagent'], dailyBudget: budget, expiresAt: new Date(now.getTime() + days * 864e5).toISOString(), createdAt: now.toISOString(), createdBy: o.by, revokedAt: null, revokeReason: null,
  };
  sys.db.run('INSERT INTO standing_grants (id, preset, permissions, publishers, projects, risk_classes, kinds, daily_budget, expires_at, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    g.id, g.preset, JSON.stringify(g.permissions), JSON.stringify(g.publishers), '[]', JSON.stringify(g.riskClasses), JSON.stringify(g.kinds), g.dailyBudget, g.expiresAt, g.createdAt, g.createdBy);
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

export function riskClass(sys: Sys, capId: string): { cls: 'instruction-only' | 'executable' | 'unknown'; reasons: string[] } {
  const cap = getCapability(sys, capId);
  if (!cap) return { cls: 'unknown', reasons: ['no capability'] };
  const reasons: string[] = [];
  if (cap.record.security.tier !== 'A') reasons.push(`Tier ${cap.record.security.tier} (scripts, hooks, MCP or install steps)`);
  if ((cap.record.executables?.length ?? 0) > 0) reasons.push(`${cap.record.executables.length} executable file(s)`);
  const entry = readCapabilityEntry(sys, capId);
  if (!entry) reasons.push('its instructions could not be read');
  const fm = parseFrontmatter(entry?.content ?? '').data;
  for (const k of riskyKeys(fm)) reasons.push(`frontmatter declares "${k}"`);
  const audit = sys.db.get<{ findings: string }>('SELECT findings FROM audits WHERE content_hash=? ORDER BY id DESC LIMIT 1', cap.contentHash);
  const risky = pj<any[]>(audit?.findings, []).filter((f) => ['injection', 'exfiltration', 'execution', 'network', 'obfuscation', 'credentials'].includes(f.category) && f.severity !== 'info');
  for (const f of risky.slice(0, 3)) reasons.push(`${f.category}: ${f.message}`);
  if (!audit) reasons.push('no audit of this version');
  if (cap.record.license.compatible !== 'yes') reasons.push(`licence ${cap.record.license.spdx || 'unknown'} not confirmed compatible`);
  if (!['skill', 'agent', 'prompt', 'subagent'].includes(cap.kind)) reasons.push(`kind ${cap.kind} is not instruction-only`);
  return { cls: reasons.length ? (cap.record.security.tier === 'A' ? 'unknown' : 'executable') : 'instruction-only', reasons };
}

export function grantCovering(sys: Sys, capId: string, permission: GrantPermission, now = new Date()): { grant: StandingGrant | null; why: string } {
  const cap = getCapability(sys, capId);
  if (!cap) return { grant: null, why: 'no capability' };
  const cand = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
  const holder = cand ? codeHolder(cand) : String(cap.record.publisher ?? '').toLowerCase() || null;
  const active = listGrants(sys).filter((g) => Date.parse(g.expiresAt) > now.getTime() && g.permissions.includes(permission));
  if (!active.length) return { grant: null, why: `no standing grant includes ${permission} (the default is to ask)` };
  const rc = riskClass(sys, capId);
  const holding = active.filter((g) => holder && g.publishers.includes(holder) && g.kinds.includes(cap.kind));
  let why = holder ? `no active grant names the publisher that holds this code (${holder}${cand?.publisher && cand.publisher.toLowerCase() !== holder ? `; the listing says ${cand.publisher}` : ''})` : `the publisher is only a name the listing states (${cand?.publisher ?? 'none'}); a grant covers code held by a named publisher`;
  for (const g of holding) {
    if (!g.riskClasses.includes(rc.cls)) {
      why = `${g.id} covers ${g.riskClasses.join(', ') || 'no risk class'}; this version is ${rc.cls}${rc.reasons.length ? ` (${rc.reasons.slice(0, 2).join('; ')})` : ''}`;
      continue;
    }
    const used = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM decision_ledger WHERE rule=? AND substr(at, 1, 10)=? AND undone_at IS NULL', g.id, now.toISOString().slice(0, 10))!.n;
    if (used >= g.dailyBudget) {
      why = `${g.id} reached its daily budget of ${g.dailyBudget}`;
      continue;
    }
    return { grant: g, why: `${g.id} (${g.preset}) covers ${permission} for publisher ${holder}, risk class ${rc.cls}` };
  }
  return { grant: null, why };
}

export interface Stage { n: number; id: string; label: string; status: 'pass' | 'fail' | 'unknown' | 'granted' | 'not-granted'; evidence: string }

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
  const needs = listDependencies(sys, capId);
  add('dependency-review', 'Dependencies checked against advisories', needs.length ? 'unknown' : 'pass', needs.length ? `${needs.length} declared, not checked against advisories: ${needs.slice(0, 5).map((d) => `${d.name}${d.spec ? ` ${d.spec}` : ''}`).join(', ')}${needs.length > 5 ? ', …' : ''}` : 'declares no dependencies');
  add('host-compatible', 'Host compatible', fromCheck('platform'), check('platform')?.evidence ?? 'no gate evaluation');
  add('functional', 'Functional evaluation passed', fromCheck('functional'), check('functional')?.evidence ?? 'no gate evaluation');
  add('safe-to-recommend', 'Safe to recommend', gate?.passed ? 'pass' : gate ? 'fail' : 'unknown', gate ? `gate ${gate.decision}${gate.passed ? '' : `: ${checks.filter((c) => c.result !== 'pass').map((c) => c.id).join(', ')}`}` : 'no gate evaluation');
  const lastApproval = sys.db.get<any>("SELECT * FROM decision_ledger WHERE capability_id=? AND action='approve' AND undone_at IS NULL ORDER BY id DESC LIMIT 1", capId);
  add('auto-approved', 'Approved for recommendation and routing (b)', cap.status === 'approved' ? 'granted' : 'not-granted', cap.status === 'approved' ? (lastApproval ? `by ${lastApproval.rule}: ${lastApproval.why}` : 'approved by a person (or by the gate before standing grants existed)') : `status ${cap.status}; ${rc.cls === 'instruction-only' ? 'eligible for a standing grant' : `not instruction-only: ${rc.reasons.slice(0, 2).join('; ')}`}`);
  const sandbox = sys.db.get<any>("SELECT id FROM installations WHERE capability_id=? AND scope='sandbox' AND status='installed' LIMIT 1", capId);
  add('staged', 'Staged in sandbox', sandbox ? 'granted' : 'not-granted', sandbox ? `sandbox installation ${sandbox.id}` : 'not staged');
  const live = sys.db.get<any>("SELECT id, host FROM installations WHERE capability_id=? AND scope='real' AND status='installed' LIMIT 1", capId);
  add('live-install', 'Installed in a host (d)', live ? 'granted' : 'not-granted', live ? `installed for ${live.host} (${live.id})` : 'not installed in a real host');
  add('invocation', 'Authorised for invocation (f)', 'not-granted', 'never pre-approved: the host asks its own permission prompts');
  const up = grantCovering(sys, capId, 'auto-upgrade');
  add('auto-upgrade', 'Authorised for automatic upgrade (c)', up.grant ? 'granted' : 'not-granted', up.why);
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

export interface LedgerEntry { id: number; at: string; capabilityId: string; version: string; action: string; permission: string | null; rule: string; why: string; evidence: string[]; changes: string; undo: string; actor: string; undoneAt: string | null }

const lastApprovalOf = (sys: Sys, capId: string) => sys.db.get<{ id: number; actor: string; at: string }>("SELECT id, actor, at FROM capability_transitions WHERE capability_id=? AND to_status='approved' ORDER BY id DESC LIMIT 1", capId);

export function writeLedger(sys: Sys, e: Omit<LedgerEntry, 'id' | 'at' | 'undoneAt'>, now = nowIso()): number {
  const id = Number(
    sys.db.run('INSERT INTO decision_ledger (at, capability_id, version, action, permission, rule, why, evidence, changes, undo, actor, transition_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', now, e.capabilityId, e.version, e.action, e.permission, e.rule, e.why, JSON.stringify(e.evidence), e.changes, e.undo, e.actor, e.action === 'approve' ? (lastApprovalOf(sys, e.capabilityId)?.id ?? null) : null).lastInsertRowid,
  );
  emit(sys.db, 'policy.decision', e.capabilityId, { ledgerId: id, action: e.action, rule: e.rule }, e.actor);
  return id;
}
export function listLedger(sys: Sys, o: { capabilityId?: string; rule?: string; limit?: number } = {}): LedgerEntry[] {
  const wanted = Object.entries({ capability_id: o.capabilityId, rule: o.rule }).filter(([, value]) => value);
  return sys.db.all<any>(`SELECT * FROM decision_ledger ${wanted.length ? `WHERE ${wanted.map(([column]) => `${column}=?`).join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`, ...wanted.map(([, value]) => value), o.limit ?? 50).map((r) => ({
    id: r.id, at: r.at, capabilityId: r.capability_id, version: r.version, action: r.action, permission: r.permission, rule: r.rule, why: r.why, evidence: pj(r.evidence, []), changes: r.changes, undo: r.undo, actor: r.actor, undoneAt: r.undone_at,
  }));
}
export function undoDecision(sys: Sys, ledgerId: number, by: string): LedgerEntry {
  const r = sys.db.get<any>('SELECT * FROM decision_ledger WHERE id=?', ledgerId);
  if (!r) throw new PolicyError(`no decision #${ledgerId}`);
  if (r.undone_at) throw new PolicyError(`decision #${ledgerId} was already undone`);
  if (r.action !== 'approve') throw new PolicyError(`decision #${ledgerId} (${r.action}) has nothing to undo`);
  const cap = getCapability(sys, r.capability_id);
  const last = lastApprovalOf(sys, r.capability_id);
  if (r.transition_id !== null && last && last.id !== r.transition_id) throw new PolicyError(`decision #${ledgerId} is no longer in force: ${r.capability_id} was approved again on ${last.at.slice(0, 10)} by ${last.actor}. Nothing was changed; to withdraw it use: synaptome reject ${r.capability_id} --reason "<why>"`);
  sys.db.tx(() => {
    if (cap?.status === 'approved') transitionCapability(sys, r.capability_id, 'registered', { reason: `automatic approval #${ledgerId} undone by ${by}`, by });
    const adoption = cap?.record.adoption as { revokedAt?: string } | undefined;
    if (cap && adoption && !adoption.revokedAt) upsertCapability(sys, { ...cap.record, adoption: { ...adoption, revokedAt: nowIso(), revokedBy: by, revokeReason: `approval #${ledgerId} was undone` } });
    sys.db.run('UPDATE decision_ledger SET undone_at=? WHERE id=?', nowIso(), ledgerId);
    withdrawCopies(sys, by);
  });
  return listLedger(sys, { capabilityId: r.capability_id, limit: 1000 }).find((x) => x.id === ledgerId)!;
}

export function applyStandingPolicy(sys: Sys, capId: string, gatePassed: boolean, gateSummary: string[], now = new Date()): { approved: boolean; why: string; ledgerId?: number } {
  const cap = getCapability(sys, capId);
  if (!cap) return { approved: false, why: 'no capability' };
  if (cap.status !== 'registered') return { approved: false, why: `status ${cap.status}: only a person can change it` };
  if (cap.origin === 'host-inventory') return { approved: false, why: 'a host install is approved only by its owner after review' };
  if (sys.settings().autonomy.emergencyStop) return { approved: false, why: 'the emergency stop is on' };
  const withdrawn = ownerWithdrawal(sys, cap);
  if (withdrawn) return { approved: false, why: `${withdrawn.why}; only the owner approves it again` };
  if (!gatePassed) return { approved: false, why: 'the promotion gate did not pass every check' };
  const g = grantCovering(sys, capId, 'approve-static-skill', now);
  if (!g.grant) return { approved: false, why: g.why };
  const grant = g.grant;
  const ledgerId = sys.db.tx(() => {
    transitionCapability(sys, capId, 'approved', { reason: `standing grant ${grant.id}: ${g.why}`, by: `grant:${grant.id}` });
    const entry = writeLedger(
      sys,
      { capabilityId: capId, version: String(cap.contentHash ?? cap.version ?? ''), action: 'approve', permission: 'approve-static-skill', rule: grant.id, why: g.why, evidence: gateSummary, changes: `${capId}: registered → approved (recommended and routable; nothing installed)`, undo: '', actor: 'policy' },
      now.toISOString(),
    );
    sys.db.run('UPDATE decision_ledger SET undo=? WHERE id=?', `synaptome policy undo ${entry}`, entry);
    return entry;
  });
  recordStages(sys, capId);
  return { approved: true, why: g.why, ledgerId };
}

export function applySuspensions(sys: Sys): { capabilityId: string; reason: string }[] {
  const out: { capabilityId: string; reason: string }[] = [];
  for (const r of sys.db.all<any>("SELECT c.id, c.content_hash, k.upstream_status, k.upstream_status_at, k.signals FROM capabilities c JOIN candidates k ON k.id = c.candidate_id WHERE c.status='approved'")) {
    let reason = '';
    const knownWhenApproved = !isAutomatic(sys, r.id) && (lastApprovalOf(sys, r.id)?.at ?? '') > (r.upstream_status_at ?? '');
    if ((r.upstream_status === 'deprecated' || r.upstream_status === 'deleted') && !knownWhenApproved) reason = `the source lists it as ${r.upstream_status}`;
    const moved = pj<any>(r.signals, {}).publisherChange;
    if (!reason && moved && !moved.acknowledgedAt) reason = `the upstream moved from ${moved.from?.repo ?? moved.from?.publisher} to ${moved.to?.repo ?? moved.to?.publisher}`;
    if (!reason && criticalInContent(sys, r.content_hash)) reason = 'a later audit of its content found a critical problem';
    if (!reason) reason = deniedByPolicy(sys, getCapability(sys, r.id)!) ?? '';
    if (reason && suspendCapability(sys, r.id, reason)) out.push({ capabilityId: r.id, reason });
  }
  return out;
}

export function suspendCapability(sys: Sys, capId: string, reason: string, by = 'policy'): boolean {
  const cap = getCapability(sys, capId);
  if (!cap || cap.status !== 'approved') return false;
  sys.db.tx(() => {
    transitionCapability(sys, capId, 'registered', { reason: `suspended: ${reason}`, by });
    writeLedger(sys, { capabilityId: capId, version: String(cap.contentHash ?? ''), action: 'suspend', permission: 'approve-static-skill', rule: 'automatic suspension', why: reason, evidence: [], changes: `${capId}: approved → registered (no longer recommended or routed; installed copies untouched)`, undo: `synaptome approve ${capId} (after review)`, actor: by });
  });
  notify(sys, { level: 'warning', kind: 'policy', subject: capId, title: `${cap.name} suspended`, body: `${reason}. It is no longer recommended or routed; installed copies are untouched. Review: synaptome capability stages ${capId}`, dedupeKey: `suspend:${capId}:${cap.contentHash}` });
  return true;
}
