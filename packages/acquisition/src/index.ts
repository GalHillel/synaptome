import fs from 'node:fs';
import path from 'node:path';
import { AdapterRegistry, TargetTaken, leftBehind, treeDigest } from '@synaptome/adapters/base';
import { readHostPackage } from '@synaptome/connectors';
import {
  type CandidateRow, type CapabilityRecord, type CapabilityRow, type FetchedFile, type FetchedPackage, type GateCheck, type HostAdapter, type PermissionPolicy, type Sys,
  AUDIT_RULES, LICENCE_FILE, PERMISSIONS, assertOwner, capabilityHistory, emit, estimateTokens, getCandidate, getCapability, hashFiles, inferDomain, listingRepo, isRepositoryLicence, j, listCapabilities, normalizedHash, notify, nowIso, comparablePath, parseFrontmatter, pj, relate,
  readTree, realPathOf, sha256, shortHash, slug, snapshotProvider, storageProblem, toList, tokenize, transitionCapability, upsertCapability, writeSnapshot, writeTree,
} from '@synaptome/core';
import { type ConnectorRegistry, publisherIdentity, recordIdentity, scan, syncSources } from '@synaptome/discovery';
import { type AuditResult, type Scorecard, auditPackage, extractDependencies, scorePackage } from '@synaptome/security';
import { codeHolder, decideByRules, denyList, dynamicTestCheck, policyFacts, probeIsolation } from './policy';

export * from './policy';

export * from './grants';
import { applyStandingPolicy, grantCovering, recordStages, suspendCapability, writeLedger } from './grants';
export * from './adopt';
export * from './autonomy';
export { type LogCheck, listAutonomyLog, logAutonomy, reanchorAutonomyLog, verifyAutonomyLog } from './anchor';
export * from './lineage';
export * from './refresh';
import { activeAdoption, storedAudit, verifyHostApproval } from './adopt';
import { ownerWithdrawal, retiredByPerson, withdrawCopies } from './lineage';
import { reauditIfStale } from './refresh';

export function storeDependencies(sys: Sys, capabilityId: string, files: FetchedFile[], frontmatter: Record<string, any>) {
  const found = extractDependencies(files, frontmatter);
  sys.db.tx(() => {
    sys.db.run('DELETE FROM dependencies WHERE capability_id = ?', capabilityId);
    for (const d of found) sys.db.run('INSERT INTO dependencies (capability_id, kind, name, spec, required, evidence, created_at) VALUES (?,?,?,?,?,?,?)', capabilityId, d.kind, d.name, d.spec, d.required, d.evidence, nowIso());
  });
  return found;
}

export function listDependencies(sys: Sys, capabilityId: string) {
  return sys.db.all<any>('SELECT kind, name, spec, required, evidence FROM dependencies WHERE capability_id = ? ORDER BY kind, name', capabilityId).map((r) => ({ ...r, required: !!r.required, advisories: 'not checked' }));
}

export interface Deps {
  connectors: ConnectorRegistry;
  adapters: AdapterRegistry;
}

export class AcquisitionError extends Error {
  constructor(public code: 'not-found' | 'blocked' | 'not-approved' | 'conflict' | 'unsupported' | 'budget' | 'not-staged' | 'needs-confirmation' | 'failed' | 'invalid' | 'busy' | 'modified', message: string, public hint?: string) {
    super(message);
  }
}

export interface EvaluationReport {
  candidateId: string;
  capabilityId: string | null;
  contentHash: string;
  state: string;
  tier: string;
  trust: string;
  score: number | null;
  unknowns: string[];
  findings: { critical: number; high: number; total: number };
  licence: { spdx: string; compatible: string; evidence: string };
  duplicateOf: string | null;
  gate: GateOutcome | null;
  autoInstalled: string[];
  summary: string;
}

export function latestAudit(sys: Sys, cap: { id: string; candidateId: string | null; contentHash?: string | null }) {
  const r = sys.db.get<any>('SELECT * FROM audits WHERE subject_id IN (?, ?) ORDER BY (content_hash IS ?) DESC, id DESC LIMIT 1', cap.id, cap.candidateId ?? '', cap.contentHash ?? null);
  return r ? { ...r, findings: pj<any[]>(r.findings, []), license: pj<any>(r.license, {}), permissions: pj<Record<string, boolean>>(r.permissions, {}) } : null;
}

export function storeAudit(sys: Sys, subjectType: string, subjectId: string, contentHash: string, a: AuditResult): number {
  return Number(
    sys.db.run('INSERT INTO audits (subject_type, subject_id, content_hash, tier, trust, license, findings, permissions, summary, critical, rules, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', subjectType, subjectId, contentHash, a.tier, a.trust, j(a.licence), j(a.findings), j(a.permissions), a.summary, a.critical, AUDIT_RULES, nowIso()).lastInsertRowid,
  );
}
export function storeScore(sys: Sys, subjectId: string, s: Scorecard) {
  sys.db.run('INSERT INTO scores (subject_id, total, dimensions, unknowns, weights, created_at) VALUES (?,?,?,?,?,?)', subjectId, s.total, j(s.dimensions), j(s.unknowns), j(s.weights), nowIso());
}

