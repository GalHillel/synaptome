import fs from 'node:fs';
import path from 'node:path';
import { treeDigest } from '@synaptome/adapters';
import { type Sys, getCandidate, getCapability, hashFiles, notify, nowIso, parseFrontmatter, sha256, transitionCapability, upsertCapability, writeSnapshot } from '@synaptome/core';
import { pluginOf, readHostPackage } from '@synaptome/connectors';
import { auditPackage } from '@synaptome/security';
import { decideByRules, policyFacts } from './policy';
import { codeHolder, recordStages, riskClass, suspendCapability, writeLedger } from './grants';
import { AcquisitionError, type Deps, type GateOutcome, promotionPolicy, recordGate, storeAudit } from './index';

/* =====================================================================
 * Owner review and approval of capabilities already installed on the host (D-070).
 *
 * A host install is indexed (read-only) but never trusted or approved by being there. A person reviews one: Synaptome
 * reads its files without following links or running anything, audits the current content with the same auditor,
 * runs the same promotion gate, and shows what approval would and would not permit. Approval is the owner's act,
 * bound to the reviewed fingerprint (every file's bytes, every symbolic link and its target, and the resolved install
 * location). The reviewed text files are copied into the content-addressed store and that snapshot is what Synaptome
 * serves. Any later difference (content, link target, location), a new critical finding or a deny rule suspends it.
 * Host files are never written, moved or removed.
 * ===================================================================== */

/** What owner approval of a host install permits, and what it does not (approval, trust, installation, activation
 *  and execution are separate). */
export const ADOPTION_PERMITS = [
  'Synaptome may route tasks to it and offer it as approved',
  'Synaptome may serve the reviewed snapshot of its instructions to a host as reference guidance',
];
export const ADOPTION_DOES_NOT_PERMIT = [
  'running its scripts or executables (the host asks its own permission for every command)',
  'reading secrets or credentials, or network access',
  'installing it anywhere, or starting an MCP server, hook or plugin',
  'raising its trust level (trust stays what its provenance supports)',
  'any later version: a change to its files, links or location suspends the approval',
];

export interface Adoption {
  fingerprint: string;
  contentHash: string;
  realPath: string;
  scope: 'serve-guidance';
  approvedBy: string;
  approvedAt: string;
  executableAcknowledged: boolean;
  unresolved: string[];
  revokedAt?: string;
  revokedBy?: string;
  revokeReason?: string;
  suspendedAt?: string;
  suspendReason?: string;
}
export const activeAdoption = (cap: { status: string; record: any } | null): Adoption | null => {
  const a = cap?.record?.adoption as Adoption | undefined;
  return cap && cap.status === 'approved' && a && !a.revokedAt && !a.suspendedAt ? a : null;
};

export interface HostTree {
  path: string;
  realPath: string;
  rootIsLink: boolean;
  links: { path: string; target: string }[];
  entries: number;
  truncated: boolean;
  fingerprint: string;
}

const MAX_ENTRIES = 2000;
/** Reads a host install's tree without following symbolic links or running anything. */
export function hostTree(dir: string): HostTree {
  if (!fs.existsSync(dir)) throw new AcquisitionError('not-found', `${dir} no longer exists`);
  const realPath = fs.realpathSync.native(dir);
  const links: HostTree['links'] = [];
  let entries = 0;
  let truncated = false;
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (++entries > MAX_ENTRIES) return void (truncated = true);
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) links.push({ path: path.relative(dir, full).replace(/\\/g, '/'), target: fs.readlinkSync(full) });
      else if (e.isDirectory()) walk(full);
    }
  };
  walk(dir);
  const digest = truncated ? 'truncated' : treeDigest(dir);
  // A plugin skill's licence evidence lives above it (the plugin's LICENSE): it is part of what the owner approved.
  const plugin = pluginOf(dir);
  const licenceFile = plugin ? fs.readdirSync(plugin.root).find((n) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(n)) : undefined;
  const licenceHash = plugin && licenceFile ? `\nplugin-licence:${sha256(fs.readFileSync(path.join(plugin.root, licenceFile), 'utf8'))}` : '';
  return { path: dir, realPath, rootIsLink: fs.lstatSync(dir).isSymbolicLink(), links, entries, truncated, fingerprint: sha256(`${digest}\n${realPath}${licenceHash}`) };
}

