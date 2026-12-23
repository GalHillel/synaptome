import { AUDIT_RULES, type CapabilityRow, type Sys, emit, getCandidate, getCapability, listingRepo, snapshotProvider, upsertCapability } from '@synaptome/core';
import { type AuditInput, auditPackage } from '@synaptome/security';
import { verifyHostApproval } from './adopt';
import { riskClass, suspendCapability } from './grants';
import { latestAudit, storeAudit } from './index';
import { isAutomatic } from './lineage';
import { codeHolder } from './policy';

const isStale = (sys: Sys, cap: CapabilityRow) => !sys.db.get('SELECT 1 FROM audits WHERE content_hash=? AND rules=? AND subject_id IN (?, ?) LIMIT 1', cap.contentHash, AUDIT_RULES, cap.id, cap.candidateId ?? '');

export function reauditIfStale(sys: Sys, capabilityId: string): boolean {
  const cap = getCapability(sys, capabilityId);
  if (!cap?.contentHash || cap.origin === 'host-inventory' || !isStale(sys, cap)) return false;
  const before = latestAudit(sys, cap);
  const stored = before && before.content_hash === cap.contentHash ? snapshotProvider(sys).read(cap.id) : null;
  if (!stored) return false;
  const known = new Set(stored.files.map((f) => f.path));
  const candidate = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
  const input: AuditInput = {
    kind: cap.record.kind,
    files: stored.files,
    skipped: before!.findings.filter((f: any) => f.id === 'unreviewed-content' && !known.has(f.file)).map((f: any) => ({ path: f.file, reason: String(f.message).replace(/^Not reviewed: /, '') })),
    declaredLicence: { spdx: cap.record.license.spdx || null, evidence: cap.record.license.evidence },
    publisher: cap.record.publisher,
    codeHolder: candidate ? codeHolder(candidate) : null,
    statedRepo: candidate && listingRepo(candidate),
    provenanceVerified: cap.record.provenance.verified,
    settings: sys.settings(),
  };
  const audit = auditPackage(input);
  storeAudit(sys, 'capability', cap.candidateId ?? cap.id, stored.contentHash, audit);
  upsertCapability(sys, { ...cap.record, permissions: audit.permissions, executables: audit.executables, license: audit.licence, security: { tier: audit.tier, trust: cap.record.security.trust, critical: audit.critical, findings: audit.findings.length } });
  emit(sys.db, 'audit.refreshed', cap.id, { tier: audit.tier, critical: audit.critical, high: audit.high });
  return true;
}

export function refreshAudits(sys: Sys): { capabilityId: string; reason: string }[] {
  const suspended: { capabilityId: string; reason: string }[] = [];
  const stale = sys.db.all<{ id: string }>("SELECT id FROM capabilities c WHERE status='approved' AND content_hash IS NOT NULL AND NOT EXISTS (SELECT 1 FROM audits a WHERE a.content_hash=c.content_hash AND a.rules=? AND (c.origin='host-inventory' OR a.subject_id IN (c.id, c.candidate_id)))", AUDIT_RULES);
  for (const { id } of stale) {
    try {
      const cap = getCapability(sys, id)!;
      if (cap.origin === 'host-inventory') {
        const check = verifyHostApproval(sys, id);
        if (check.suspended) suspended.push({ capabilityId: id, reason: check.reason! });
        continue;
      }
      if (!reauditIfStale(sys, id)) throw new Error('its stored copy or its first audit is gone, so the newer rules could not check it');
      const audit = latestAudit(sys, cap)!;
      const risk = riskClass(sys, id);
      const reason = audit.critical > 0 ? `an audit with newer rules found ${audit.critical} critical problem(s)` : isAutomatic(sys, id) && risk.cls !== 'instruction-only' ? `an audit with newer rules found more than instructions in it (${risk.reasons.slice(0, 2).join('; ')})` : '';
      if (reason && suspendCapability(sys, id, reason)) suspended.push({ capabilityId: id, reason });
    } catch (e: any) {
      emit(sys.db, 'audit.refresh-failed', id, { error: e.message });
    }
  }
  return suspended;
}