const USE = /\b(use (this |it )?(skill |agent )?(when|for|to)|when (the )?user|whenever|triggers?)\b/i;
const NO_USE = /\b(do not use|don['\u2019]t use|not for|avoid (using|when)|out of scope)\b/i;
const asksForUse = (sentence: string) => USE.test(sentence.replace(new RegExp(`${NO_USE.source}[^,;]*`, 'gi'), ''));

function sentences(text: string, fits: (sentence: string) => boolean): string[] {
  return text.split(/(?<=[.!?])\s+/).filter(fits).map((s) => s.trim().slice(0, 240)).slice(0, 5);
}

function buildRecord(sys: Sys, id: string, cand: CandidateRow, files: FetchedFile[], pkg: Pick<FetchedPackage, 'provenance' | 'skipped'>, audit: AuditResult, score: Scorecard, deps: Deps): CapabilityRecord {
  const fm = audit.frontmatter;
  const name = typeof fm.name === 'string' && fm.name ? fm.name : cand.name;
  const description = typeof fm.description === 'string' && fm.description ? fm.description : cand.description;
  const entry = files.find((f) => f.path === audit.entryFile);
  const tags = [...new Set([...cand.topics, ...toList(fm.tags), ...toList(fm.keywords)].map((t) => t.toLowerCase()))].slice(0, 20);
  const kind = cand.kind as CapabilityRecord['kind'];
  return {
    id,
    schemaVersion: 1,
    name,
    description,
    kind,
    domain: inferDomain(`${name} ${description} ${tags.join(' ')}`),
    category: kind,
    tags,
    supportedTasks: [],
    activation: sentences(description, asksForUse),
    exclusion: sentences(`${description} ${entry ? parseFrontmatter(entry.content).body.slice(0, 4000) : ''}`, (s) => NO_USE.test(s)),
    inputs: [],
    outputs: [],
    platforms: deps.adapters.list().filter((a) => a.supportedKinds.includes(kind)).map((a) => a.id),
    dependencies: toList(fm.dependencies ?? fm.compatibility),
    permissions: audit.permissions,
    networkRequired: !!audit.permissions.network,
    filesystemRequired: audit.executables.length > 0,
    executables: audit.executables,
    publisher: cand.publisher ?? '',
    repository: cand.repo ? `https://github.com/${cand.repo}` : cand.url ?? '',
    release: cand.upstreamVersion ?? '',
    commit: cand.ref ?? '',
    license: audit.licence,
    provenance: { sourceId: cand.sourceId, url: pkg.provenance.url, fetchedAt: nowIso(), verified: pkg.provenance.verified, method: pkg.provenance.method },
    verification: pkg.provenance.verified && audit.licence.compatible === 'yes' && audit.unreviewed === 0 ? 'verified' : pkg.provenance.verified ? 'partial' : 'unverified',
    security: { tier: audit.tier, trust: audit.trust, critical: audit.critical, findings: audit.findings.length },
    quality: { total: score.total, dimensions: score.dimensions, unknowns: score.unknowns },
    contextCost: entry ? estimateTokens(entry.content) : 0,
    benchmarks: [],
    weaknesses: [...score.unknowns.map((u) => `no evidence for ${u}`), ...pkg.skipped.map((s) => `${s.path}: ${s.reason}`)].slice(0, 12),
    conflicts: [],
    alternatives: cand.overlap.map((o) => o.id),
    installLocations: [],
    updateStatus: 'current',
    lastAuditAt: nowIso(),
    entryFile: audit.entryFile,
    fileCount: files.length,
  };
}

export function runFunctionalTests(sys: Sys, deps: Deps, cap: CapabilityRow, files: FetchedFile[]) {
  const checks: { id: string; passed: boolean; detail: string }[] = [];
  const adapter = deps.adapters.list().find((a) => a.supportedKinds.includes(cap.kind as any) && a.status !== 'UNSUPPORTED');
  if (!adapter) checks.push({ id: 'host-materialize', passed: false, detail: `no host adapter supports kind "${cap.kind}"` });
  else {
    const tmpRoot = path.join(sys.paths.cache, 'functional', `${slug(cap.id)}-${Date.now()}`);
    try {
      const target = adapter.targetFor(cap as any, 'sandbox', tmpRoot);
      adapter.materialize(cap.record, files, target);
      const v = adapter.verify(cap.record, target);
      checks.push({ id: 'host-materialize', passed: v.ok, detail: `${adapter.id}: ${v.detail}` });
      adapter.remove(target);
      checks.push({ id: 'host-remove', passed: !adapter.ops.exists(target), detail: 'staged copy removed cleanly (rollback path)' });
    } catch (e: any) {
      checks.push({ id: 'host-materialize', passed: false, detail: e.message });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
  const q = tokenize(`${cap.name.replace(/[-_]/g, ' ')} ${cap.description}`).slice(0, 8).join(' ');
  const pos = q ? listCapabilities(sys, { q, limit: 5 }).items.findIndex((c) => c.id === cap.id) : -1;
  checks.push({ id: 'activation-self', passed: pos >= 0, detail: pos >= 0 ? `retrieved at position ${pos + 1} for its own description terms` : 'not retrieved in the top 5 for its own description terms' });
  if (cap.snapshotPath) {
    let ok = false;
    try {
      ok = snapshotProvider(sys).read(cap.id)?.contentHash === cap.contentHash;
    } catch {
      ok = false;
    }
    checks.push({ id: 'snapshot-integrity', passed: ok, detail: ok ? 'canonical snapshot re-read and hash verified' : 'snapshot hash mismatch' });
  }
  const passed = checks.filter((c) => c.passed).length;
  const summary = { passed, total: checks.length, detail: checks.map((c) => `${c.id}:${c.passed ? 'pass' : 'FAIL'}`).join(' ') };
  sys.db.run('INSERT INTO eval_runs (subject_id, suite, runner, status, results, summary, created_at) VALUES (?,?,?,?,?,?,?)', cap.id, 'functional', 'deterministic', 'completed', j(checks), j(summary), nowIso());
  return { ...summary, checks };
}

function connectorOf(deps: Deps, cand: { sourceId: string; name: string }) {
  const connector = deps.connectors.list().find((c) => c.id === cand.sourceId);
  if (!connector) throw new AcquisitionError('invalid', `cannot read ${cand.name} again: the source "${cand.sourceId}" is not part of this installation`, 'what is already registered keeps working; it gets no updates');
  return connector;
}

function statedLicence(sys: Sys, cand: CandidateRow, pkg: FetchedPackage) {
  if (pkg.license) return pkg.license;
  const foundHere = !cand.licenseEvidence?.startsWith('source declares ') && sys.db.get("SELECT 1 FROM audits WHERE subject_id=? AND json_extract(license, '$.evidence')=?", cand.id, cand.licenseEvidence);
  return foundHere ? undefined : { spdx: cand.licenseSpdx, evidence: cand.licenseEvidence };
}

export async function evaluateCandidate(sys: Sys, deps: Deps, candidateId: string, opts: { ref?: string } = {}): Promise<EvaluationReport> {
  const cand = getCandidate(sys, candidateId);
  if (!cand) throw new AcquisitionError('not-found', `No candidate "${candidateId}"`);
  if (cand.sourceId === 'local-claude') throw new AcquisitionError('invalid', 'Local inventory items are indexed with `synaptome inventory`, not acquired');
  const settings = sys.settings();
  const connector = connectorOf(deps, cand);

  const pkg = await connector.fetchPackage({ externalId: cand.externalId, repo: cand.repo, ref: opts.ref ?? cand.ref, path: cand.path, raw: cand.raw });
  if (!pkg.files.length) throw new AcquisitionError('failed', `Source returned no readable files for ${cand.name}`);
  const contentHash = hashFiles(pkg.files);
  const audit = auditPackage({ kind: cand.kind as any, files: pkg.files, skipped: pkg.skipped, declaredLicence: statedLicence(sys, cand, pkg), publisher: cand.publisher, codeHolder: codeHolder(cand), statedRepo: listingRepo(cand), provenanceVerified: pkg.provenance.verified, settings });
  const base: EvaluationReport = {
    candidateId: cand.id, capabilityId: null, contentHash, state: 'audited', tier: audit.tier, trust: audit.trust, score: null, unknowns: [],
    findings: { critical: audit.critical, high: audit.high, total: audit.findings.length }, licence: audit.licence, duplicateOf: null, gate: null, autoInstalled: [], summary: audit.summary,
  };
  const unstorable = storageProblem(pkg.files.map((f) => f.path));
  if (unstorable) {
    sys.db.run("UPDATE candidates SET state='blocked', recommended_action='blocked' WHERE id=?", cand.id);
    emit(sys.db, 'security.blocked', cand.id, { name: cand.name, reasons: [unstorable] });
    if (cand.capabilityId) suspendCapability(sys, cand.capabilityId, `the newest upstream version cannot be stored safely (${unstorable})`);
    return { ...base, state: 'blocked', summary: `BLOCKED — ${unstorable}` };
  }
  const normHash = normalizedHash(pkg.files);
  const qPath = path.join(sys.paths.quarantine, cand.id, contentHash.slice(0, 16));
  if (!fs.existsSync(qPath)) {
    writeTree(qPath, pkg.files);
    fs.writeFileSync(path.join(qPath, '.quarantine.json'), JSON.stringify({ candidateId: cand.id, source: cand.sourceId, provenance: pkg.provenance, skipped: pkg.skipped, contentHash, quarantinedAt: nowIso() }, null, 2));
  }
  const fileList = pkg.files.map((f) => ({ path: f.path, size: f.size, sha256: sha256(f.content) }));
  const twin = sys.db.get<any>("SELECT id, capability_id FROM candidates WHERE id != ? AND content_hash = ? AND state = 'registered' LIMIT 1", cand.id, contentHash);
  const near = sys.db.all<any>('SELECT id, name FROM candidates WHERE id != ? AND norm_hash = ? AND content_hash != ? LIMIT 5', cand.id, normHash, contentHash);
  const overlap = [...cand.overlap, ...near.filter((n) => !cand.overlap.some((o) => o.id === n.id)).map((n) => ({ id: n.id, name: n.name, similarity: 0.98, basis: 'identical after whitespace/case normalisation' }))];
  sys.db.run("UPDATE candidates SET recommended_action='retry', next_try_at=?, state=?, files=?, content_hash=?, norm_hash=?, quarantine_path=?, ref=COALESCE(?, ref), overlap=?, duplicate_of=COALESCE(?, duplicate_of) WHERE id=?", new Date(Date.now() + RETRY_AFTER_MS).toISOString(), 'quarantined', j(fileList), contentHash, normHash, qPath, pkg.ref ?? opts.ref ?? null, j(overlap), twin?.id ?? null, cand.id);
  emit(sys.db, 'candidate.quarantined', cand.id, { name: cand.name, files: pkg.files.length, skipped: pkg.skipped.length });

  storeAudit(sys, 'candidate', cand.id, contentHash, audit);
  const fmName = typeof audit.frontmatter.name === 'string' && audit.frontmatter.name ? audit.frontmatter.name : cand.name;
  const fmDesc = typeof audit.frontmatter.description === 'string' && audit.frontmatter.description ? audit.frontmatter.description : cand.description;
  sys.db.run('UPDATE candidates SET state=?, name=?, description=?, license_spdx=?, license_evidence=? WHERE id=?', 'audited', fmName, fmDesc, audit.licence.spdx || null, audit.licence.evidence, cand.id);
  emit(sys.db, 'audit.completed', cand.id, { name: fmName, tier: audit.tier, critical: audit.critical, high: audit.high, licence: audit.licence.spdx || 'unknown' });

  base.duplicateOf = twin?.id ?? null;
  if (audit.tier === 'C') {
    sys.db.run("UPDATE candidates SET state='blocked', recommended_action='blocked' WHERE id=?", cand.id);
    emit(sys.db, 'security.blocked', cand.id, { name: fmName, reasons: audit.findings.filter((f) => f.severity === 'critical').map((f) => f.message).slice(0, 5) });
    if (cand.capabilityId) suspendCapability(sys, cand.capabilityId, `the newest upstream version was blocked by the audit (${audit.findings.filter((f) => f.severity === 'critical').map((f) => f.message).slice(0, 2).join('; ') || audit.summary})`);
    return { ...base, state: 'blocked', summary: `BLOCKED — ${audit.summary}` };
  }
  if (twin && !cand.capabilityId) {
    sys.db.run("UPDATE candidates SET recommended_action='skip-duplicate' WHERE id=?", cand.id);
    return { ...base, capabilityId: twin.capability_id, summary: `Exact duplicate of ${twin.id}; not registered twice. ${audit.summary}` };
  }

  const fresh = getCandidate(sys, cand.id)!;
  const prior = fresh.capabilityId ? getCapability(sys, fresh.capabilityId) : null;
  let capId = fresh.capabilityId ?? `${slug(fresh.publisher ?? fresh.sourceId)}.${slug(fmName)}`;
  const clash = getCapability(sys, capId);
  if (!fresh.capabilityId && clash && clash.candidateId !== cand.id) capId = `${capId}-${shortHash(cand.id, 4)}`;
  const adapterOk = deps.adapters.list().some((a) => a.supportedKinds.includes(cand.kind as any) && a.status !== 'UNSUPPORTED');
  const prelim = scorePackage({ kind: cand.kind as any, files: pkg.files, audit, provenanceVerified: pkg.provenance.verified, pushedAt: cand.pushedAt, hostCompatible: adapterOk, settings });
  const snap = writeSnapshot(sys, capId, pkg.files);
  const entry = pkg.files.find((f) => f.path === audit.entryFile);
  const record: any = buildRecord(sys, capId, fresh, pkg.files, pkg, audit, prelim, deps);
  record.licenceAccepted = keptAcceptance(prior, contentHash, audit, pkg.files);
  if (prior?.contentHash === contentHash && prior.trust === 'REVIEWED_COMMUNITY' && record.security.trust === 'UNKNOWN') record.security.trust = prior.trust;
  const decided = prior && (['rejected', 'deprecated'].includes(prior.status) || (prior.status === 'approved' && prior.contentHash === contentHash));
  let cap = upsertCapability(sys, record, { status: decided ? prior.status : 'registered', reason: prior ? `new version ${contentHash.slice(0, 12)} evaluated; it needs its own approval` : undefined, by: prior ? 'update' : undefined, origin: 'discovered', candidateId: cand.id, ...snap, version: cand.upstreamVersion ?? cand.ref ?? null, body: entry?.content ?? '' });
  sys.db.run('UPDATE candidates SET recommended_action=?, state=?, capability_id=?, update_available=0, attempts=0, next_try_at=NULL WHERE id=?', cand.recommendedAction === 'retry' ? null : cand.recommendedAction ?? null, cap.status === 'rejected' ? 'rejected' : 'registered', capId, cand.id);
  storeDependencies(sys, capId, pkg.files, audit.frontmatter);

  const functional = runFunctionalTests(sys, deps, cap, pkg.files);
  const score = scorePackage({ kind: cand.kind as any, files: pkg.files, audit, provenanceVerified: pkg.provenance.verified, pushedAt: cand.pushedAt, hostCompatible: adapterOk, functional, settings });
  storeScore(sys, capId, score);
  cap = upsertCapability(sys, { ...cap.record, quality: { total: score.total, dimensions: score.dimensions, unknowns: score.unknowns }, weaknesses: [...score.unknowns.map((u) => `no evidence for ${u}`), ...pkg.skipped.map((s) => `${s.path}: ${s.reason}`)].slice(0, 12) });
  for (const o of overlap) {
    const other = sys.db.get<{ capability_id: string | null }>('SELECT capability_id FROM candidates WHERE id=?', o.id)?.capability_id;
    if (other && other !== capId) relate(sys, capId, 'overlaps', other, o.similarity, o.basis);
  }
  emit(sys.db, 'candidate.registered', cand.id, { capabilityId: capId, score: score.total, tier: audit.tier });

  const policy = promotionPolicy(sys, deps);
  const host = settings.hosts.targets[0] ?? 'claude-code';
  const gate = policy.evaluate(capId, host) as GateOutcome;
  recordGate(sys, capId, host, gate, 'policy');
  const autoInstalled: string[] = [];
  const gateSummary = gate.checks.map((c) => `${c.id}: ${c.result}`);
  const baseline = lastApprovedVersion(sys, capId);
  const isNew = !!baseline && baseline.contentHash !== cap.contentHash;
  const material = isNew ? materialChanges(sys, cap, baseline, pkg.files, audit, settings) : [];
  if (isNew && prior?.status === 'approved') {
    writeLedger(sys, { capabilityId: capId, version: String(cap.contentHash ?? ''), action: 'drop-back', permission: 'approve-static-skill', rule: 'new version', why: material.length ? `new version differs materially: ${material.join('; ')}` : 'new version without material changes', evidence: gateSummary, changes: `${capId}: approved -> registered for version ${String(cap.contentHash).slice(0, 12)}`, undo: `synaptome approve ${capId} (after review)`, actor: 'policy' });
  }
  let approvedNow = false;
  let approvalNote = '';
  if (cap.status === 'approved') {
    if (gate.decision === 'blocked') suspendCapability(sys, capId, `the gate now blocks it (${gate.blockers.join('; ')})`);
    else approvalNote = 'unchanged content, still approved';
  } else if (material.length) {
    approvalNote = `a person decides: the new version differs materially from the approved one (${material.join('; ')})`;
  } else if (gate.decision === 'auto-promote') {
    if (isNew && !grantCovering(sys, capId, 'auto-upgrade').grant && !settings.policy.legacyAutoApprove) approvalNote = 'a person decides: no standing grant allows automatic upgrades';
    else {
      const sp = applyStandingPolicy(sys, capId, true, gateSummary);
      approvedNow = sp.approved;
      approvalNote = sp.approved ? `approved under ${sp.why}` : `a person decides: ${sp.why}`;
      if (!sp.approved && settings.policy.legacyAutoApprove && !settings.autonomy.emergencyStop && !ownerWithdrawal(sys, cap)) {
        sys.db.tx(() => {
          transitionCapability(sys, capId, 'approved', { reason: `promotion gate passed every check (score ${score.total}); policy.legacyAutoApprove is on`, by: 'policy', payload: { score: score.total } });
          writeLedger(sys, { capabilityId: capId, version: String(cap.contentHash ?? ''), action: 'approve', permission: 'approve-static-skill', rule: 'policy.legacyAutoApprove', why: 'every gate check passed and the 0.2.x automatic approval setting is on', evidence: gateSummary, changes: `${capId}: registered -> approved`, undo: `synaptome reject ${capId} --reason <why>`, actor: 'policy' });
        });
        approvedNow = true;
        approvalNote = 'approved by policy.legacyAutoApprove';
      }
    }
  }
  recordStages(sys, capId);
  if (approvedNow) {
    if (settings.policy.autoInstall === 'sandbox') {
      for (const h of settings.hosts.targets) {
        try {
          autoInstalled.push(install(sys, deps, capId, { host: h, scope: 'sandbox', by: 'policy' }).id);
        } catch (e: any) {
          emit(sys.db, 'install.failed', capId, { host: h, scope: 'sandbox', error: e.message });
        }
      }
    }
  }
  return { ...base, capabilityId: capId, state: cap.status === 'rejected' ? 'rejected' : 'registered', score: score.total, unknowns: score.unknowns, gate, autoInstalled, summary: `${audit.summary} Score ${score.total}. Gate: ${gate.decision}.${approvalNote ? ` Approval: ${approvalNote}.` : ''}` };
}

const RETRY_AFTER_MS = 5 * 60_000;
const LIMITED_FOR_MS = 60_000;
const RETRY_AT_MOST_MS = 24 * 3600_000;

export async function evaluateQueue(sys: Sys, deps: Deps, limit = 5): Promise<(EvaluationReport | { candidateId: string; error: string })[]> {
  const ids = sys.db.all<{ id: string }>(
    `SELECT id FROM candidates WHERE source_id IN (SELECT value FROM json_each(?)) AND (state='queued' OR (state IN ('quarantined', 'audited') AND recommended_action='retry'))
       AND (next_try_at IS NULL OR next_try_at <= ?) ORDER BY attempts ASC, rank DESC, first_seen_at ASC LIMIT ?`,
    j(deps.connectors.list().map((c) => c.id).filter((id) => id !== 'local-claude')), nowIso(), limit,
  ).map((r) => r.id);
  const out: (EvaluationReport | { candidateId: string; error: string })[] = [];
  const limitedSources = new Set<string>();
  for (const id of ids) {
    const { sourceId } = getCandidate(sys, id)!;
    if (limitedSources.has(sourceId)) continue;
    try {
      out.push(await evaluateCandidate(sys, deps, id));
    } catch (e: any) {
      const limited = /rate limit/i.test(e.message);
      const attempts = getCandidate(sys, id)!.attempts + (limited ? 0 : 1);
      const wait = limited ? LIMITED_FOR_MS : Math.min(RETRY_AT_MOST_MS, RETRY_AFTER_MS * 2 ** (attempts - 1));
      sys.db.run("UPDATE candidates SET recommended_action='retry', attempts=?, next_try_at=? WHERE id=?", attempts, new Date(Date.now() + wait).toISOString(), id);
      emit(sys.db, 'candidate.evaluation-failed', id, { error: e.message, attempts });
      out.push({ candidateId: id, error: e.message });
      if (limited) limitedSources.add(sourceId);
    }
  }
  return out;
}

interface ApprovedVersion { contentHash: string | null; publisher: string | null; files: FetchedFile[] | null }

function lastApprovedVersion(sys: Sys, capabilityId: string): ApprovedVersion | null {
  const r = sys.db.get<{ content_hash: string | null; publisher: string | null; snapshot_path: string | null }>(
    `SELECT t.content_hash, v.publisher, v.snapshot_path FROM capability_transitions t
       LEFT JOIN capability_versions v ON v.capability_id = t.capability_id AND v.content_hash = t.content_hash
       WHERE t.capability_id = ? AND t.to_status = 'approved' ORDER BY t.id DESC LIMIT 1`,
    capabilityId,
  );
  return r ? { contentHash: r.content_hash, publisher: r.publisher, files: r.content_hash && r.snapshot_path ? readVersionFiles({ contentHash: r.content_hash, snapshotPath: r.snapshot_path }) : null } : null;
}

function materialChanges(sys: Sys, cap: CapabilityRow, approved: ApprovedVersion, files: FetchedFile[], audit: AuditResult, settings: ReturnType<Sys['settings']>): string[] {
  if (!approved.files) return ['the version approved before is not stored, so the two cannot be compared'];
  const before = auditPackage({ kind: cap.kind as any, files: approved.files, publisher: approved.publisher, settings });
  const licenceBefore = pj<any>(sys.db.get<{ license: string }>('SELECT license FROM audits WHERE content_hash=? AND subject_id IN (?, ?) ORDER BY id DESC LIMIT 1', approved.contentHash, cap.id, cap.candidateId ?? '')?.license, {}).spdx ?? before.licence.spdx;
  const out: string[] = [];
  if (before.tier !== audit.tier) out.push(`tier ${before.tier} -> ${audit.tier}`);
  const programs = audit.executables.filter((e) => !before.executables.includes(e));
  if (programs.length) out.push(`new programs: ${programs.slice(0, 5).join(', ')}`);
  const had = truePerms(before.permissions);
  const added = truePerms(audit.permissions).filter((p) => !had.includes(p));
  if (added.length) out.push(`new permissions: ${added.join(', ')}`);
  if ((approved.publisher ?? '') !== cap.record.publisher) out.push(`publisher ${approved.publisher || 'unknown'} -> ${cap.record.publisher || 'unknown'}`);
  if ((licenceBefore || '') !== (audit.licence.spdx || '')) out.push(`licence ${licenceBefore || 'unknown'} -> ${audit.licence.spdx || 'unknown'}`);
  const needs = (list: ReturnType<typeof extractDependencies>) => list.map((d) => `${d.name}${d.spec ? ` ${d.spec}` : ''} (${d.kind})`);
  const neededBefore = needs(extractDependencies(approved.files, before.frontmatter));
  const newNeeds = needs(extractDependencies(files, audit.frontmatter)).filter((d) => !neededBefore.includes(d));
  if (newNeeds.length) out.push(`new or changed dependencies: ${newNeeds.slice(0, 5).join(', ')}`);
  return out;
}

const licenceTerms = (audit: Pick<AuditResult, 'licence' | 'frontmatter'>, files: FetchedFile[]) =>
  sha256([audit.licence.spdx, String(audit.frontmatter.license ?? ''), ...files.filter((f) => LICENCE_FILE.test(f.path) || isRepositoryLicence(f.path)).sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => f.content)].join('\0'));

export function acceptedLicence(reason: string, by: string, cap: CapabilityRow, files: FetchedFile[]) {
  const licence = cap.record.license as AuditResult['licence'];
  const { data: frontmatter } = parseFrontmatter(files.find((f) => f.path === cap.record.entryFile)?.content ?? '');
  return { reason: reason.trim(), at: nowIso(), by, spdx: licence.spdx || 'unknown', terms: licenceTerms({ licence, frontmatter }, files) };
}

function keptAcceptance(prior: CapabilityRow | null, contentHash: string, audit: AuditResult, files: FetchedFile[]) {
  const accepted = (prior?.record as any)?.licenceAccepted;
  if (!accepted) return undefined;
  return (accepted.terms ? accepted.terms === licenceTerms(audit, files) : prior!.contentHash === contentHash) ? accepted : undefined;
}

export interface GateOutcome {
  checks: GateCheck[];
  passed: boolean;
  decision: 'auto-promote' | 'needs-approval' | 'blocked';
  blockers: string[];
  rule?: { id: string | null; effect: string; explanation: string };
}

export function promotionPolicy(sys: Sys, deps: Deps): PermissionPolicy {
  return {
    id: 'tiered-promotion-gate',
    evaluate(capabilityId: string, host: string): GateOutcome {
      if (!getCapability(sys, capabilityId)) throw new AcquisitionError('not-found', `No capability "${capabilityId}"`);
      reauditIfStale(sys, capabilityId);
      const cap = getCapability(sys, capabilityId)!;
      const settings = sys.settings();
      const rec = cap.record;
      const audit = latestAudit(sys, cap);
      const score = sys.db.get<any>('SELECT * FROM scores WHERE subject_id=? ORDER BY id DESC LIMIT 1', cap.id);
      const functional = sys.db.get<any>("SELECT * FROM eval_runs WHERE subject_id=? AND suite='functional' ORDER BY id DESC LIMIT 1", cap.id);
      const checks: GateCheck[] = [];
      const add = (id: string, label: string, result: GateCheck['result'], evidence: string) => checks.push({ id, label, result, evidence });
      const blockers: string[] = [];

      const pol = settings.policy;
      const facts = policyFacts(sys, cap);
      const { denied, unusable } = denyList(settings, facts);
      add('deny-rules', 'Not matched by an explicit deny rule', denied ? 'fail' : unusable.length ? 'unknown' : 'pass', denied ?? (unusable.length ? `policy.denyNamePatterns holds text that is not a valid regular expression: ${unusable.join(', ')}` : 'no deny rule matches'));
      if (denied) blockers.push('deny rule');

      if (!score) add('score', `Quality score ≥ ${pol.autoInstallThreshold}`, 'unknown', 'no score recorded');
      else add('score', `Quality score ≥ ${pol.autoInstallThreshold}`, score.total >= pol.autoInstallThreshold ? 'pass' : 'fail', `score ${score.total}; unknown dimensions: ${pj<string[]>(score.unknowns, []).join(', ') || 'none'}`);

      add('provenance', 'Verified provenance', rec.provenance.verified ? 'pass' : 'fail', rec.provenance.verified ? `${rec.provenance.method} — ${rec.provenance.url}` : `not verifiable (${rec.provenance.method || 'no method recorded'})`);
      const moved = cap.candidateId ? (getCandidate(sys, cap.candidateId)?.signals.publisherChange as any) : undefined;
      if (moved && !moved.acknowledgedAt) add('publisher', 'Publisher unchanged since last approval', 'fail', `upstream moved from ${moved.from.repo ?? moved.from.publisher} to ${moved.to.repo ?? moved.to.publisher}; approval by a person required`);
      else add('publisher', 'Publisher unchanged since last approval', 'pass', moved ? `owner change to ${moved.to.repo ?? moved.to.publisher} accepted ${String(moved.acknowledgedAt).slice(0, 10)}` : 'no change of owner recorded');

      const lic = rec.license.compatible;
      add('licence', 'Compatible licence', lic === 'yes' ? 'pass' : lic === 'no' ? 'fail' : 'unknown', `${rec.license.spdx || 'unknown'} — ${rec.license.evidence}`);
      if (lic === 'no' && !(rec as any).licenceAccepted) blockers.push(`licence ${rec.license.spdx}`);

      if (!audit) add('security', 'No unresolved critical or high security findings', 'unknown', 'no audit recorded');
      else {
        const sev = audit.findings.filter((f: any) => (f.severity === 'critical' || f.severity === 'high') && f.category !== 'licence');
        add('security', 'No unresolved critical or high security findings', sev.length ? 'fail' : 'pass', sev.length ? sev.slice(0, 3).map((f: any) => `${f.severity}: ${f.message} (${f.file}:${f.line})`).join('; ') : `audit #${audit.id}: none`);
        if (audit.critical > 0) blockers.push('critical security finding');
      }

      add('tier', 'Declarative only (Tier A)', rec.security.tier === 'A' ? 'pass' : 'fail', rec.security.tier === 'A' ? 'no executables, hooks, MCP, network or install steps' : rec.security.tier === 'B' ? `Tier B: ${rec.executables.length} executable file(s); permissions ${truePerms(rec.permissions).join(', ') || 'none'}` : 'Tier C');
      if (rec.security.tier === 'C') blockers.push('Tier C');

      const unrev = audit ? audit.findings.filter((f: any) => f.category === 'unreviewed') : null;
      add('reviewed', 'All package content reviewed', unrev == null ? 'unknown' : unrev.length ? 'unknown' : 'pass', unrev == null ? 'no audit recorded' : unrev.length ? `${unrev.length} item(s) not reviewed: ${unrev.slice(0, 3).map((f: any) => f.file).join(', ')}` : 'every file was read by the audit');

      const prevInstall = sys.db.get<any>("SELECT content_hash FROM installations WHERE capability_id=? AND host=? AND status='installed' ORDER BY created_at DESC LIMIT 1", cap.id, host);
      const prevAudit = prevInstall && prevInstall.content_hash !== cap.contentHash ? sys.db.get<any>('SELECT permissions FROM audits WHERE content_hash=? ORDER BY id DESC LIMIT 1', prevInstall.content_hash) : null;
      const now = truePerms(rec.permissions);
      if (prevAudit) {
        const before = truePerms(pj(prevAudit.permissions, {}));
        const added = now.filter((p) => !before.includes(p));
        add('permissions', 'No permission escalation', added.length ? 'fail' : 'pass', added.length ? `new permissions vs installed version: ${added.join(', ')}` : 'no new permissions vs installed version');
      } else add('permissions', 'No permission escalation', now.length ? 'fail' : 'pass', now.length ? `requests: ${now.join(', ')}` : 'requests no permissions beyond reading its own files');

      let adapter;
      try {
        adapter = deps.adapters.get(host);
      } catch {
        adapter = undefined;
      }
      if (!adapter || !adapter.supportedKinds.includes(cap.kind as any) || adapter.status === 'UNSUPPORTED') add('platform', 'Compatible target platform', 'fail', adapter ? `${adapter.title} adapter does not support kind "${cap.kind}"` : `no adapter for host "${host}"`);
      else add('platform', 'Compatible target platform', 'pass', `${adapter.title} adapter (${adapter.status}) supports ${cap.kind}`);
      if (adapter && adapter.supportedKinds.includes(cap.kind as any)) {
        let conflict = '';
        let unread = '';
        let real: string | null = null;
        try {
          real = adapter.targetFor(cap as any, 'real', sys.paths.sandboxHosts);
        } catch {
        }
        try {
          if (!real) conflict = '';
          else if (adapter.ops.exists(real) && !ownsTarget(adapter, real, cap.id)) conflict = `${real} already exists and is not managed by Synaptome for this capability`;
          else if (adapter.preflight) {
            const files = snapshotProvider(sys).read(cap.id)?.files;
            if (files) conflict = adapter.preflight(cap.record, files, real) ?? '';
          }
        } catch (e: any) {
          unread = `could not look for a conflict at ${real}: ${e.message}`;
        }
        const sameName = sys.db.get<any>("SELECT c.id FROM capabilities c JOIN installations i ON i.capability_id=c.id AND i.status='installed' AND i.host=? WHERE c.name=? AND c.id != ? LIMIT 1", host, cap.name, cap.id);
        if (!conflict && sameName) conflict = `capability ${sameName.id} with the same name is already installed for ${host}`;
        add('conflict', 'No conflicting installed capability', conflict ? 'fail' : unread ? 'unknown' : 'pass', conflict || unread || 'no installed capability shares its name or target');
      } else add('conflict', 'No conflicting installed capability', 'unknown', 'cannot check without a supporting adapter');

      if (!functional) add('functional', 'Functional tests passed', 'unknown', 'no functional test run recorded');
      else {
        const s = pj<any>(functional.summary, {});
        add('functional', 'Functional tests passed', s.passed === s.total && s.total > 0 ? 'pass' : 'fail', `${s.passed}/${s.total}: ${s.detail}`);
      }

      let rollback = false;
      try {
        rollback = !!cap.snapshotPath && snapshotProvider(sys).read(cap.id)?.contentHash === cap.contentHash;
      } catch {
        rollback = false;
      }
      add('rollback', 'Known rollback path', rollback ? 'pass' : 'fail', rollback ? 'immutable snapshot verified; installs are marker-guarded and removable' : 'no verifiable snapshot');

      const executable = (rec.executables?.length ?? 0) > 0 || ['mcp-server', 'hook', 'tool', 'extension', 'connector'].includes(cap.kind);
      const dyn = dynamicTestCheck(executable, probeIsolation);
      add('dynamic-test', 'Executable content tested in isolation', dyn.result, dyn.evidence);

      const rule = decideByRules(settings, facts);
      add('policy', 'Policy rules', rule.effect === 'deny' ? 'fail' : rule.effect === 'require-approval' ? 'unknown' : 'pass', rule.explanation);
      if (rule.effect === 'deny') blockers.push(`policy ${rule.rule?.id ?? 'default'}`);

      const passed = checks.every((c) => c.result === 'pass');
      const decision = blockers.length ? 'blocked' : passed ? 'auto-promote' : 'needs-approval';
      return { checks, passed, decision, blockers, rule: { id: rule.rule?.id ?? null, effect: rule.effect, explanation: rule.explanation } };
    },
  };
}

const truePerms = (p: Record<string, boolean>) => PERMISSIONS.filter((k) => p?.[k]);
const ownsTarget = (adapter: HostAdapter, target: string, capabilityId: string) => adapter.ops.owner(target) === capabilityId;
export function recordGate(sys: Sys, capId: string, host: string, g: GateOutcome, by: string) {
  sys.db.run('INSERT INTO gate_results (capability_id, host, checks, passed, decision, decided_by, created_at) VALUES (?,?,?,?,?,?,?)', capId, host, j({ checks: g.checks, blockers: g.blockers }), g.passed, g.decision, by, nowIso());
  emit(sys.db, 'gate.evaluated', capId, { decision: g.decision, failed: g.checks.filter((c) => c.result !== 'pass').map((c) => `${c.id}:${c.result}`) });
}
export function latestGate(sys: Sys, capId: string): (GateOutcome & { decidedBy: string; at: string; host: string }) | null {
  const r = sys.db.get<any>('SELECT * FROM gate_results WHERE capability_id=? ORDER BY id DESC LIMIT 1', capId);
  if (!r) return null;
  const c = pj<any>(r.checks, { checks: [], blockers: [] });
  return { checks: c.checks, blockers: c.blockers, passed: !!r.passed, decision: r.decision, decidedBy: r.decided_by, at: r.created_at, host: r.host };
}

export interface ApproveOptions {
  host?: string;
  acceptLicence?: string;
  by?: string;
  contentHash?: string;
}

export function approve(sys: Sys, deps: Deps, capabilityId: string, opts: ApproveOptions = {}): GateOutcome & { contentHash: string | null } {
  const by = opts.by ?? 'user';
  const host = opts.host ?? sys.settings().hosts.targets[0] ?? 'claude-code';
  const policy = promotionPolicy(sys, deps);
  if (getCapability(sys, capabilityId)) policy.evaluate(capabilityId, host);
  return sys.db.tx(() => {
    const cap = getCapability(sys, capabilityId);
    if (!cap) throw new AcquisitionError('not-found', `No capability "${capabilityId}"`);
    if (cap.origin === 'host-inventory') throw new AcquisitionError('invalid', `${capabilityId} is a host install: review it first (synaptome review ${capabilityId}), then approve it with the fingerprint the review shows`);
    if (opts.contentHash !== undefined) {
      if (!/^[0-9a-f]{12,64}$/i.test(opts.contentHash)) throw new AcquisitionError('invalid', 'the content to approve is named by its hash (at least the first 12 characters)', `synaptome inspect ${capabilityId} shows it`);
      if (!cap.contentHash?.startsWith(opts.contentHash.toLowerCase())) throw new AcquisitionError('conflict', `${capabilityId} changed since it was reviewed (${opts.contentHash.slice(0, 12)} reviewed, ${cap.contentHash?.slice(0, 12) ?? 'no content'} now). Nothing was approved; review it again.`);
    }
    if (opts.acceptLicence?.trim()) {
      const files = snapshotProvider(sys).read(capabilityId)?.files ?? [];
      upsertCapability(sys, { ...cap.record, licenceAccepted: acceptedLicence(opts.acceptLicence, by, cap, files) });
      emit(sys.db, 'licence.accepted', capabilityId, { reason: opts.acceptLicence.trim() });
    }
    const gate = policy.evaluate(capabilityId, host) as GateOutcome;
    if (gate.decision === 'blocked') throw new AcquisitionError('blocked', `Cannot approve ${capabilityId}: ${gate.blockers.join('; ')}`, gate.blockers.some((b) => b.startsWith('licence')) ? 'a licence outside the allow list needs an explicit --accept-licence "<reason>" (local use only)' : 'critical findings and deny rules cannot be overridden');
    if (cap.record.license.compatible === 'unknown' && !(getCapability(sys, capabilityId)!.record as any).licenceAccepted) throw new AcquisitionError('blocked', `Licence of ${capabilityId} is unknown`, 'approve with --accept-licence "<reason>" to record that you accept this for local use');
    recordGate(sys, capabilityId, host, gate, by);
    const unresolved = gate.checks.filter((c) => c.result !== 'pass').map((c) => c.id);
    const cand = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
    const moved = cand?.signals.publisherChange as any;
    if (cand && moved && !moved.acknowledgedAt) {
      const now = { publisher: moved.to.publisher ?? cand.publisher, repo: cand.repo && (moved.to.repo ?? cand.repo) };
      sys.db.run('UPDATE candidates SET publisher=?, repo=?, signals=? WHERE id=?', now.publisher, now.repo, j({ ...cand.signals, publisherChange: { ...moved, acknowledgedAt: nowIso(), acknowledgedBy: by } }), cand.id);
      recordIdentity(sys, cand.id, publisherIdentity({ ...cand, ...now }));
      emit(sys.db, 'publisher.accepted', capabilityId, { from: moved.from, to: moved.to });
    }
    const reviewed = getCapability(sys, capabilityId)!.record;
    if (reviewed.security.trust === 'UNKNOWN') upsertCapability(sys, { ...reviewed, security: { ...reviewed.security, trust: 'REVIEWED_COMMUNITY' } });
    transitionCapability(sys, capabilityId, 'approved', {
      reason: unresolved.length ? `approved by a person with unresolved checks: ${unresolved.join(', ')}` : 'approved by a person; every gate check passed',
      by,
      payload: { unresolved, contentHash: cap.contentHash },
    });
    return { ...gate, contentHash: cap.contentHash };
  });
}

export function reject(sys: Sys, capabilityId: string, reason: string) {
  const cap = getCapability(sys, capabilityId);
  if (!cap) throw new AcquisitionError('not-found', `No capability "${capabilityId}"`);
  if (sys.db.get("SELECT 1 FROM installations WHERE capability_id=? AND status='installed' AND scope != 'external'", capabilityId)) throw new AcquisitionError('conflict', `${capabilityId} is installed; uninstall or roll back first`);
  sys.db.tx(() => {
    transitionCapability(sys, capabilityId, 'rejected', { reason: reason || 'rejected', by: 'user' });
    if (cap.candidateId) sys.db.run("UPDATE candidates SET state='rejected', recommended_action='rejected' WHERE id=?", cap.candidateId);
    withdrawCopies(sys, 'user');
  });
}

export const INSTALLATION_STATUS = ['installed', 'rolled_back', 'uninstalled', 'failed', 'superseded'] as const;

export interface InstallationRow {
  id: string;
  capabilityId: string;
  host: string;
  scope: 'sandbox' | 'real' | 'external';
  targetPath: string;
  version: string | null;
  contentHash: string;
  status: (typeof INSTALLATION_STATUS)[number];
  previousId: string | null;
  backupPath: string | null;
  verified: boolean;
  verifyDetail: string | null;
  treeHash: string | null;
  createdAt: string;
  updatedAt: string;
  name?: string;
}
const mapInst = (r: any): InstallationRow => ({ id: r.id, capabilityId: r.capability_id, host: r.host, scope: r.scope, targetPath: r.target_path, version: r.version, contentHash: r.content_hash, status: r.status, previousId: r.previous_id, backupPath: r.backup_path, verified: !!r.verified, verifyDetail: r.verify_detail, treeHash: r.tree_hash ?? null, createdAt: r.created_at, updatedAt: r.updated_at, name: r.name });

export function listInstallations(sys: Sys, f: { managedOnly?: boolean; status?: string; limit?: number } = {}): InstallationRow[] {
  const where = [f.managedOnly ? "i.scope != 'external'" : '1', f.status ? 'i.status = ?' : '1'].join(' AND ');
  return sys.db.all<any>(`SELECT i.*, c.name FROM installations i LEFT JOIN capabilities c ON c.id = i.capability_id WHERE ${where} ORDER BY i.created_at DESC LIMIT ?`, ...(f.status ? [f.status] : []), f.limit ?? 200).map(mapInst);
}
export function getInstallation(sys: Sys, id: string): InstallationRow | null {
  const r = sys.db.get<any>('SELECT i.*, c.name FROM installations i LEFT JOIN capabilities c ON c.id = i.capability_id WHERE i.id=?', id);
  return r ? mapInst(r) : null;
}

export { treeDigest };

function takeBackup(adapter: HostAdapter, target: string, dir: string) {
  adapter.ops.backup(target, dir);
  fs.writeFileSync(`${dir}.sha256`, treeDigest(dir) ?? '');
}
function backupIntact(dir: string, legacyExpected: string | null): boolean {
  if (!fs.existsSync(dir)) return false;
  if (fs.existsSync(`${dir}.sha256`)) return fs.readFileSync(`${dir}.sha256`, 'utf8') === treeDigest(dir);
  return !legacyExpected || treeDigest(dir) === legacyExpected;
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function lockIsStale(row: { pid: number; acquired_at: string }): boolean {
  if (Date.now() - Date.parse(row.acquired_at) > 10 * 60_000) return true;
  try {
    process.kill(row.pid, 0);
    return false;
  } catch (e: any) {
    return e.code === 'ESRCH';
  }
}
const placeOf = (target: string) => path.join(realPathOf(path.dirname(path.resolve(target))), path.basename(target));
export const hostLockKey = (target: string) => shortHash(placeOf(target.replace(/(\.[a-z]+)#[^/\\#]+$/i, '$1')).toLowerCase(), 16);

export function withHostLock<T>(sys: Sys, target: string, fn: () => T, waitMs = 20_000): T {
  const key = hostLockKey(target);
  const token = `${process.pid}:${crypto.randomUUID()}`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    let acquired = false;
    sys.db.tx(() => {
      const row = sys.db.get<{ holder: string; pid: number; acquired_at: string }>('SELECT holder, pid, acquired_at FROM host_locks WHERE lock_key=?', key);
      if (row && !lockIsStale(row)) return;
      if (row) lockTrace('stale-takeover', key, row.holder);
      sys.db.run('INSERT INTO host_locks (lock_key, target, holder, pid, acquired_at) VALUES (?,?,?,?,?) ON CONFLICT(lock_key) DO UPDATE SET target=excluded.target, holder=excluded.holder, pid=excluded.pid, acquired_at=excluded.acquired_at', key, target, token, process.pid, nowIso());
      acquired = true;
    });
    if (acquired) break;
    if (Date.now() > deadline) throw new AcquisitionError('busy', `Another process is changing ${target}`, 'retry when it has finished');
    sleepSync(20 + Math.floor(Math.random() * 40));
  }
  lockTrace('acquire', key, token);
  try {
    return fn();
  } finally {
    lockTrace('release', key, token);
    sys.db.run('DELETE FROM host_locks WHERE lock_key=? AND holder=?', key, token);
  }
}

function lockTrace(event: string, key: string, holder: string) {
  const out = process.env.SYNAPTOME_LOCK_TRACE;
  if (out) fs.appendFileSync(out, `${process.hrtime.bigint()} ${Date.now()} ${process.pid} ${event} ${key} ${holder}\n`);
}

function assertVersionName(hashOrPrefix: string) {
  if (!/^[0-9a-f]{8,}$/i.test(hashOrPrefix)) throw new AcquisitionError('invalid', `"${hashOrPrefix}" is not a content hash (at least 8 hexadecimal characters)`);
}

function recordedVersion(sys: Sys, capabilityId: string, hashOrPrefix: string): { contentHash: string; snapshotPath: string; version: string | null } {
  assertVersionName(hashOrPrefix);
  const rows = sys.db.all<any>('SELECT content_hash, snapshot_path, version FROM capability_versions WHERE capability_id=? AND content_hash LIKE ?', capabilityId, `${hashOrPrefix.toLowerCase()}%`);
  if (!rows.length) throw new AcquisitionError('not-found', `No recorded version ${hashOrPrefix} of ${capabilityId}`, `list its versions with: synaptome inspect ${capabilityId}`);
  if (rows.length > 1) throw new AcquisitionError('invalid', `${hashOrPrefix} matches ${rows.length} versions of ${capabilityId}; give more characters`);
  return { contentHash: rows[0].content_hash, snapshotPath: rows[0].snapshot_path, version: rows[0].version };
}
function readVersionFiles(v: { contentHash: string; snapshotPath: string }): FetchedFile[] | null {
  if (!v.snapshotPath || !fs.existsSync(v.snapshotPath)) return null;
  const files = readTree(v.snapshotPath);
  return hashFiles(files) === v.contentHash ? files : null;
}

function versionFiles(sys: Sys, capabilityId: string, contentHash: string): FetchedFile[] | null {
  const v = sys.db.get<{ snapshot_path: string }>('SELECT snapshot_path FROM capability_versions WHERE capability_id=? AND content_hash=?', capabilityId, contentHash);
  return v ? readVersionFiles({ contentHash, snapshotPath: v.snapshot_path }) : null;
}

function refuseDangerous(sys: Sys, capabilityId: string, contentHash: string, files: FetchedFile[] | null) {
  const cap = getCapability(sys, capabilityId);
  const stored = storedAudit(sys, contentHash);
  if (!stored && !files) throw new AcquisitionError('blocked', `Version ${contentHash.slice(0, 12)} of ${capabilityId} cannot be checked under the current audit rules; it is not brought back`);
  const critical = stored?.critical ?? (cap && files ? auditPackage({ kind: cap.record.kind, files, publisher: cap.record.publisher, settings: sys.settings() }).critical : 0);
  if (critical) throw new AcquisitionError('blocked', `Version ${contentHash.slice(0, 12)} of ${capabilityId} has ${critical} critical problem(s) under the current audit rules; it is not brought back`);
}

function versionToInstall(sys: Sys, capabilityId: string, contentHash?: string) {
  if (contentHash) assertVersionName(contentHash);
  const cap = getCapability(sys, capabilityId);
  if (!cap) throw new AcquisitionError('not-found', `No capability "${capabilityId}"`);
  if (cap.status !== 'approved') throw new AcquisitionError('not-approved', `${capabilityId} is "${cap.status}", not approved`, `review it with: synaptome inspect ${capabilityId}   then: synaptome approve ${capabilityId}`);
  const current = snapshotProvider(sys).read(capabilityId);
  if (!current) throw new AcquisitionError('failed', `No canonical snapshot for ${capabilityId}`);
  if (!contentHash || current.contentHash.startsWith(contentHash.toLowerCase())) return { cap, files: current.files, contentHash: current.contentHash, version: cap.version, downgradeFrom: null };
  const v = recordedVersion(sys, capabilityId, contentHash);
  if (!sys.db.get("SELECT 1 FROM installations WHERE capability_id=? AND content_hash=? AND verified=1 AND scope != 'external' LIMIT 1", capabilityId, v.contentHash)) {
    throw new AcquisitionError('not-approved', `Version ${v.contentHash.slice(0, 12)} of ${capabilityId} was never installed and verified, so it never passed the gate`, 'only versions that were installed before can be restored');
  }
  const files = readVersionFiles(v);
  if (!files) throw new AcquisitionError('failed', `The stored copy of version ${v.contentHash.slice(0, 12)} is missing or fails its integrity check`);
  refuseDangerous(sys, capabilityId, v.contentHash, files);
  return { cap, files, contentHash: v.contentHash, version: v.version, downgradeFrom: current.contentHash };
}

const wasEdited = (adapter: HostAdapter, target: string, inst: { treeHash: string | null; contentHash: string }) => {
  if (adapter.ops.onlyRecordLeft(target)) return false;
  if (inst.treeHash) return adapter.ops.fingerprint(target) !== inst.treeHash;
  const payload = adapter.ops.payloadHash(target);
  return payload !== null && payload !== inst.contentHash;
};

export interface InstallOptions {
  host: string;
  scope: 'sandbox' | 'real';
  confirmReal?: boolean;
  by?: string;
  contentHash?: string;
  force?: boolean;
}

function keepBudget(sys: Sys, capabilityId: string) {
  const budget = sys.settings().hosts.realInstallBudget;
  const others = sys.db.get<{ n: number }>("SELECT COUNT(DISTINCT capability_id) n FROM installations WHERE scope='real' AND status='installed' AND capability_id != ?", capabilityId)!.n;
  if (others >= budget) throw new AcquisitionError('budget', `Real-install budget reached (${others}/${budget})`, 'raise hosts.realInstallBudget deliberately with: synaptome config set hosts.realInstallBudget <n>');
}

export function mayInstall(sys: Sys, deps: Deps, capabilityId: string, opts: InstallOptions) {
  const asked = versionToInstall(sys, capabilityId, opts.contentHash);
  let adapter: ReturnType<AdapterRegistry['get']>;
  try {
    adapter = deps.adapters.get(opts.host);
  } catch (e: any) {
    throw new AcquisitionError('unsupported', e.message);
  }
  if (!adapter.supportedKinds.includes(asked.cap.kind as any)) throw new AcquisitionError('unsupported', `${adapter.title} adapter cannot install kind "${asked.cap.kind}"`);

  if (opts.scope === 'real') {
    if (!opts.confirmReal) throw new AcquisitionError('needs-confirmation', 'Installing into a real host directory needs explicit confirmation', 'repeat with --real --yes');
    if (!adapter.detect().present) throw new AcquisitionError('unsupported', `${adapter.title} was not detected on this machine`);
    const staged = sys.db.get<any>("SELECT id FROM installations WHERE capability_id=? AND host=? AND scope='sandbox' AND content_hash=? AND verified=1 LIMIT 1", capabilityId, opts.host, asked.contentHash);
    if (!staged) throw new AcquisitionError('not-staged', 'This exact version has not passed a staged (sandbox) install for this host', `run first: synaptome install ${capabilityId} --host ${opts.host}`);
    keepBudget(sys, capabilityId);
  }

  let target: string;
  try {
    target = adapter.targetFor(asked.cap as any, opts.scope, sys.paths.sandboxHosts);
  } catch (e: any) {
    throw new AcquisitionError('unsupported', e.message);
  }
  if (opts.scope === 'real' && adapter.status === 'EXPERIMENTAL') throw new AcquisitionError('unsupported', `${adapter.title} adapter is EXPERIMENTAL; real installs are disabled`);
  return { asked, adapter, target };
}

export function install(sys: Sys, deps: Deps, capabilityId: string, opts: InstallOptions): InstallationRow {
  const { asked, adapter, target } = mayInstall(sys, deps, capabilityId, opts);
  const ops = adapter.ops;
  const placed = withHostLock(sys, target, () => {
    const { cap, files, contentHash, version, downgradeFrom } = versionToInstall(sys, capabilityId, opts.contentHash);
    if (contentHash !== asked.contentHash) throw new AcquisitionError('conflict', `${capabilityId} changed while this install was waiting for ${target}; nothing was installed`, 'review the new version, then install again');
    const prev = liveAt(sys, capabilityId, opts).find((r) => comparablePath(r.target_path) === comparablePath(target));
    const existed = ops.exists(target);
    const ours = existed && ownsTarget(adapter, target, capabilityId);
    if (prev && ours) {
      const edited = wasEdited(adapter, target, mapInst(prev));
      if (edited && !opts.force) throw new AcquisitionError('modified', `${target} was changed after Synaptome installed it; nothing was replaced`, `copy your changes elsewhere, or repeat with --force: the changed files are then copied under ${path.join(sys.paths.backups, 'installs')} first`);
      if (!edited && !ops.onlyRecordLeft(target) && prev.content_hash === contentHash) return mapInst(prev);
    }

    const id = `i-${shortHash(`${capabilityId}|${opts.host}|${opts.scope}|${contentHash}|${Date.now()}|${process.pid}|${Math.random()}`, 10)}`;
    const why = adapter.preflight?.(cap.record, files, target);
    if (why) throw new AcquisitionError('conflict', `Cannot install ${capabilityId} at ${target}: ${why}`);
    if (existed && !ours) throw new AcquisitionError('conflict', `${target} already exists and was not installed by Synaptome for this capability`, 'Synaptome never overwrites existing host content');
    let backupPath: string | null = null;
    if (existed) {
      backupPath = path.join(sys.paths.backups, 'installs', `${id}-replaced`);
      fs.mkdirSync(path.dirname(backupPath), { recursive: true });
      takeBackup(adapter, target, backupPath);
    }
    const now = nowIso();
    let removed = false;
    try {
      if (existed) {
        try {
          adapter.remove(target);
        } finally {
          removed = !ops.exists(target);
        }
      }
      adapter.materialize(cap.record, files, target);
      const v = adapter.verify(cap.record, target);
      if (!v.ok) throw new Error(`verification failed: ${v.detail}`);
      const treeHash = ops.fingerprint(target);
      sys.db.tx(() => {
        if (opts.scope === 'real') keepBudget(sys, capabilityId);
        if (prev) sys.db.run("UPDATE installations SET status='superseded', updated_at=? WHERE id=?", now, prev.id);
        sys.db.run('INSERT INTO installations (id, capability_id, host, scope, target_path, version, content_hash, status, previous_id, backup_path, verified, verify_detail, tree_hash, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, capabilityId, opts.host, opts.scope, target, version, contentHash, 'installed', prev?.id ?? null, backupPath, 1, v.detail, treeHash, now, now);
        emit(sys.db, 'install.completed', capabilityId, { installationId: id, host: opts.host, scope: opts.scope, target, by: opts.by ?? 'user', upgradeFrom: prev?.id ?? null, downgradeFrom, replaced: backupPath });
      });
    } catch (e: any) {
      const taken = e instanceof TargetTaken;
      let restoreProblem = '';
      try {
        if (!taken && ops.exists(target) && (removed || !existed)) ops.discard(target);
        if (backupPath && removed) {
          if (taken) restoreProblem = `; the previous files were not put back because ${target} now holds something else, they are kept at ${backupPath}`;
          else ops.restore(backupPath, target);
        }
      } catch (re: any) {
        restoreProblem = `; restoring the previous files failed (${re.message}), they are kept at ${backupPath}`;
      }
      sys.db.tx(() => {
        sys.db.run('INSERT INTO installations (id, capability_id, host, scope, target_path, version, content_hash, status, previous_id, backup_path, verified, verify_detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, capabilityId, opts.host, opts.scope, target, version, contentHash, 'failed', prev?.id ?? null, backupPath, 0, `${e.message}${restoreProblem}`, now, now);
        emit(sys.db, 'install.failed', capabilityId, { installationId: id, host: opts.host, scope: opts.scope, error: e.message, restoreProblem: restoreProblem || null });
      });
      throw new AcquisitionError('failed', `Install failed and was reverted: ${e.message}${restoreProblem}`);
    }
    return getInstallation(sys, id)!;
  });
  removeFormerNames(sys, deps, placed);
  return placed;
}

const liveAt = (sys: Sys, capabilityId: string, at: { host: string; scope: string }) =>
  sys.db.all<any>("SELECT * FROM installations WHERE capability_id=? AND host=? AND scope=? AND status='installed' ORDER BY created_at DESC", capabilityId, at.host, at.scope);

function removeFormerNames(sys: Sys, deps: Deps, placed: InstallationRow) {
  const folder = comparablePath(path.dirname(placed.targetPath));
  for (const old of liveAt(sys, placed.capabilityId, placed)) {
    if (old.id === placed.id || comparablePath(path.dirname(old.target_path)) !== folder) continue;
    try {
      removeInstall(sys, deps, old.id, 'uninstalled');
    } catch (e: any) {
      notify(sys, { level: 'warning', kind: 'policy', subject: placed.capabilityId, title: `${placed.capabilityId} is installed under two names`, body: `It has a new name and is now at ${placed.targetPath}. The copy under the old name was left alone: ${e.message}`, dedupeKey: `former-name:${old.id}` });
    }
  }
}

export const downgrade = (sys: Sys, deps: Deps, capabilityId: string, opts: InstallOptions & { contentHash: string }) => {
  if (!opts.contentHash) throw new AcquisitionError('invalid', 'Name the version to return to by its content hash', `list versions with: synaptome inspect ${capabilityId}`);
  return install(sys, deps, capabilityId, opts);
};

export interface RemovalResult extends InstallationRow {
  restored: string | null;
  restoredFrom: 'backup' | 'snapshot' | null;
  preserved: string | null;
  leftBehind: string[];
}

function removeInstall(sys: Sys, deps: Deps, installationId: string, mode: 'rolled_back' | 'uninstalled', opts: { force?: boolean } = {}): RemovalResult {
  const first = getInstallation(sys, installationId);
  if (!first) throw new AcquisitionError('not-found', `No installation "${installationId}"`, 'list ids with: synaptome installs');
  if (first.scope === 'external') throw new AcquisitionError('invalid', 'This entry was already on the host before Synaptome; Synaptome does not remove content it did not install');
  const adapter = deps.adapters.get(first.host);
  return withHostLock(sys, first.targetPath, () => {
    const inst = getInstallation(sys, installationId)!;
    if (inst.status !== 'installed') throw new AcquisitionError('invalid', `Installation ${installationId} is "${inst.status}", not installed`);
    const target = inst.targetPath;
    const verb = mode === 'rolled_back' ? 'rolling back' : 'uninstalling';

    const ops = adapter.ops;
    const actual = ops.fingerprint(target);
    if (actual && !ownsTarget(adapter, target, inst.capabilityId)) throw new AcquisitionError('conflict', `${target} no longer carries Synaptome's record for ${inst.capabilityId}`, 'Synaptome does not remove content it cannot prove it installed');
    let preserved: string | null = null;
    if (actual && wasEdited(adapter, target, inst)) {
      if (!opts.force) {
        throw new AcquisitionError('modified', `${target} was changed after Synaptome installed it; nothing was removed`, `copy your changes elsewhere, or repeat with --force: the changed files are then copied under ${path.join(sys.paths.backups, 'installs')} before ${verb}`);
      }
      preserved = path.join(sys.paths.backups, 'installs', `${inst.id}-edited-${Date.now()}`);
      fs.mkdirSync(path.dirname(preserved), { recursive: true });
      ops.backup(target, preserved);
    }

    const prev = inst.previousId ? sys.db.get<any>('SELECT * FROM installations WHERE id=?', inst.previousId) : null;
    let source: { kind: 'backup'; dir: string } | { kind: 'snapshot'; files: FetchedFile[] } | null = null;
    if (mode === 'rolled_back' && inst.backupPath) {
      if (backupIntact(inst.backupPath, prev?.tree_hash ?? null)) source = { kind: 'backup', dir: inst.backupPath };
      else if (prev) {
        const files = versionFiles(sys, inst.capabilityId, prev.content_hash);
        if (files) source = { kind: 'snapshot', files };
      }
      if (!source) throw new AcquisitionError('failed', `Cannot roll back ${inst.id}: the copy of what it replaced is missing or damaged; nothing was changed`, `remove it instead with: synaptome uninstall ${inst.id}`);
      if (prev) refuseDangerous(sys, inst.capabilityId, prev.content_hash, source.kind === 'snapshot' ? source.files : (versionFiles(sys, inst.capabilityId, prev.content_hash) ?? readTree(source.dir)));
    }

    if (actual) adapter.remove(target);
    const now = nowIso();
    let restored: string | null = null;
    if (source) {
      try {
        if (source.kind === 'backup') ops.restore(source.dir, target);
        else adapter.materialize(getCapability(sys, inst.capabilityId)!.record, source.files, target);
      } catch (e: any) {
        if (!(e instanceof TargetTaken) && ops.exists(target)) ops.discard(target);
        throw new AcquisitionError('failed', `The earlier files were not put back at ${target}: ${e.message}. ${source.kind === 'backup' ? `They are kept at ${source.dir}` : 'Their stored version is unchanged'}, and the version that was there is removed`, 'to put the removed version back: synaptome repair --fix');
      }
      if (prev) restored = prev.id;
    }
    const restoredTree = source?.kind === 'backup' ? (prev?.tree_hash ?? null) : ops.fingerprint(target);
    sys.db.tx(() => {
      sys.db.run('UPDATE installations SET status=?, updated_at=? WHERE id=?', mode, now, installationId);
      if (restored) sys.db.run("UPDATE installations SET status='installed', tree_hash=?, updated_at=? WHERE id=?", restoredTree, now, restored);
      emit(sys.db, mode === 'rolled_back' ? 'install.rolled-back' : 'install.uninstalled', inst.capabilityId, { installationId, host: inst.host, scope: inst.scope, target, restored, restoredFrom: source?.kind ?? null, preserved });
    });
    const left = leftBehind(target);
    if (left.length) notify(sys, { level: 'warning', kind: 'policy', subject: inst.capabilityId, title: `Files of ${inst.capabilityId} could not be deleted`, body: `It is no longer installed, but the host may still find its files in ${left.join(', ')}. Close the program that holds them and delete that folder` });
    return { ...getInstallation(sys, installationId)!, restored, restoredFrom: source?.kind ?? null, preserved, leftBehind: left };
  });
}

export interface InstallCheck {
  id: string;
  capabilityId: string;
  host: string;
  scope: string;
  target: string;
  state: 'ok' | 'missing' | 'modified' | 'not-ours' | 'unreadable';
  detail: string;
}

export function checkInstallations(sys: Sys, deps: Deps): InstallCheck[] {
  return listInstallations(sys, { managedOnly: true, status: 'installed', limit: 10_000 }).map((i) => {
    const base = { id: i.id, capabilityId: i.capabilityId, host: i.host, scope: i.scope, target: i.targetPath };
    let adapter;
    try {
      adapter = deps.adapters.get(i.host);
    } catch {
      return { ...base, state: 'not-ours' as const, detail: `no adapter for host "${i.host}"` };
    }
    try {
      const actual = adapter.ops.fingerprint(i.targetPath);
      if (!actual) return { ...base, state: 'missing' as const, detail: 'the installed files are gone from the host' };
      if (!ownsTarget(adapter, i.targetPath, i.capabilityId)) return { ...base, state: 'not-ours' as const, detail: 'the target no longer carries Synaptome\'s record; left alone' };
      if (adapter.ops.onlyRecordLeft(i.targetPath)) return { ...base, state: 'missing' as const, detail: 'the installed files are gone from the host' };
      if (wasEdited(adapter, i.targetPath, i)) return { ...base, state: 'modified' as const, detail: 'changed after install; left alone (your edits are never overwritten)' };
      return { ...base, state: 'ok' as const, detail: 'matches the installed fingerprint' };
    } catch (e: any) {
      return { ...base, state: 'unreadable' as const, detail: `cannot be checked: ${e.message}` };
    }
  });
}

export function restoreMissingInstall(sys: Sys, deps: Deps, installationId: string): InstallCheck {
  const isLive = (i: InstallationRow | null) => i?.status === 'installed' && i.scope !== 'external';
  const inst = getInstallation(sys, installationId);
  if (!inst || !isLive(inst)) throw new AcquisitionError('invalid', `${installationId} is not a live managed installation`);
  const status = getCapability(sys, inst.capabilityId)?.status;
  if (inst.scope === 'real' && status !== 'approved') throw new AcquisitionError('not-approved', `${inst.capabilityId} is not approved any more (${status ?? 'unknown'}): it is not put back into a real host`, `to forget this installation: synaptome uninstall ${installationId}`);
  const adapter = deps.adapters.get(inst.host);
  return withHostLock(sys, inst.targetPath, () => {
    if (!isLive(getInstallation(sys, installationId))) throw new AcquisitionError('invalid', `${installationId} is not a live managed installation any more`);
    const recordOnly = ownsTarget(adapter, inst.targetPath, inst.capabilityId) && adapter.ops.onlyRecordLeft(inst.targetPath);
    if (!recordOnly && adapter.ops.fingerprint(inst.targetPath)) throw new AcquisitionError('conflict', `${inst.targetPath} exists; only missing installations are restored`);
    let current: { files: FetchedFile[]; contentHash: string } | null = null;
    try {
      current = snapshotProvider(sys).read(inst.capabilityId);
    } catch {
    }
    const files = versionFiles(sys, inst.capabilityId, inst.contentHash) ?? (current?.contentHash === inst.contentHash ? current.files : null);
    if (!files) throw new AcquisitionError('failed', `The stored copy of ${inst.capabilityId} version ${inst.contentHash.slice(0, 12)} is missing or damaged; nothing was written`);
    refuseDangerous(sys, inst.capabilityId, inst.contentHash, files);
    const cap = getCapability(sys, inst.capabilityId);
    if (!cap) throw new AcquisitionError('not-found', `No capability "${inst.capabilityId}"`);
    let ver: { ok: boolean; detail: string };
    try {
      if (recordOnly) adapter.remove(inst.targetPath);
      adapter.materialize(cap.record, files, inst.targetPath);
      ver = adapter.verify(cap.record, inst.targetPath);
      if (!ver.ok) throw new Error(`verification failed: ${ver.detail}`);
    } catch (e: any) {
      if (!(e instanceof TargetTaken) && adapter.ops.exists(inst.targetPath)) adapter.ops.discard(inst.targetPath);
      throw new AcquisitionError('failed', `The files were not put back: ${e.message}`);
    }
    const tree = adapter.ops.fingerprint(inst.targetPath);
    sys.db.run('UPDATE installations SET tree_hash=?, verify_detail=?, updated_at=? WHERE id=?', tree, `restored by repair: ${ver.detail}`, nowIso(), inst.id);
    emit(sys.db, 'install.repaired', inst.capabilityId, { installationId: inst.id, host: inst.host, scope: inst.scope, target: inst.targetPath });
    return { id: inst.id, capabilityId: inst.capabilityId, host: inst.host, scope: inst.scope, target: inst.targetPath, state: 'ok', detail: 'restored from the stored version' };
  });
}

export function assertMayRollBack(sys: Sys, installationId: string, origin: string) {
  const i = getInstallation(sys, installationId);
  if (i?.scope === 'real' && (i.previousId || i.backupPath)) assertOwner(origin, 'Bringing an earlier version back into a real host');
}

export const rollback = (sys: Sys, deps: Deps, installationId: string, opts: { force?: boolean } = {}) => removeInstall(sys, deps, installationId, 'rolled_back', opts);
export const uninstall = (sys: Sys, deps: Deps, installationId: string, opts: { force?: boolean } = {}) => removeInstall(sys, deps, installationId, 'uninstalled', opts);

export interface UpdateInspection {
  candidateId: string;
  capabilityId: string | null;
  fromRef: string | null;
  toRef: string | null;
  files: { added: string[]; removed: string[]; changed: string[] };
  permissionsAdded: string[];
  newExecutables: string[];
  dependenciesChanged: string[];
  tier: { from: string; to: string };
  licence: { from: string; to: string };
  critical: number;
  verdict: 'eligible-for-re-evaluation' | 'requires-approval' | 'reject';
  reasons: string[];
}

function changedDependencies(sys: Sys, capabilityId: string | null, files: FetchedFile[], frontmatter: Record<string, any>): string[] {
  const known = new Set((capabilityId ? listDependencies(sys, capabilityId) : []).map((d) => `${d.kind}\0${d.name}\0${d.spec ?? ''}`));
  return extractDependencies(files, frontmatter).filter((d) => !known.has(`${d.kind}\0${d.name}\0${d.spec ?? ''}`)).map((d) => `${d.name}${d.spec ? ` ${d.spec}` : ''}`);
}

export async function inspectUpdate(sys: Sys, deps: Deps, candidateId: string): Promise<UpdateInspection> {
  const cand = getCandidate(sys, candidateId);
  if (!cand) throw new AcquisitionError('not-found', `No candidate "${candidateId}"`);
  const toRef = (cand.signals.upstreamRef as string) || null;
  if (!cand.updateAvailable || !toRef) throw new AcquisitionError('invalid', `No upstream update recorded for ${candidateId}`, 'run: synaptome update check');
  const pkg = await connectorOf(deps, cand).fetchPackage({ externalId: cand.externalId, repo: cand.repo, ref: toRef, path: cand.path, raw: cand.raw });
  if (!pkg.files.length) throw new AcquisitionError('failed', `Source returned no readable files for ${cand.name}`);
  const unstorable = storageProblem(pkg.files.map((f) => f.path));
  if (unstorable) throw new AcquisitionError('blocked', `Update refused: ${unstorable}`);
  const stage = path.join(sys.paths.quarantine, cand.id, `update-${hashFiles(pkg.files).slice(0, 16)}`);
  if (!fs.existsSync(stage)) writeTree(stage, pkg.files);
  const settings = sys.settings();
  const audit = auditPackage({ kind: cand.kind as any, files: pkg.files, skipped: pkg.skipped, declaredLicence: statedLicence(sys, cand, pkg), publisher: cand.publisher, codeHolder: codeHolder(cand), statedRepo: listingRepo(cand), provenanceVerified: pkg.provenance.verified, settings });
  storeAudit(sys, 'update', cand.id, hashFiles(pkg.files), audit);
  const old = new Map(cand.files.map((f) => [f.path, f.sha256]));
  const neu = new Map(pkg.files.map((f) => [f.path, sha256(f.content)]));
  const stored = cand.capabilityId && cand.contentHash ? versionFiles(sys, cand.capabilityId, cand.contentHash) : null;
  const before = stored && auditPackage({ kind: cand.kind as any, files: stored, declaredLicence: statedLicence(sys, cand, pkg), publisher: cand.publisher, settings });
  const recorded = sys.db.get<{ license: string }>('SELECT license FROM audits WHERE subject_id=? AND content_hash=? ORDER BY id DESC LIMIT 1', cand.id, cand.contentHash);
  const prevPerms = before ? truePerms(before.permissions) : [];
  const prevLic = pj<any>(recorded?.license, {}).spdx ?? before?.licence.spdx ?? '';
  const res: UpdateInspection = {
    candidateId, capabilityId: cand.capabilityId, fromRef: cand.ref, toRef,
    files: { added: [...neu.keys()].filter((p) => !old.has(p)), removed: [...old.keys()].filter((p) => !neu.has(p)), changed: [...neu.keys()].filter((p) => old.has(p) && old.get(p) !== neu.get(p)) },
    permissionsAdded: truePerms(audit.permissions).filter((p) => !prevPerms.includes(p)),
    newExecutables: audit.executables.filter((e) => !before?.executables.includes(e)),
    dependenciesChanged: changedDependencies(sys, cand.capabilityId, pkg.files, audit.frontmatter),
    tier: { from: before?.tier ?? '?', to: audit.tier },
    licence: { from: prevLic, to: audit.licence.spdx },
    critical: audit.critical,
    verdict: 'eligible-for-re-evaluation',
    reasons: [],
  };
  if (audit.critical) (res.verdict = 'reject'), res.reasons.push(`${audit.critical} critical finding(s) in the new version`);
  if (!before) res.reasons.push('the version in use is not stored, so the two cannot be compared');
  if (res.permissionsAdded.length) res.reasons.push(`permission expansion: ${res.permissionsAdded.join(', ')}`);
  if (res.newExecutables.length) res.reasons.push(`new executable file(s): ${res.newExecutables.join(', ')}`);
  if (res.dependenciesChanged.length) res.reasons.push(`new or changed dependencies: ${res.dependenciesChanged.join(', ')}`);
  if (before && res.tier.to > res.tier.from) res.reasons.push(`risk tier ${res.tier.from} -> ${res.tier.to}`);
  if (res.licence.from !== res.licence.to) res.reasons.push(`licence changed: ${res.licence.from || 'unknown'} -> ${res.licence.to || 'unknown'}`);
  const moved = cand.signals.publisherChange as { from: { publisher?: string; repo?: string }; to: { publisher?: string; repo?: string }; acknowledgedAt?: string } | undefined;
  if (moved && !moved.acknowledgedAt) res.reasons.push(`publisher changed: ${moved.from.repo ?? moved.from.publisher} -> ${moved.to.repo ?? moved.to.publisher}`);
  if (res.verdict !== 'reject' && res.reasons.length) res.verdict = 'requires-approval';
  emit(sys.db, 'update.inspected', cand.id, { verdict: res.verdict, reasons: res.reasons, toRef });
  if (res.verdict === 'reject' || res.licence.from !== res.licence.to || res.permissionsAdded.length || res.newExecutables.length) {
    notify(sys, {
      level: res.verdict === 'reject' ? 'warning' : 'action',
      kind: 'capability.update-risk',
      subject: cand.capabilityId ?? cand.id,
      title: `${res.verdict === 'reject' ? 'Update rejected' : 'Update needs review'}: ${cand.name}`,
      body: res.reasons.join('; '),
      dedupeKey: `update-risk:${cand.id}:${toRef}`,
    });
  }
  return res;
}

export async function applyUpdate(sys: Sys, deps: Deps, candidateId: string): Promise<EvaluationReport> {
  const insp = await inspectUpdate(sys, deps, candidateId);
  if (insp.verdict === 'reject') throw new AcquisitionError('blocked', `Update rejected: ${insp.reasons.join('; ')}`);
  return evaluateCandidate(sys, deps, candidateId, { ref: insp.toRef ?? undefined });
}

export async function ingestInventory(sys: Sys, deps: Deps, opts: { limit?: number } = {}) {
  syncSources(sys, deps.connectors);
  const connector = deps.connectors.get('local-claude');
  const roots = connector.roots?.() ?? [];
  const report = await scan(sys, connector, { mode: 'broad', limit: 5000, origin: 'cli' });
  const settings = sys.settings();
  const rows = sys.db.all<any>("SELECT id FROM candidates WHERE source_id='local-claude' ORDER BY name LIMIT ?", opts.limit ?? 5000);
  const listed = report.status === 'completed' ? new Set(sys.db.all<{ id: string }>('SELECT id FROM candidates WHERE last_scan_id=?', report.scanId).map((r) => r.id)) : null;
  const out = {
    scanned: report.found, indexed: 0, unchanged: 0, gone: 0, failed: 0, tiers: { A: 0, B: 0, C: 0 } as Record<string, number>,
    flagged: [] as { id: string; name: string; reasons: string[] }[], failures: [] as { id: string; name: string; reason: string }[],
  };
  const present = rows.filter(({ id }) => {
    const cand = getCandidate(sys, id)!;
    const left = !!listed && !listed.has(id) && roots.includes(String(cand.signals.root));
    if (fs.existsSync(cand.externalId) && !left) return true;
    out.gone += markGone(sys, cand) ? 1 : 0;
    return false;
  });
  for (const { id } of present) {
    const cand = getCandidate(sys, id)!;
    try {
      const known = cand.capabilityId ? getCapability(sys, cand.capabilityId) : null;
      const returned = cand.state === 'gone';
      const same = !returned && !!known && (activeAdoption(known) ? verifyHostApproval(sys, known.id).ok : known.version === currentVersion(cand) && known.contentHash === hashFiles(readHostPackage(cand.externalId).files));
      if (same) {
        if (!listDependencies(sys, known.id).length) {
          const { files } = readHostPackage(cand.externalId);
          storeDependencies(sys, known.id, files, parseFrontmatter(files.find((f) => f.path === known.record.entryFile)?.content ?? '').data);
        }
        out.unchanged++;
        out.tiers[known.tier]++;
        continue;
      }
      const pkg = await connector.fetchPackage({ externalId: cand.externalId });
      const audit = auditPackage({ kind: 'skill', files: pkg.files, skipped: pkg.skipped, publisher: cand.publisher, provenanceVerified: false, settings });
      const contentHash = hashFiles(pkg.files);
      storeAudit(sys, 'inventory', cand.id, contentHash, audit);
      const score = scorePackage({ kind: 'skill', files: pkg.files, audit, provenanceVerified: false, pushedAt: null, hostCompatible: true, settings });
      const origin = String(cand.signals.origin ?? 'personal');
      const fmName = typeof audit.frontmatter.name === 'string' && audit.frontmatter.name ? audit.frontmatter.name : cand.name;
      const capId = cand.capabilityId && !sharedWith(sys, cand) ? cand.capabilityId : uniqueId(sys, `${origin.startsWith('plugin:') ? slug(origin.slice(7).split('@')[0]) : 'local'}.${slug(fmName)}`, cand.id);
      const rec = buildRecord(sys, capId, cand, pkg.files, pkg, audit, score, deps);
      rec.installLocations = [cand.externalId];
      const prior = getCapability(sys, capId);
      const replaced = prior?.candidateId && prior.candidateId !== cand.id ? getCandidate(sys, prior.candidateId) : null;
      if ((prior?.record as any)?.adoption) (rec as any).adoption = (prior!.record as any).adoption;
      (rec as any).licenceAccepted = keptAcceptance(prior, contentHash, audit, pkg.files);
      const readers = String(cand.signals.hosts || 'claude-code').split(',');
      rec.platforms = readers;
      const entry = pkg.files.find((f) => f.path === audit.entryFile);
      const retired = prior?.status === 'deprecated' && ((!returned && replaced?.state !== 'gone') || retiredByPerson(sys, prior.id));
      const status = prior?.status === 'rejected' || retired ? undefined : audit.tier === 'C' ? 'blocked' : 'registered';
      if (status === 'blocked' && prior?.status === 'deprecated') transitionCapability(sys, capId, 'registered', { reason: 'its folder is on the host again', by: 'registry' });
      upsertCapability(sys, rec, { status, origin: 'host-inventory', candidateId: cand.id, contentHash, version: currentVersion(cand), body: entry?.content ?? '', reason: returned || replaced ? 're-indexed: it is on the host again' : prior ? 're-indexed: the host copy changed' : undefined });
      storeDependencies(sys, capId, pkg.files, audit.frontmatter);
      storeScore(sys, capId, score);
      sys.db.run("UPDATE candidates SET state='registered', capability_id=?, content_hash=?, files=?, upstream_version=?, update_available=0 WHERE id=?", capId, contentHash, j(pkg.files.map((f) => ({ path: f.path, size: f.size, sha256: sha256(f.content) }))), currentVersion(cand), cand.id);
      const instId = `x-${shortHash(cand.externalId, 10)}`;
      sys.db.run("INSERT INTO installations (id, capability_id, host, scope, target_path, version, content_hash, status, verified, verify_detail, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version, content_hash=excluded.content_hash, status=excluded.status, updated_at=excluded.updated_at", instId, capId, readers[0], 'external', cand.externalId, currentVersion(cand), contentHash, 'installed', 0, `pre-existing (${origin}); not managed by Synaptome`, nowIso(), nowIso());
      out.indexed++;
      out.tiers[audit.tier]++;
      if (audit.tier === 'C') out.flagged.push({ id: capId, name: fmName, reasons: audit.findings.filter((f) => f.severity === 'critical').map((f) => `${f.message} (${f.file}:${f.line})`).slice(0, 3) });
    } catch (e: any) {
      out.failed++;
      out.failures.push({ id: cand.id, name: cand.name, reason: e.message });
    }
  }
  emit(sys.db, 'inventory.indexed', 'local-claude', { indexed: out.indexed, unchanged: out.unchanged, flagged: out.flagged.length, gone: out.gone, failed: out.failures.slice(0, 20) });
  return out;
}

const sharedWith = (sys: Sys, cand: CandidateRow) =>
  !!sys.db.get("SELECT 1 FROM candidates WHERE capability_id=? AND id<>? AND source_id='local-claude' AND state<>'gone'", cand.capabilityId, cand.id);

function markGone(sys: Sys, cand: CandidateRow): boolean {
  if (cand.state === 'gone') return false;
  sys.db.tx(() => {
    const cap = cand.capabilityId && !sharedWith(sys, cand) ? getCapability(sys, cand.capabilityId) : null;
    if (cap && activeAdoption(cap)) verifyHostApproval(sys, cap.id);
    const status = cap ? getCapability(sys, cap.id)!.status : null;
    if (cap && status !== 'deprecated' && status !== 'rejected') {
      if (status === 'blocked') transitionCapability(sys, cap.id, 'registered', { reason: `its folder is gone (${cand.externalId})`, by: 'registry' });
      transitionCapability(sys, cap.id, 'deprecated', { reason: `its folder is gone (${cand.externalId})`, by: 'registry' });
    }
    sys.db.run("UPDATE installations SET status='uninstalled', updated_at=? WHERE id=?", nowIso(), `x-${shortHash(cand.externalId, 10)}`);
    sys.db.run("UPDATE candidates SET state='gone' WHERE id=?", cand.id);
  });
  return true;
}
const currentVersion = (cand: CandidateRow) => String((cand.signals as any)?.upstreamVersionSeen || cand.upstreamVersion || '');
function uniqueId(sys: Sys, base: string, candidateId: string) {
  const hit = getCapability(sys, base);
  const free = hit?.origin === 'host-inventory' && hit.candidateId && getCandidate(sys, hit.candidateId)?.state === 'gone';
  return hit && hit.candidateId !== candidateId && !free ? `${base}-${shortHash(candidateId, 4)}` : base;
}

export function readCapabilityEntry(sys: Sys, capabilityId: string): { path: string; content: string; files: string[]; contents: FetchedFile[]; base: string } | null {
  const cap = getCapability(sys, capabilityId);
  if (!cap) return null;
  const entryName = cap.record.entryFile || 'SKILL.md';
  if (cap.origin === 'host-inventory' && cap.status === 'approved' && !activeAdoption(cap)) return null;
  if (cap.snapshotPath && !(cap.origin === 'host-inventory' && !activeAdoption(cap))) {
    const pkg = snapshotProvider(sys).read(capabilityId);
    const e = pkg?.files.find((f) => f.path === entryName);
    return e && pkg ? { path: e.path, content: e.content, files: pkg.files.map((f) => f.path), contents: pkg.files, base: cap.snapshotPath } : null;
  }
  const dir = cap.record.installLocations[0];
  if (!dir || !fs.existsSync(path.join(dir, entryName))) return null;
  const read = readHostPackage(dir).files;
  if (cap.contentHash && hashFiles(read) !== cap.contentHash) return null;
  const entry = read.find((f) => f.path === entryName);
  if (!entry) return null;
  const files: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 4 || files.length > 200) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
      else files.push(path.relative(dir, path.join(d, e.name)).replace(/\\/g, '/'));
    }
  };
  walk(dir, 0);
  return { path: entryName, content: entry.content, files, contents: [], base: dir };
}

export function capabilityDossier(sys: Sys, capabilityId: string) {
  const cap = getCapability(sys, capabilityId);
  if (!cap) return null;
  const audit = latestAudit(sys, cap);
  const score = sys.db.get<any>('SELECT * FROM scores WHERE subject_id=? ORDER BY id DESC LIMIT 1', cap.id);
  return {
    capability: cap,
    audit: audit ? { id: audit.id, tier: audit.tier, trust: audit.trust, summary: audit.summary, licence: audit.license, permissions: audit.permissions, findings: audit.findings, at: audit.created_at } : null,
    score: score ? { total: score.total, dimensions: pj(score.dimensions, {}), unknowns: pj(score.unknowns, []), at: score.created_at } : null,
    gate: latestGate(sys, cap.id),
    dependencies: listDependencies(sys, cap.id),
    installations: sys.db.all<any>('SELECT * FROM installations WHERE capability_id=? ORDER BY created_at DESC', cap.id).map(mapInst),
    versions: sys.db.all<any>('SELECT content_hash, version, ref, created_at FROM capability_versions WHERE capability_id=? ORDER BY created_at DESC', cap.id),
    evals: sys.db.all<any>('SELECT id, suite, runner, status, summary, created_at FROM eval_runs WHERE subject_id=? ORDER BY id DESC LIMIT 10', cap.id).map((e) => ({ ...e, summary: pj(e.summary, {}) })),
    relations: sys.db.all<any>('SELECT src, rel, dst, weight, evidence FROM relations WHERE src=? OR dst=?', cap.id, cap.id),
    history: capabilityHistory(sys, cap.id),
  };
}