export interface HostReview {
  capabilityId: string;
  name: string;
  kind: string;
  status: string;
  source: { path: string; realPath: string; rootIsLink: boolean; origin: string; plugin: string | null };
  codeHolder: string | null;
  /** What a plugin's manifest states about it: the author's claim, never a verified identity. */
  declared: { plugin: string | null; version: string | null; repository: string | null; licence: string | null; author: string | null; verified: false } | null;
  provenance: string;
  fingerprint: string;
  contentHash: string;
  changedSinceIndex: boolean;
  files: number;
  links: { path: string; target: string }[];
  notSnapshotted: { path: string; reason: string }[];
  security: { auditId: number; tier: string; critical: number; high: number; findings: { severity: string; category: string; message: string; file: string; line: number | null }[] };
  licence: { spdx: string; compatible: string; evidence: string; accepted: string | null };
  risk: { cls: string; executable: boolean; externalAccess: boolean; executables: string[]; permissions: string[]; frontmatterKeys: string[]; reasons: string[] };
  gate: GateOutcome;
  permits: string[];
  doesNotPermit: string[];
  approval: { current: Adoption | null; history: Adoption | null; approvable: boolean; blockers: string[]; requires: string[] };
}

const RISKY_KEYS = ['allowed-tools', 'allowedTools', 'hooks', 'mcpServers', 'mcp', 'model', 'context'];

/**
 * Reviews one host install for its owner. Reads the host (never writes it); records the audit of the current content
 * and the gate evaluation, as every review does. Nothing is approved here.
 */
export function reviewHostCapability(sys: Sys, deps: Deps, capabilityId: string, opts: { by?: string } = {}): HostReview {
  const cap = getCapability(sys, capabilityId);
  if (!cap) throw new AcquisitionError('not-found', `No capability "${capabilityId}"`);
  if (cap.origin !== 'host-inventory') throw new AcquisitionError('invalid', `${capabilityId} is not a host install; use: synaptome inspect ${capabilityId}`);
  const dir = cap.record.installLocations[0];
  if (!dir) throw new AcquisitionError('not-found', `${capabilityId} has no recorded install location`);
  const tree = hostTree(dir);
  const pkg = readHostPackage(dir);
  const cand = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
  const settings = sys.settings();
  const audit = auditPackage({ kind: 'skill', files: pkg.files, skipped: pkg.skipped, publisher: cand?.publisher ?? cap.record.publisher, provenanceVerified: false, settings });
  const contentHash = hashFiles(pkg.files);
  const auditId = storeAudit(sys, 'inventory', cand?.id ?? cap.id, contentHash, audit);
  const host = settings.hosts.targets[0] ?? 'claude-code';
  const gate = promotionPolicy(sys, deps).evaluate(cap.id, host) as GateOutcome;
  recordGate(sys, cap.id, host, gate, `review:${opts.by ?? 'user'}`);
  const rc = riskClass(sys, cap.id);
  const fm = parseFrontmatter(pkg.files.find((f) => f.path === (cap.record.entryFile || 'SKILL.md'))?.content ?? '').data;
  const frontmatterKeys = RISKY_KEYS.filter((k) => fm[k] != null);
  const permissions = Object.entries(audit.permissions).filter(([k, v]) => v && k !== 'read').map(([k]) => k);
  const executable = audit.executables.length > 0 || audit.tier !== 'A' || frontmatterKeys.some((k) => k !== 'model' && k !== 'context');
  const externalAccess = ['network', 'credentials', 'api', 'browser', 'publishing'].some((p) => (audit.permissions as any)[p]);
  const origin = String(cand?.signals.origin ?? cap.record.publisher ?? 'personal');
  const licenceAccepted = (cap.record as any).licenceAccepted?.reason ?? null;

  const blockers: string[] = [];
  const requires: string[] = [];
  const changedSinceIndex = contentHash !== cap.contentHash;
  if (cap.status === 'approved' && activeAdoption(cap)) blockers.push('already approved for this content');
  else if (cap.status !== 'registered') blockers.push(`status ${cap.status}: only a registered host install can be approved${cap.status === 'rejected' ? ' (reconsider it first)' : ''}`);
  if (changedSinceIndex) blockers.push('its files changed since they were indexed: run the inventory scan again, then review');
  if (tree.links.length) blockers.push(`${tree.links.length} symbolic link(s) inside it (${tree.links.slice(0, 3).map((l) => `${l.path} -> ${l.target}`).join(', ')}): what they point to cannot be reviewed or snapshotted`);
  if (tree.truncated) blockers.push(`more than ${MAX_ENTRIES} entries: too large to review`);
  if (audit.critical > 0) blockers.push(`${audit.critical} critical security finding(s)`);
  if (audit.tier === 'C') blockers.push('Tier C');
  // As in approve(): a licence outside the allow list is resolved only by the owner's explicit acceptance (below).
  blockers.push(...gate.blockers.filter((b) => !b.startsWith('licence') && !blockers.some((x) => x.includes(b))).map((b) => `gate: ${b}`));
  if (audit.licence.compatible !== 'yes' && !licenceAccepted) requires.push(`--accept-licence "<reason>" (licence ${audit.licence.spdx || 'unknown'}: ${audit.licence.compatible === 'no' ? 'not compatible' : 'not established'}; local use only)`);
  if (executable) requires.push('--acknowledge-executable (it contains executable content or asks for tools; approval still does not permit running it)');
  const previous = (cap.record as any).adoption ?? null;

  return {
    capabilityId: cap.id,
    name: cap.name,
    kind: cap.kind,
    status: cap.status,
    source: { path: dir, realPath: tree.realPath, rootIsLink: tree.rootIsLink, origin, plugin: origin.startsWith('plugin:') ? origin.slice(7) : null },
    codeHolder: cand ? codeHolder(cand) : null,
    declared: pkg.plugin ? { plugin: pkg.plugin.name, version: pkg.plugin.version, repository: pkg.plugin.repository, licence: pkg.plugin.licence, author: pkg.plugin.author, verified: false } : null,
    provenance: cap.record.provenance.verified ? `${cap.record.provenance.method} — ${cap.record.provenance.url}` : `not verified: ${cap.record.provenance.method || 'local filesystem read'}`,
    fingerprint: tree.fingerprint,
    contentHash,
    changedSinceIndex,
    files: pkg.files.length,
    links: tree.links,
    notSnapshotted: pkg.skipped,
    security: { auditId, tier: audit.tier, critical: audit.critical, high: audit.high, findings: audit.findings.slice(0, 12).map((f: any) => ({ severity: f.severity, category: f.category, message: f.message, file: f.file, line: f.line ?? null })) },
    licence: { spdx: audit.licence.spdx || 'unknown', compatible: audit.licence.compatible, evidence: audit.licence.evidence, accepted: licenceAccepted },
    risk: { cls: rc.cls, executable, externalAccess, executables: audit.executables, permissions, frontmatterKeys, reasons: rc.reasons },
    gate,
    permits: ADOPTION_PERMITS,
    doesNotPermit: ADOPTION_DOES_NOT_PERMIT,
    approval: { current: activeAdoption(cap), history: previous, approvable: blockers.length === 0, blockers, requires },
  };
}

/**
 * The owner approves a reviewed host install. `fingerprint` must be the one the owner reviewed; if anything changed
 * since, nothing is approved. The licence and executable acknowledgements are the same explicit acts the existing
 * approval asks for. Never called by a standing grant, a policy, routing or an agent tool.
 */
export function adoptHostCapability(sys: Sys, deps: Deps, capabilityId: string, opts: { fingerprint: string; by: string; acceptLicence?: string; acknowledgeExecutable?: boolean }): { review: HostReview; adoption: Adoption; ledgerId: number } {
  if (!opts.by?.trim()) throw new AcquisitionError('invalid', 'an approval records who made it');
  const review = reviewHostCapability(sys, deps, capabilityId, { by: opts.by });
  if (!/^[0-9a-f]{64}$/.test(opts.fingerprint ?? '')) throw new AcquisitionError('invalid', 'approve with the full fingerprint shown by: synaptome review ' + capabilityId);
  if (opts.fingerprint !== review.fingerprint) throw new AcquisitionError('conflict', `${capabilityId} changed since it was reviewed (fingerprint ${opts.fingerprint.slice(0, 12)} reviewed, ${review.fingerprint.slice(0, 12)} now). Nothing was approved; review it again.`);
  if (!review.approval.approvable) throw new AcquisitionError('blocked', `Cannot approve ${capabilityId}: ${review.approval.blockers.join('; ')}`);
  const licenceOk = review.licence.compatible === 'yes' || !!review.licence.accepted || !!opts.acceptLicence?.trim();
  if (!licenceOk) throw new AcquisitionError('blocked', `Licence of ${capabilityId} is ${review.licence.spdx}`, 'approve with --accept-licence "<reason>" to record that you accept this for local use');
  if (review.risk.executable && !opts.acknowledgeExecutable) throw new AcquisitionError('blocked', `${capabilityId} contains executable content or asks for tools (${review.risk.reasons.slice(0, 2).join('; ') || 'see the review'})`, 'approve with --acknowledge-executable; approval still does not permit running it');

  const cap = getCapability(sys, capabilityId)!;
  const pkg = readHostPackage(review.source.path);
  const snap = writeSnapshot(sys, capabilityId, pkg.files);
  if (snap.contentHash !== review.contentHash) throw new AcquisitionError('conflict', `${capabilityId} changed while it was being approved; nothing was approved`);
  const at = nowIso();
  const adoption: Adoption = {
    fingerprint: review.fingerprint,
    contentHash: review.contentHash,
    realPath: review.source.realPath,
    scope: 'serve-guidance',
    approvedBy: opts.by,
    approvedAt: at,
    executableAcknowledged: !!opts.acknowledgeExecutable,
    unresolved: review.gate.checks.filter((c) => c.result !== 'pass').map((c) => c.id),
  };
  const record: any = { ...cap.record, adoption };
  if (opts.acceptLicence?.trim() && !review.licence.accepted) record.licenceAccepted = { reason: opts.acceptLicence.trim(), at, by: opts.by };
  upsertCapability(sys, record, { contentHash: snap.contentHash, snapshotPath: snap.snapshotPath });
  transitionCapability(sys, capabilityId, 'approved', { reason: `approved by its owner after review of host install (fingerprint ${review.fingerprint.slice(0, 12)}; scope: serve guidance only)`, by: opts.by, payload: { fingerprint: review.fingerprint, unresolved: adoption.unresolved } });
  const ledgerId = writeLedger(sys, {
    capabilityId,
    version: review.contentHash,
    action: 'approve',
    permission: 'serve-guidance',
    rule: 'owner review',
    why: `reviewed host install at ${review.source.realPath}; tier ${review.security.tier}, ${review.security.critical} critical, ${review.security.high} high; licence ${review.licence.spdx}${record.licenceAccepted ? ` (accepted: ${record.licenceAccepted.reason})` : ''}${adoption.executableAcknowledged ? '; executable content acknowledged' : ''}`,
    evidence: [`fingerprint ${review.fingerprint}`, `audit #${review.security.auditId}`, `gate ${review.gate.decision}: unresolved ${adoption.unresolved.join(', ') || 'none'}`, `snapshot ${snap.snapshotPath}`],
    changes: `${capabilityId}: registered → approved (routable as approved; its reviewed snapshot is served as guidance; host files untouched; does not permit running it, installing it, MCP or secrets)`,
    undo: `synaptome revoke ${capabilityId} --reason "<why>"`,
    actor: opts.by,
  });
  recordStages(sys, capabilityId);
  return { review, adoption, ledgerId };
}

/** The owner withdraws an approval. The capability is again an unapproved host install; host files are untouched. */
export function revokeHostApproval(sys: Sys, capabilityId: string, opts: { by: string; reason: string }) {
  if (!opts.reason?.trim()) throw new AcquisitionError('invalid', 'a reason is required to revoke an approval');
  const cap = getCapability(sys, capabilityId);
  if (!cap) throw new AcquisitionError('not-found', `No capability "${capabilityId}"`);
  const a = activeAdoption(cap);
  if (cap.origin !== 'host-inventory' || !a) throw new AcquisitionError('invalid', `${capabilityId} has no active owner approval to revoke`);
  const at = nowIso();
  // One transaction, status first: never "approved" with an inactive approval, even if interrupted (D-074).
  return sys.db.tx(() => {
  transitionCapability(sys, capabilityId, 'registered', { reason: `approval revoked by ${opts.by}: ${opts.reason.trim()}`, by: opts.by });
  upsertCapability(sys, { ...cap.record, adoption: { ...a, revokedAt: at, revokedBy: opts.by, revokeReason: opts.reason.trim() } });
  return writeLedger(sys, { capabilityId, version: a.contentHash, action: 'revoke', permission: 'serve-guidance', rule: 'owner decision', why: opts.reason.trim(), evidence: [`fingerprint ${a.fingerprint}`], changes: `${capabilityId}: approved → registered (offered only as not approved; host files untouched)`, undo: `synaptome review ${capabilityId}, then approve it again`, actor: opts.by });
  });
}

/**
 * Re-checks an approved host install against what was approved: the same fingerprint (content, links, location), no
 * critical finding under the current auditor, and no deny rule or policy that now refuses it. On any difference the
 * approval is suspended (recorded in the ledger, the owner notified). Reads the host; never writes it.
 */
export function verifyHostApproval(sys: Sys, capabilityId: string): { ok: boolean; suspended: boolean; reason?: string } {
  const cap = getCapability(sys, capabilityId);
  const a = activeAdoption(cap);
  // "Approved" without an active owner approval (an interrupted write, or a change made outside this code): fail closed.
  if (cap && !a && cap.origin === 'host-inventory' && cap.status === 'approved') {
    const reason = 'it was marked approved without an active owner approval';
    return { ok: false, suspended: suspendCapability(sys, capabilityId, `owner approval suspended: ${reason}`), reason };
  }
  if (!cap || !a) return { ok: true, suspended: false };
  let reason = '';
  const dir = cap.record.installLocations[0];
  try {
    const tree = hostTree(dir);
    if (tree.realPath !== a.realPath) reason = `its install location now resolves to ${tree.realPath} (approved: ${a.realPath})`;
    else if (tree.fingerprint !== a.fingerprint) reason = tree.links.length ? `its files or symbolic links changed since review (${tree.links.length} link(s) now)` : pluginOf(dir) ? 'its files or its plugin licence changed since review' : 'its files changed since review';
    if (!reason) {
      const pkg = readHostPackage(dir);
      const audit = auditPackage({ kind: 'skill', files: pkg.files, skipped: pkg.skipped, publisher: cap.record.publisher, provenanceVerified: false, settings: sys.settings() });
      if (audit.critical > 0) reason = `a new audit found ${audit.critical} critical problem(s)`;
    }
  } catch (e: any) {
    reason = `it can no longer be read at ${dir} (${e.message})`;
  }
  if (!reason) {
    const pol = sys.settings().policy;
    const denied = pol.denyPublishers.map((p) => p.toLowerCase()).includes(String(cap.record.publisher).toLowerCase()) || pol.denyNamePatterns.some((p) => { try { return new RegExp(p, 'i').test(cap.name); } catch { return false; } });
    const source = cap.candidateId ? sys.db.get<{ source_id: string }>('SELECT source_id FROM candidates WHERE id = ?', cap.candidateId)?.source_id ?? null : null;
    const rule = decideByRules(sys.settings(), policyFacts(cap, source));
    if (denied) reason = 'a deny rule now matches its publisher or name';
    else if (rule.effect === 'deny') reason = `policy now denies it (${rule.explanation})`;
  }
  if (!reason) return { ok: true, suspended: false };
  // One transaction, status first: never "approved" with an inactive approval, even if interrupted (D-074).
  const suspended = sys.db.tx(() => {
    const s = suspendCapability(sys, capabilityId, `owner approval suspended: ${reason}`);
    upsertCapability(sys, { ...cap.record, adoption: { ...a, suspendedAt: nowIso(), suspendReason: reason } });
    return s;
  });
  if (!suspended) notify(sys, { level: 'warning', kind: 'policy', subject: capabilityId, title: `${cap.name}: approval suspended`, body: reason, dedupeKey: `adopt-suspend:${capabilityId}:${a.fingerprint}` });
  return { ok: false, suspended: true, reason };
}

/** Re-checks every approved host install. */
export function verifyHostApprovals(sys: Sys) {
  return sys.db
    .all<{ id: string }>("SELECT id FROM capabilities WHERE origin='host-inventory' AND status='approved'")
    .map(({ id }) => ({ capabilityId: id, ...verifyHostApproval(sys, id) }));
}
