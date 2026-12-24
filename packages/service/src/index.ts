import { spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  AcquisitionError, type Deps, applyUpdate, approve, capabilityDossier, evaluateCandidate, evaluateQueue, ingestInventory, inspectUpdate, install, latestGate, listInstallations,
  readCapabilityEntry, reject, rollback, uninstall, PolicyError, listGrants, listLedger, revokeGrant, undoDecision,
  adoptHostCapability, reviewHostCapability, revokeHostApproval, verifyHostApprovals,
  POLICY_ACTOR, assertMayRollBack, autonomyOverview, changeSetting, emergencyStop, logAutonomy, listAutonomyLog, resumeAutonomy, runAutonomy, setAutonomyProfile, verifyAutonomyLog } from '@synaptome/acquisition';
import { AuthorityError, assertOwner, defaultClaudeRoot, isOwnerChannel, findProgram, launchCommand } from '@synaptome/core';
import { buildAdapterRegistry, unsupportedHosts } from '@synaptome/adapters';
import { HostError } from '@synaptome/hosts';
import { OwnershipError } from '@synaptome/ownership';
import { checkHost, connectHost, disconnectHost, listHostConnections, listHosts, planHost } from './hosts';
import { buildConnectorRegistry } from '@synaptome/connectors';
import { inspectHost } from '@synaptome/host-doctor';
import { ENCODER, encoderFolder, packFolder } from '@synaptome/language';
import { type ModelProvider, PRODUCT, DATABASE_VERSION, type RouteDecision, type Sys, collectHostEvents, env, envPath, getHostSession, listHostSessions, eventsSince, listNotifications, markNotificationsRead, facets, getCandidate, getSettings, listCandidates, listCapabilities, overview, pj, recentEvents, settingProblems, watchEvents, withOrigin } from '@synaptome/core';
import { type ScanReport, checkAllSources, checkUpdates, closeInterruptedScans, loosensBudget, sourceBudget, withRequests, evaluationQueue, listSources, scan, scanHistory, setSourceBudget, setSourceEnabled, sourceChecks, sourceGate, sourceSyncState, syncSources, watchStatus } from '@synaptome/discovery';
import { evalSetSummary, listEvalCases, listEvals } from '@synaptome/evaluation';
import { ForgeError, forgeAuthor, forgeCheck, forgeDecide, forgeNew, getForge, listForge } from '@synaptome/forge';
import { SPECIALISTS, agentRunner, trace } from '@synaptome/agents';
import { buildProviders, checkProvider, chooseProvider, providerStatus } from '@synaptome/providers';
import { type CallSource, INTERRUPTED, WorkflowError, approveStep, cancelRun, defaultRunners, findWorkflow, getRun, listRuns, runHistory, runWorkflow, startRun, loadWorkflows } from '@synaptome/workflow';
import { ActivationError, autonomyForTask, explain, getDecision, listActivations, listDecisions, listGaps, meaningsKept, routeTask } from '@synaptome/router';

import { registeredTasks, schedulePlan } from './operations';
export * from './operations';

export interface Diagnostic {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

export function appContainerCopies(home: string, o: { probe?: string; platform?: string; localAppData?: string; appData?: string } = {}) {
  const out: { redirected: boolean; copies: { package: string; path: string }[] } = { redirected: false, copies: [] };
  if ((o.platform ?? process.platform) !== 'win32') return out;
  const local = o.localAppData ?? process.env.LOCALAPPDATA;
  const roaming = o.appData ?? process.env.APPDATA;
  if (!local) return out;
  const abs = path.resolve(home);
  const under = (root: string | undefined) => {
    if (!root) return null;
    const rel = path.relative(path.resolve(root), abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null;
  };
  const relLocal = under(local);
  const relRoaming = under(roaming);
  if (relLocal == null && relRoaming == null) return out;
  if (relLocal?.split(path.sep)[0].toLowerCase() === 'packages') return out;
  let pkgs: string[] = [];
  try {
    pkgs = fs.readdirSync(path.join(local, 'Packages'));
  } catch {
    return out;
  }
  for (const pkg of pkgs) {
    const p = relLocal != null ? path.join(local, 'Packages', pkg, 'LocalCache', 'Local', relLocal) : path.join(local, 'Packages', pkg, 'LocalCache', 'Roaming', relRoaming!);
    if (!fs.existsSync(p)) continue;
    out.copies.push({ package: pkg.replace(/_[a-z0-9]{13}$/, ''), path: p });
    if (o.probe && fs.existsSync(path.join(p, o.probe))) out.redirected = true;
  }
  return out;
}

const GH_LIMIT_MS = 8000;
export function runDiagnostics(sys: Sys, opts: { full?: boolean } = {}): Diagnostic[] {
  const full = opts.full !== false;
  const d: Diagnostic[] = [];
  const major = Number(process.versions.node.split('.')[0]);
  d.push({ id: 'node', label: 'Node.js runtime', status: major >= 24 ? 'ok' : 'fail', detail: `v${process.versions.node} (requires >= 24)` });
  try {
    sys.db.get("SELECT 1 FROM capabilities_fts WHERE capabilities_fts MATCH 'x' LIMIT 1");
    d.push({ id: 'sqlite-fts5', label: 'SQLite full-text search', status: 'ok', detail: `sqlite ${sys.db.get<{ v: string }>('SELECT sqlite_version() v')!.v}, FTS5 available` });
  } catch (e: any) {
    d.push({ id: 'sqlite-fts5', label: 'SQLite full-text search', status: 'fail', detail: e.message });
  }
  const cur = sys.db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0;
  const want = DATABASE_VERSION;
  d.push({ id: 'schema', label: 'Database schema', status: cur === want ? 'ok' : 'fail', detail: `version ${cur} of ${want} at ${sys.paths.db}` });
  try {
    const probe = path.join(sys.home, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'x');
    const virt = appContainerCopies(sys.home, { probe: path.basename(probe) });
    fs.rmSync(probe);
    d.push({ id: 'home', label: 'Home directory writable', status: 'ok', detail: sys.home });
    if (virt.copies.length)
      d.push({
        id: 'home-virtualized', label: 'Home seen the same everywhere', status: 'warn',
        detail: `${virt.redirected ? 'this program runs inside the app package' : 'the app package'} ${virt.copies.map((c) => c.package).join(', ')} keeps its own copy of this home (${virt.copies.map((c) => c.path).join(', ')}): programs it starts (Claude Code in that app, its hooks and MCP servers) see a different database than a normal terminal. Use a home outside AppData for both, e.g. --home "%USERPROFILE%\\.synaptome", and connect projects with that home`,
      });
  } catch (e: any) {
    d.push({ id: 'home', label: 'Home directory writable', status: 'fail', detail: e.message });
  }
  if (full) {
    const integ = sys.db.get<{ integrity_check: string }>('PRAGMA integrity_check');
    d.push({ id: 'db-integrity', label: 'Database integrity', status: integ?.integrity_check === 'ok' ? 'ok' : 'fail', detail: integ?.integrity_check ?? 'no result' });
  }
  const gh = findProgram('gh');
  if (!full) {
  } else if (!gh) d.push({ id: 'github-auth', label: 'GitHub authentication', status: 'warn', detail: 'gh CLI not found; GitHub discovery runs unauthenticated (lower rate limits) unless GITHUB_TOKEN is set' });
  else {
    const c = launchCommand(gh, ['auth', 'token']);
    const r = spawnSync(c.file, c.args, { ...c.options, encoding: 'utf8', timeout: GH_LIMIT_MS, windowsHide: true });
    const ok = r.status === 0 && !!r.stdout.trim();
    const silent = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    d.push({ id: 'github-auth', label: 'GitHub authentication', status: ok ? 'ok' : 'warn', detail: ok ? 'token available from gh (read at runtime, never stored)' : silent ? `gh did not answer within ${GH_LIMIT_MS / 1000} s` : 'gh present but not logged in' });
  }
  for (const [id, bin] of [['claude-code', 'claude'], ['opencode', 'opencode'], ['codex', 'codex'], ['gemini-cli', 'gemini']] as const) {
    const p = findProgram(bin);
    d.push({ id: `host-${id}`, label: `Host: ${id}`, status: p ? 'ok' : 'warn', detail: p ? `found at ${p}` : 'not installed on this machine' });
  }
  const pack = packFolder();
  d.push({ id: 'language', label: 'Requests in any language', status: pack ? 'ok' : 'warn', detail: pack ? `word table at ${pack}` : 'the multilingual word table is not installed: requests are read in English and Hebrew only' });
  const meaning = sys.settings().routing.meaning.enabled;
  const encoder = encoderFolder();
  d.push({ id: 'meaning', label: 'Ranking by meaning', status: encoder || !meaning ? 'ok' : 'warn', detail: !meaning ? 'turned off (routing.meaning.enabled): skills are ranked by words only' : encoder ? `encoder at ${encoder}; ${meaningsKept(sys, ENCODER)} skill(s) read` : 'the encoder is not installed: skills are ranked by words only. Install Synaptome again' });
  const wrong = settingProblems(sys.db);
  d.push({ id: 'settings', label: 'Stored settings', status: wrong.length ? 'warn' : 'ok', detail: wrong.length ? `${wrong.join('; ')}; set them again with: synaptome config set <key> <value>` : 'every stored setting has an allowed value' });
  const missing = sys.db.all<{ id: string; snapshot_path: string }>('SELECT id, snapshot_path FROM capabilities WHERE snapshot_path IS NOT NULL').filter((r) => !fs.existsSync(r.snapshot_path));
  d.push({ id: 'store', label: 'Snapshot store', status: missing.length ? 'fail' : 'ok', detail: missing.length ? `${missing.length} snapshot(s) missing: ${missing.slice(0, 3).map((m) => m.id).join(', ')}` : `all registered snapshots present in ${sys.paths.store}` });
  return d;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public hint?: string) {
    super(message);
  }
}
const need = <T>(v: T | null | undefined, what: string): T => {
  if (v == null) throw new ApiError(404, 'not-found', `No ${what}`);
  return v;
};
const lim = (v: unknown, fallback: number, max = 1000): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(max, n) : fallback;
};
const whole = (v: unknown, name: string, least = 1): number | undefined => {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < least) throw new ApiError(400, 'invalid', `"${name}" must be a whole number of ${least} or more`);
  return n;
};
const optStr = (v: unknown, name: string): string | undefined => {
  if (v == null || v === '') return undefined;
  if (typeof v !== 'string') throw new ApiError(400, 'invalid', `"${name}" must be text`);
  return v;
};
const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new ApiError(400, 'invalid', `"${name}" is required`);
  return v;
};

const oneOf = <T extends string>(v: unknown, name: string, allowed: readonly T[]): T | undefined => {
  const s = optStr(v, name);
  if (s !== undefined && !allowed.includes(s as T)) throw new ApiError(400, 'invalid', `"${name}" must be one of: ${allowed.join(', ')}`);
  return s as T | undefined;
};
const quality = (v: unknown): number | undefined => {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ApiError(400, 'invalid', '"minQuality" must be a number');
  return n;
};

export * from './hosts';

export function decideWorkflowStep(sys: Sys, runId: string, stepId: string, o: { origin: string; approve: boolean; note?: string }) {
  if (isOwnerChannel(o.origin) || (!o.approve && o.origin === 'cli')) return approveStep(sys, runId, stepId, { by: o.origin, approve: o.approve, note: o.note });
  const step = o.approve && (o.origin === 'cli' || o.origin === 'web') ? getRun(sys, runId)?.steps.find((s) => s.id === stepId) : undefined;
  const wf = sys.settings().workflow;
  const needs = step?.permissions.filter((p) => wf.approvalRequiredFor.includes(p)) ?? [];
  const asked = step?.input as { command?: string; args?: { real?: boolean } } | null | undefined;
  const ownersOnly = step?.kind === 'api-call' && (asked?.command === 'capabilities.approve' || (asked?.command === 'capabilities.install' && !!asked.args?.real));
  const allowed = step?.status === 'waiting' && step.kind !== 'approval' && !ownersOnly && needs.length > 0 && needs.every((p) => wf.policyApproves.includes(p)) && !sys.settings().autonomy.emergencyStop && verifyAutonomyLog(sys).ok;
  if (!allowed) assertOwner(o.origin, 'Approving a waiting workflow step');
  return sys.db.tx(() => {
    logAutonomy(sys, { action: 'workflow-approve', decision: 'ALLOW', actor: POLICY_ACTOR, origin: o.origin, reasons: [`step "${stepId}" of run ${runId}: workflow.policyApproves covers ${needs.join(', ')}`], evidence: { runId, stepId, permissions: needs } });
    return approveStep(sys, runId, stepId, { by: `${POLICY_ACTOR} via ${o.origin}`, approve: true, note: o.note });
  });
}

export type CommandKind = 'query' | 'action';
export interface CommandDef {
  kind: CommandKind;
  title: string;
  run(args: any, from?: CallSource): unknown | Promise<unknown>;
}

interface Life { stopping: AbortController; working: Set<Promise<unknown>> }
const closeLimitMs = () => {
  const n = Number(env('STOP_MS'));
  return Number.isFinite(n) && n > 0 ? n : 15_000;
};

export type GateFor = (sys: Sys, task: string) => Promise<{ filter: (d: RouteDecision) => RouteDecision } | null>;

export function createApi(sys: Sys, opts: { claudeRoot?: string; origin?: string; model?: ModelProvider; versions?: () => Promise<unknown>; gateFor?: GateFor; life?: Life } = {}) {
  const life: Life = opts.life ?? { stopping: new AbortController(), working: new Set() };
  const track = <T>(work: Promise<T>): Promise<T> => {
    const entry = work.catch(() => undefined).finally(() => life.working.delete(entry));
    life.working.add(entry);
    return work;
  };
  const inBackground = (runId: string) => void track(runWorkflow(sys, runId, { runners: workflowRunners(), signal: life.stopping.signal })).catch(() => undefined);
  const claudeRoot = opts.claudeRoot ?? envPath('CLAUDE_ROOT');
  const connectors = buildConnectorRegistry(sys, { claudeRoot });
  syncSources(sys, connectors);
  const deps: Deps = { connectors, adapters: buildAdapterRegistry({ claudeRoot, projectRoot: sys.settings().hosts.claudeProject || undefined }) };
  const origin = opts.origin ?? 'api';
  let asked = { at: 0, tasks: Promise.resolve<string[]>([]) };
  const isRegistered = (name: string) => {
    if (Date.now() - asked.at > 60_000) asked = { at: Date.now(), tasks: registeredTasks(sys.home) };
    return Promise.race([asked.tasks.then((t) => t.includes(name)), new Promise<null>((r) => setTimeout(() => r(null), 200).unref())]);
  };
  const decidedBy = (what: string, command: string, args: unknown, from?: CallSource): string => {
    const step = origin === 'workflow' && from ? getRun(sys, from.runId)?.steps.find((s) => s.id === from.step) : undefined;
    if (step?.approval?.approved && isOwnerChannel(step.approval.by) && isDeepStrictEqual(step.input, { command, args })) return step.approval.by;
    assertOwner(origin, what);
    return origin;
  };
  const knownSource = (v: unknown) => {
    const id = str(v, 'id');
    need(sys.db.get('SELECT 1 FROM sources WHERE id = ?', id), `source "${id}"`);
    return id;
  };

  const hostTarget = (a: any) => ({ host: str(a?.host, 'host'), scope: a?.scope === 'user' ? ('user' as const) : ('project' as const), project: a?.scope === 'user' ? undefined : str(a?.project, 'project') });
  const hostCall = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e: any) {
      if (e instanceof HostError) throw new ApiError(e.code === 'not-connected' ? 404 : 409, e.code, e.message, e.hint);
      if (e instanceof OwnershipError) throw new ApiError(409, 'conflict', e.message);
      if (e?.code === 'unknown-host') throw new ApiError(404, 'not-found', e.message);
      throw e;
    }
  };

  const commands: Record<string, CommandDef> = {
    'system.overview': { kind: 'query', title: 'System overview', run: () => ({ product: PRODUCT, home: sys.home, ...overview(sys) }) },
    'system.path': {
      kind: 'query', title: 'The path of a capability',
      run: () => {
        const n = (sql: string) => sys.db.get<{ n: number }>(sql)!.n;
        const found = n('SELECT (SELECT COUNT(*) FROM candidates) + (SELECT COUNT(*) FROM capabilities WHERE candidate_id IS NULL) n');
        return [
          { id: 'found', n: found, view: 'discovery' },
          { id: 'checked', n: n("SELECT COUNT(*) n FROM capabilities WHERE tier IS NOT NULL AND tier <> ''") , view: 'security' },
          { id: 'approved', n: n("SELECT COUNT(*) n FROM capabilities WHERE status='approved'"), view: 'library' },
          { id: 'offered', n: n("SELECT COUNT(DISTINCT s.value ->> 'capabilityId') n FROM route_decisions d, json_each(d.selected) s"), view: 'routing' },
          { id: 'loaded', n: n('SELECT COUNT(DISTINCT capability_id) n FROM activations'), view: 'sessions' },
          { id: 'helped', n: n("SELECT COUNT(DISTINCT capability_id) n FROM signals WHERE kind='good'"), view: 'evals' },
        ];
      },
    },
    'system.diagnostics': { kind: 'query', title: 'Run diagnostics', run: (a) => runDiagnostics(sys, { full: a?.full !== false }) },
    'system.events': { kind: 'query', title: 'Recent events', run: (a) => (a?.after != null ? eventsSince(sys.db, whole(a.after, 'after', 0) ?? 0, lim(a.limit, 200, 500)) : recentEvents(sys.db, lim(a?.limit, 100, 500), optStr(a?.type, 'type'))) },
    'system.settings': { kind: 'query', title: 'Settings', run: () => getSettings(sys.db) },
    'host.report': { kind: 'query', title: 'Host integration report', run: (a) => inspectHost({ claudeHome: claudeRoot, project: a?.project || sys.settings().hosts.claudeProject || null, claudeJson: envPath('CLAUDE_JSON') }) },
    'hosts.list': { kind: 'query', title: 'Agent hosts', run: () => listHosts(sys) },
    'hosts.connections': { kind: 'query', title: 'Host connections', run: () => listHostConnections(sys) },
    'hosts.plan': { kind: 'query', title: 'Preview a host connection', run: (a) => hostCall(() => planHost(sys, hostTarget(a))) },
    'hosts.connect': { kind: 'action', title: 'Connect a host', run: (a) => (assertOwner(origin, 'Connecting a host'), hostCall(() => connectHost(sys, { ...hostTarget(a), expect: str(a?.expect, 'expect') }))) },
    'hosts.check': { kind: 'action', title: "Ask a host what it loaded", run: (a) => hostCall(() => checkHost(sys, hostTarget(a))) },
    'hosts.disconnect': { kind: 'action', title: 'Disconnect a host', run: (a) => hostCall(() => disconnectHost(sys, str(a?.id, 'id'))) },
    'sessions.list': { kind: 'query', title: 'Host sessions', run: (a) => (collectHostEvents(sys), listHostSessions(sys, lim(a?.limit, 30, 200))) },
    'sessions.get': { kind: 'query', title: 'One host session', run: (a) => (collectHostEvents(sys), need(getHostSession(sys, str(a?.id, 'id')), `session "${a?.id}"`)) },
    'system.adapters': { kind: 'query', title: 'Host adapters', run: () => [...deps.adapters.list().map((x) => ({ id: x.id, title: x.title, status: x.status, evidence: x.statusEvidence, kinds: x.supportedKinds, detected: x.detect() })), ...unsupportedHosts().map((h) => ({ id: h.id, title: h.title, status: h.status, evidence: h.reason, kinds: [], detected: { present: false, detail: h.reason } }))] },
    'system.schedule': { kind: 'query', title: 'Schedule plan', run: async () => ({ registered: await isRegistered(schedulePlan(sys.home)[0].name), plan: schedulePlan(sys.home) }) },
    'capabilities.list': { kind: 'query', title: 'List capabilities', run: (a = {}) => listCapabilities(sys, { q: a.q != null && a.q !== '' ? String(a.q) : undefined, kind: optStr(a.kind, 'kind'), domain: optStr(a.domain, 'domain'), status: optStr(a.status, 'status'), trust: optStr(a.trust, 'trust'), tier: optStr(a.tier, 'tier'), origin: optStr(a.origin, 'origin'), installed: a.installed === true ? true : a.installed === false ? false : undefined, minQuality: quality(a.minQuality), sort: oneOf(a.sort, 'sort', ['relevance', 'quality', 'name', 'updated']), limit: lim(a.limit, 60, 200), offset: lim(a.offset, 0, Number.MAX_SAFE_INTEGER) }) },
    'capabilities.facets': { kind: 'query', title: 'Capability facets', run: () => facets(sys) },
    'capabilities.get': { kind: 'query', title: 'Capability dossier', run: (a) => { const d = need(capabilityDossier(sys, str(a?.id, 'id')), `capability "${a.id}"`); return { ...d, entry: a.content ? readCapabilityEntry(sys, a.id) : null }; } },
    'candidates.list': { kind: 'query', title: 'List candidates', run: (a = {}) => listCandidates(sys, { state: optStr(a.state, 'state'), source: optStr(a.source, 'source'), exceptSource: a.source || a.includeLocal ? undefined : 'local-claude', kind: optStr(a.kind, 'kind'), q: a.q != null && a.q !== '' ? String(a.q) : undefined, sort: oneOf(a.sort, 'sort', ['rank', 'recent', 'name']), limit: lim(a.limit, 80, 200) }) },
    'candidates.get': { kind: 'query', title: 'Candidate detail', run: (a) => { const c = need(getCandidate(sys, str(a?.id, 'id')), `candidate "${a.id}"`); const au = sys.db.get<any>('SELECT * FROM audits WHERE subject_id=? ORDER BY id DESC LIMIT 1', c.id); return { ...c, audit: au ? { id: au.id, tier: au.tier, trust: au.trust, summary: au.summary, findings: pj(au.findings, []), licence: pj(au.license, null), at: au.created_at } : null }; } },
    'candidates.queue': { kind: 'query', title: 'Evaluation queue', run: (a) => evaluationQueue(sys, lim(a?.limit, 30)) },
    'policy.grants': { kind: 'query', title: 'Standing grants', run: () => listGrants(sys, { all: true }).map((g) => ({ ...g, usedToday: sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM decision_ledger WHERE rule=? AND substr(at,1,10)=? AND undone_at IS NULL', g.id, new Date().toISOString().slice(0, 10))!.n, state: g.revokedAt ? 'revoked' : Date.parse(g.expiresAt) < Date.now() ? 'expired' : 'active' })) },
    'policy.ledger': { kind: 'query', title: 'Decision ledger', run: (a) => listLedger(sys, { limit: lim(a?.limit, 50, 500), capabilityId: optStr(a?.capabilityId, 'capabilityId'), rule: optStr(a?.rule, 'rule') }) },
    'policy.revoke': { kind: 'action', title: 'Revoke a standing grant', run: (a) => (revokeGrant(sys, str(a?.id, 'id'), origin, str(a?.reason, 'reason')), { ok: true }) },
    'policy.undo': { kind: 'action', title: 'Undo an automatic decision', run: (a) => undoDecision(sys, lim(a?.id, 0, Number.MAX_SAFE_INTEGER), origin) },
    'watch.status': { kind: 'query', title: 'Continuous discovery (discover watch)', run: () => watchStatus(sys, connectors) },
    'versions.panel': { kind: 'query', title: 'Versions in play', run: async () => (opts.versions ? await opts.versions() : { unavailable: 'the version panel is shown when the Command Center is started by the synaptome command (synaptome dashboard or service run)' }) },
    'sources.list': { kind: 'query', title: 'Discovery sources', run: () => { const sync = sourceSyncState(sys, connectors); return listSources(sys, connectors).map((s) => ({ ...s, gate: sourceGate(sys, connectors.get(s.id)), sync: sync.get(s.id) ?? null })); } },
    'sources.checks': { kind: 'query', title: 'Recent checks of one source', run: (a) => sourceChecks(sys, str(a?.id, 'id'), lim(a?.limit, 20, 100)) },
    'sources.setEnabled': { kind: 'action', title: 'Enable or disable a source', run: (a) => (a?.enabled === true && assertOwner(origin, 'Re-enabling a source'), setSourceEnabled(sys, knownSource(a?.id), a?.enabled === true), { ok: true }) },
    'sources.setBudget': {
      kind: 'action', title: 'Set a source budget',
      run: (a) => {
        const id = knownSource(a?.id);
        const next = { scansPerDay: a?.scansPerDay ?? undefined, requestsPerDay: a?.requestsPerDay ?? undefined, maxPerScan: a?.maxPerScan ?? undefined };
        if (loosensBudget(sourceBudget(sys, id), next)) assertOwner(origin, 'Loosening the budget of a source');
        try {
          return setSourceBudget(sys, id, next);
        } catch (e: any) {
          throw new ApiError(400, 'invalid', e.message);
        }
      },
    },
    'notifications.list': { kind: 'query', title: 'Notifications', run: (a = {}) => listNotifications(sys, { unreadOnly: a.all !== true, limit: lim(a.limit, 50, 200) }) },
    'notifications.read': { kind: 'action', title: 'Mark notifications read', run: (a = {}) => ({ marked: markNotificationsRead(sys, whole(a.id, 'id')) }) },
    'scans.list': { kind: 'query', title: 'Scan history', run: (a) => scanHistory(sys, lim(a?.limit, 30)) },
    'queue.get': { kind: 'query', title: 'Installation queue', run: () => ({ pendingApproval: listCapabilities(sys, { status: 'registered', origin: 'discovered', limit: 200, sort: 'quality' }).items.map((c) => ({ ...c, gate: latestGate(sys, c.id) })), forgePending: listCapabilities(sys, { status: 'registered', origin: 'forge', limit: 50 }).items, approvedNotInstalled: listCapabilities(sys, { status: 'approved', installed: false, limit: 200 }).items, installations: listInstallations(sys, { managedOnly: true }), realBudget: { used: sys.db.get<{ n: number }>("SELECT COUNT(DISTINCT capability_id) n FROM installations WHERE scope='real' AND status='installed'")!.n, limit: sys.settings().hosts.realInstallBudget } }) },
    'security.get': { kind: 'query', title: 'Security overview', run: () => ({ blockedCandidates: listCandidates(sys, { state: 'blocked', limit: 200 }).items, blockedCapabilities: listCapabilities(sys, { status: 'blocked', limit: 200 }).items, trust: facets(sys).trust, tiers: facets(sys).tier, recentAudits: sys.db.all<any>('SELECT a.id, a.subject_type, a.subject_id, a.tier, a.trust, a.critical, a.summary, a.created_at, COALESCE(c.name, k.name) AS name FROM audits a LEFT JOIN candidates c ON c.id = a.subject_id LEFT JOIN capabilities k ON k.id = a.subject_id WHERE a.subject_type != \'inventory\' ORDER BY a.id DESC LIMIT 40'), criticalAudits: sys.db.all<any>('SELECT a.id, a.subject_type, a.subject_id, a.tier, a.summary, a.findings, a.created_at, COALESCE(c.name, k.name) AS name FROM audits a LEFT JOIN candidates c ON c.id = a.subject_id LEFT JOIN capabilities k ON k.id = a.subject_id WHERE a.critical > 0 ORDER BY a.id DESC LIMIT 60').map((r) => ({ ...r, findings: pj<any[]>(r.findings, []).filter((f) => f.severity === 'critical').slice(0, 4) })) }) },
    'routing.decisions': { kind: 'query', title: 'Routing history', run: (a) => listDecisions(sys, lim(a?.limit, 40)) },
    'routing.decision': { kind: 'query', title: 'Routing decision', run: (a) => { const d = need(getDecision(sys, whole(a?.id, 'id') ?? 0), `decision ${a?.id}`); return { ...d, explanation: explain(d as any) }; } },
    'routing.activations': { kind: 'query', title: 'Activations', run: (a) => listActivations(sys, { limit: lim(a?.limit, 60) }) },
    'routing.gaps': { kind: 'query', title: 'Capability gaps', run: () => listGaps(sys) },
    'forge.list': { kind: 'query', title: 'Forge candidates', run: () => listForge(sys) },
    'forge.get': { kind: 'query', title: 'Forge candidate', run: (a) => getForge(sys, str(a?.id, 'id')) },
    'evals.list': { kind: 'query', title: 'Evaluation runs', run: (a) => listEvals(sys, optStr(a?.subjectId, 'subjectId'), lim(a?.limit, 60)) },

    'scan.run': {
      kind: 'action', title: 'Scan for capabilities',
      async run(a = {}, from) {
        const mode = a.repo ? 'need' : a.mode ?? (a.query ? 'need' : 'broad');
        if (!['broad', 'incremental', 'need'].includes(mode)) throw new ApiError(400, 'invalid', `Invalid mode "${mode}"`);
        if (mode === 'need' && !a.query && !a.repo) throw new ApiError(400, 'invalid', 'A need-driven scan requires a query or a repository');
        if (a.repo && !/^[\w.-]+\/[\w.-]+$/.test(a.repo)) throw new ApiError(400, 'invalid', 'Repository must look like owner/name');
        const limit = whole(a.limit, 'limit');
        const ids: string[] = (a.repo ? ['github'] : Array.isArray(a.sources) && a.sources.length ? a.sources : ['github', 'mcp-registry']).map(knownSource);
        const reports: ScanReport[] = [];
        for (const id of ids) reports.push(await scan(sys, connectors.get(id), { mode, query: a.repo ? `repo:${a.repo}` : a.query || undefined, limit, origin, signal: from?.signal ?? life.stopping.signal }));
        return { reports };
      },
    },
    'sources.check': { kind: 'action', title: 'Check source health', async run() { await checkAllSources(sys, connectors); return listSources(sys, connectors); } },
    'candidates.evaluate': { kind: 'action', title: 'Evaluate a candidate', run: (a) => evaluateCandidate(sys, deps, str(a?.id, 'id')) },
    'queue.evaluateNext': { kind: 'action', title: 'Evaluate next in queue', run: (a) => evaluateQueue(sys, deps, lim(a?.n, 1, 10)) },
    'capabilities.approve': { kind: 'action', title: 'Approve a capability', run: (a, from) => { const by = decidedBy('A manual approval', 'capabilities.approve', a, from); return { gate: approve(sys, deps, str(a?.id, 'id'), { contentHash: str(a?.contentHash, 'contentHash'), acceptLicence: a.acceptLicence || undefined, by }) }; } },
    'capabilities.reject': { kind: 'action', title: 'Reject a capability', run: (a) => { reject(sys, str(a?.id, 'id'), a.reason || `rejected via ${origin}`); return { ok: true }; } },
    'hostReview.get': { kind: 'query', title: 'Review a host install', run: (a) => reviewHostCapability(sys, deps, str(a?.id, 'id'), { by: origin }) },
    'hostReview.approve': {
      kind: 'action',
      title: 'Approve a reviewed host install',
      run: (a) => {
        assertOwner(origin, 'A manual approval');
        const fingerprint = str(a?.fingerprint, 'fingerprint');
        if (str(a?.confirm, 'confirm') !== fingerprint.slice(0, 12)) throw new AcquisitionError('invalid', 'type the first 12 characters of the fingerprint to confirm; nothing was approved');
        return adoptHostCapability(sys, deps, str(a?.id, 'id'), { fingerprint, by: `owner@${origin}`, acceptLicence: a.acceptLicence || undefined, acknowledgeExecutable: a.acknowledgeExecutable === true });
      },
    },
    'hostReview.revoke': { kind: 'action', title: 'Revoke the approval of a host install', run: (a) => ({ ledgerId: revokeHostApproval(sys, str(a?.id, 'id'), { by: isOwnerChannel(origin) ? `owner@${origin}` : origin, reason: str(a?.reason, 'reason') }) }) },
    'hostReview.verify': { kind: 'action', title: 'Re-check approved host installs', run: () => verifyHostApprovals(sys) },
    'capabilities.install': { kind: 'action', title: 'Install a capability', run: (a, from) => (a?.real && decidedBy('A real install outside the policy engine', 'capabilities.install', a, from), install(sys, deps, str(a?.id, 'id'), { host: a.host || 'claude-code', scope: a.real ? 'real' : 'sandbox', confirmReal: a.confirm === true, force: a.force === true, by: origin })) },
    'installations.rollback': { kind: 'action', title: 'Roll back an installation', run: (a) => (assertMayRollBack(sys, str(a?.id, 'id'), origin), rollback(sys, deps, str(a?.id, 'id'), { force: a?.force === true })) },
    'installations.uninstall': { kind: 'action', title: 'Uninstall', run: (a) => uninstall(sys, deps, str(a?.id, 'id'), { force: a?.force === true }) },
    'routing.route': {
      kind: 'action', title: 'Route a task',
      async run(a, from) {
        const task = str(a?.task, 'task');
        let skipped = '';
        const gate = await opts.gateFor?.(sys, task).catch((e) => ((skipped = `\nmeaning check skipped: ${e?.message ?? e}`), null));
        const d = routeTask(sys, task, { origin, filter: gate?.filter });
        const discovery: ScanReport[] = [];
        if (a.discover && d.gaps.length) for (const g of d.gaps.slice(0, 2)) for (const id of ['github', 'mcp-registry']) discovery.push(await scan(sys, connectors.get(id), { mode: 'need', query: g.term, limit: 8, origin: 'router', signal: from?.signal ?? life.stopping.signal }));
        return { ...d, explanation: explain(d) + skipped, discovery };
      },
    },
    'settings.set': {
      kind: 'action',
      title: 'Change a setting',
      run: (a) => {
        const key = str(a?.key, 'key');
        try { changeSetting(sys, key, a.value, { origin, claudeRoot }); } catch (e: any) { if (e instanceof AuthorityError) throw e; throw new ApiError(400, 'invalid', e.message); }
        return getSettings(sys.db);
      },
    },
    'autonomy.overview': { kind: 'query', title: 'Autonomous operations', run: () => autonomyOverview(sys) },
    'autonomy.log': { kind: 'query', title: 'Autonomy decision log', run: (a) => listAutonomyLog(sys, { limit: lim(a?.limit, 50, 500), capabilityId: optStr(a?.capabilityId, 'capabilityId') }) },
    'autonomy.simulate': { kind: 'query', title: 'Simulate the policy engine (changes nothing)', run: (a) => { const r = runAutonomy(sys, deps, { origin, dryRun: true, limit: lim(a?.limit, 200, 5000) }); return { ...r, results: r.results.slice(0, 200) }; } },
    'autonomy.run': { kind: 'action', title: 'Run the policy engine within the owner\'s scope', run: (a) => { const r = runAutonomy(sys, deps, { origin, limit: lim(a?.limit, 200, 5000) }); return { ...r, results: r.results.slice(0, 200) }; } },
    'autonomy.task': { kind: 'action', title: 'Route a task with autonomous authorization', run: (a) => autonomyForTask(sys, deps, str(a?.task, 'task'), { origin, dryRun: a?.dryRun === true }) },
    'autonomy.stop': { kind: 'action', title: 'Emergency stop (any surface)', run: (a) => emergencyStop(sys, { origin, reason: optStr(a?.reason, 'reason') ?? `stopped via ${origin}` }) },
    'autonomy.resume': { kind: 'action', title: 'Resume after a stop (owner only)', run: () => resumeAutonomy(sys, { origin }) },
    'autonomy.setProfile': { kind: 'action', title: 'Change the autonomy profile (loosening: owner only)', run: (a) => setAutonomyProfile(sys, (a?.profile ?? {}) as any, { origin, claudeRoot: claudeRoot ?? defaultClaudeRoot() }) },
    'inventory.run': { kind: 'action', title: 'Index local host inventory', run: () => ingestInventory(sys, deps) },
    'updates.check': { kind: 'action', title: 'Check for updates', run: () => checkUpdates(sys, connectors, undefined, { signal: life.stopping.signal }) },
    'updates.inspect': { kind: 'action', title: 'Inspect an update', run: (a) => inspectUpdate(sys, deps, str(a?.id, 'id')) },
    'updates.apply': { kind: 'action', title: 'Apply an update', run: (a) => applyUpdate(sys, deps, str(a?.id, 'id')) },
    'forge.check': { kind: 'action', title: 'Run forge checks', run: (a) => forgeCheck(sys, deps, str(a?.id, 'id')) },
    'forge.decide': { kind: 'action', title: 'Decide a forge candidate', run: (a) => forgeDecide(sys, deps, str(a?.id, 'id'), { reject: a.reject || undefined, origin }) },
    'forge.new': { kind: 'action', title: 'Create a forge draft for a gap', run: (a) => forgeNew(sys, { gap: str(a?.gap, 'gap'), name: optStr(a?.name, 'name'), author: origin }) },
    'forge.author': { kind: 'action', title: 'Write a forge draft with a model', run: async (a, from) => forgeAuthor(sys, str(a?.id, 'id'), opts.model ?? (await chooseProvider(sys, { id: a?.provider ? String(a.provider) : undefined })), { signal: from?.signal ?? life.stopping.signal }) },

    'providers.list': { kind: 'query', title: 'Model providers', run: () => providerStatus(sys, buildProviders(sys)) },
    'providers.test': { kind: 'action', title: 'Verify a provider with one live call', run: async (a) => { const e = need(buildProviders(sys).find((x) => x.spec.id === str(a?.id, 'id')), `provider "${a?.id}"`); return checkProvider(sys, e); } },

    'workflows.list': { kind: 'query', title: 'Workflows', run: () => { const l = loadWorkflows(sys); return { workflows: l.workflows.map((w) => ({ id: w.def.id, version: w.def.version, title: w.def.title, description: w.def.description, origin: w.origin, inputs: w.def.inputs, permissions: w.def.permissions, steps: w.def.steps.map((s) => ({ id: s.id, title: s.title ?? s.id, kind: s.kind, needs: s.needs, permissions: s.permissions })) })), problems: l.problems }; } },
    'workflows.runs': { kind: 'query', title: 'Workflow runs', run: (a = {}) => listRuns(sys, { status: optStr(a.status, 'status'), workflowId: optStr(a.workflow, 'workflow'), limit: lim(a.limit, 50, 200) }) },
    'workflows.run': { kind: 'query', title: 'Workflow run', run: (a) => need(getRun(sys, str(a?.id, 'id')), `workflow run "${a?.id}"`) },
    'workflows.history': { kind: 'query', title: 'Workflow run history', run: (a) => runHistory(sys, str(a?.id, 'id')) },
    'workflows.start': {
      kind: 'action', title: 'Start a workflow',
      run: (a) => {
        const w = need(findWorkflow(sys, str(a?.workflow, 'workflow')), `workflow "${a?.workflow}"`);
        const runId = startRun(sys, w.def, a.inputs ?? {}, { by: origin, grant: Array.isArray(a.grant) ? a.grant : undefined });
        inBackground(runId);
        return { runId };
      },
    },
    'workflows.approve': { kind: 'action', title: 'Approve or reject a waiting step', run: (a) => { if (a?.approve != null && typeof a.approve !== 'boolean') throw new ApiError(400, 'invalid', '"approve" must be true or false'); const v = decideWorkflowStep(sys, str(a?.id, 'id'), str(a?.step, 'step'), { origin, approve: a.approve !== false, note: a.note || '' }); inBackground(v.id); return v; } },
    'workflows.resume': { kind: 'action', title: 'Resume a run', run: (a) => { const id = str(a?.id, 'id'); need(getRun(sys, id), `workflow run "${id}"`); inBackground(id); return { runId: id }; } },
    'workflows.trace': { kind: 'query', title: 'Agent trace of a run', run: (a) => need(trace(sys, str(a?.id, 'id')), `workflow run "${a?.id}"`) },
    'graph.get': {
      kind: 'query',
      title: 'Capability graph',
      run: (a = {}) => {
        const statuses: string[] = Array.isArray(a.statuses) && a.statuses.length ? a.statuses.map((s: unknown) => str(s, 'statuses')) : ['approved', 'registered', 'blocked', 'deprecated'];
        const nodes = sys.db.all<any>(`SELECT id, name, domain, kind, status, quality, origin FROM capabilities WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id LIMIT ?`, ...statuses, lim(a.limit, 20_000, 50_000));
        const ids = new Set(nodes.map((n) => n.id));
        const edges = new Map<string, { src: string; dst: string; rel: string; weight: number }>();
        const add = (src: string, dst: string, rel: string, w = 1) => {
          if (src === dst || !ids.has(src) || !ids.has(dst)) return;
          const [x, y] = src < dst ? [src, dst] : [dst, src];
          const k = `${x}|${y}|${rel}`;
          const e = edges.get(k);
          if (e) e.weight += w;
          else edges.set(k, { src: x, dst: y, rel, weight: w });
        };
        for (const r of sys.db.all<any>('SELECT src, rel, dst, weight FROM relations')) add(r.src, r.dst, r.rel, r.weight);
        for (const d of sys.db.all<any>("SELECT selected FROM route_decisions WHERE selected != '[]' ORDER BY id DESC LIMIT 5000")) {
          const sel = pj<any[]>(d.selected, []).map((s) => s.capabilityId);
          for (let i = 0; i < sel.length; i++) for (let k = i + 1; k < sel.length; k++) add(sel[i], sel[k], 'used-together');
        }
        return { nodes, edges: [...edges.values()] };
      },
    },
    'evalsets.list': { kind: 'query', title: 'Evaluation sets', run: () => sys.db.all<any>('SELECT subject_id FROM eval_sets ORDER BY created_at DESC').map((r) => evalSetSummary(sys, r.subject_id)) },
    'evalsets.get': { kind: 'query', title: 'One evaluation set', run: (a) => ({ summary: evalSetSummary(sys, str(a?.id, 'id')), cases: listEvalCases(sys, str(a?.id, 'id')) }) },
    'agents.list': { kind: 'query', title: 'Specialist agents', run: () => SPECIALISTS.map(({ instructions, ...rest }) => ({ ...rest, instructions })) },
    'workflows.cancel': { kind: 'action', title: 'Cancel a run', run: (a) => cancelRun(sys, str(a?.id, 'id'), origin) },
  };
  let wf: ReturnType<typeof createApi> | null = null;
  const workflowApi = () => (origin === 'workflow' ? { call, commands } : (wf ??= createApi(sys, { ...opts, origin: 'workflow', life })));
  const workflowRunners = () => defaultRunners({ api: { call: workflowApi().call, commands: workflowApi().commands }, model: opts.model ?? (() => chooseProvider(sys)), agent: agentRunner({ providers: buildProviders(sys) }) });

  async function call<T = any>(name: string, args?: unknown, from?: CallSource): Promise<T> {
    if (life.stopping.signal.aborted) throw new ApiError(503, 'stopping', 'Synaptome is stopping and takes no new work');
    if (!Object.hasOwn(commands, name)) throw new ApiError(404, 'unknown-command', `Unknown command "${name}"`);
    return track(perform<T>(commands[name], args, from));
  }
  async function perform<T>(cmd: CommandDef, args: unknown, from?: CallSource): Promise<T> {
    try {
      return (await withOrigin(origin, () => withRequests({ count: 0, signal: from?.signal ?? life.stopping.signal }, async () => cmd.run(args ?? {}, from)))) as T;
    } catch (e: any) {
      if (e instanceof ApiError) throw e;
      if (e instanceof AuthorityError) throw new ApiError(403, 'owner-only', e.message, e.hint);
      if (e instanceof AcquisitionError) throw new ApiError(e.code === 'not-found' ? 404 : e.code === 'failed' ? 500 : e.code === 'invalid' ? 400 : 409, e.code, e.message, e.hint);
      if (e instanceof ForgeError) throw new ApiError(e.code === 'not-found' ? 404 : 409, e.code, e.message, e.hint);
      if (e instanceof PolicyError) throw new ApiError(/^no (decision|active grant)/.test(e.message) ? 404 : 400, 'invalid', e.message);
      if (e instanceof ActivationError) throw new ApiError(e.code === 'not-found' ? 404 : 409, e.code, e.message);
      if (e instanceof WorkflowError) throw new ApiError(e.code === 'not-found' ? 404 : e.code === 'invalid' ? 400 : 409, e.code, e.message, e.hint);
      throw new ApiError(500, 'internal', e?.message ?? String(e));
    }
  }
  async function close(): Promise<void> {
    life.stopping.abort(INTERRUPTED);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...life.working]), new Promise((r) => (timer = setTimeout(r, closeLimitMs())))]);
    clearTimeout(timer);
    if (life.working.size) closeInterruptedScans(sys, new Date(), process.pid);
  }
  return { call, commands, deps, sys, workflowApi, close };
}
export type Api = ReturnType<typeof createApi>;

export interface WebAssets {
  html: string;
  js: string;
  css: string;
}
export interface ServerHandle {
  url: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

export const acceptedHosts = (port: number) => [`127.0.0.1:${port}`, `localhost:${port}`, ...(port === 80 ? ['127.0.0.1', 'localhost'] : [])];

export function startServer(sys: Sys, opts: { port?: number; assets?: () => WebAssets | Promise<WebAssets>; claudeRoot?: string; token?: string; versions?: () => Promise<unknown>; gateFor?: GateFor } = {}): Promise<ServerHandle> {
  const api = createApi(sys, { claudeRoot: opts.claudeRoot, origin: 'web', versions: opts.versions, gateFor: opts.gateFor });
  const token = opts.token ?? randomBytes(24).toString('hex');
  const streams = new Set<http.ServerResponse>();
  let assets: WebAssets | null = null;
  const getAssets = async () => (assets && !env('DEV') ? assets : (assets = opts.assets ? await opts.assets() : { html: '<!doctype html><title>Synaptome</title><p>API only: no web assets were provided.</p>', js: '', css: '' }));
  const base = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
  const send = (res: http.ServerResponse, status: number, body: string, type: string, extra: Record<string, string> = {}) => res.writeHead(status, { ...base, 'Content-Type': type, ...extra }).end(body);
  const json = (res: http.ServerResponse, status: number, body: unknown) => send(res, status, JSON.stringify(body), 'application/json; charset=utf-8');
  const tokenOk = (req: http.IncomingMessage) => {
    const given = req.headers[PRODUCT.tokenHeader];
    if (typeof given !== 'string') return false;
    const [a, b] = [Buffer.from(given), Buffer.from(token)];
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const unauthorized = (res: http.ServerResponse) => json(res, 401, { ok: false, error: { code: 'unauthorized', message: 'Missing or wrong token' } });

  const drain = (req: http.IncomingMessage) =>
    new Promise<void>((resolve) => {
      if (req.readableEnded) return resolve();
      let n = 0;
      const done = () => (clearTimeout(t), resolve());
      const t = setTimeout(done, 2000);
      req.on('data', (c: Buffer) => {
        n += c.length;
        if (n > 1_000_000) (req.destroy(), done());
      });
      req.once('end', done);
      req.once('error', done);
      req.once('close', done);
    });

  const server = http.createServer(async (req, res) => {
    const refuse = async (status: number, body: unknown) => (await drain(req), json(res, status, body));
    try {
      const port = (server.address() as any).port;
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const hosts = acceptedHosts(port);
      const hostOk = hosts.includes(String(req.headers.host));
      const originHdr = req.headers.origin;
      const originOk = !originHdr || hosts.some((h) => originHdr === `http://${h}`);
      if (!hostOk || !originOk) return refuse(403, { ok: false, error: { code: 'forbidden', message: 'Requests are only accepted from this machine' } });
      const fetchSite = req.headers['sec-fetch-site'];
      if (url.pathname.startsWith('/api/') && typeof fetchSite === 'string' && fetchSite !== 'same-origin') return refuse(403, { ok: false, error: { code: 'forbidden', message: 'Cross-site requests are not accepted' } });
      if (url.searchParams.has('token')) return refuse(400, { ok: false, error: { code: 'token-in-url', message: `Credentials are not accepted in the URL; send the ${PRODUCT.tokenHeader} header` } });

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const a = await getAssets();
        return send(res, 200, a.html.replace('__SYNAPTOME_TOKEN__', token), 'text/html; charset=utf-8', { 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      }
      if (req.method === 'GET' && url.pathname === '/app.js') return send(res, 200, (await getAssets()).js, 'text/javascript; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/app.css') return send(res, 200, (await getAssets()).css, 'text/css; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, product: PRODUCT.name, version: PRODUCT.version });

      if (req.method === 'GET' && url.pathname === '/api/events/stream') {
        if (!tokenOk(req)) return unauthorized(res);
        const resume = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? NaN);
        let last = Number.isFinite(resume) && resume >= 0 ? resume : sys.db.get<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM events')!.m;
        res.writeHead(200, { ...base, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        const stop = watchEvents(sys.db, (rows) => {
          for (const e of rows) res.write(`id: ${e.id}\nevent: synaptome\ndata: ${JSON.stringify(e)}\n\n`);
        }, { after: last });
        const beat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
        streams.add(res);
        req.on('close', () => {
          stop();
          clearInterval(beat);
          streams.delete(res);
        });
        return;
      }

      const m = /^\/api\/call\/([\w.]+)$/.exec(url.pathname);
      if (req.method === 'POST' && m) {
        if (!tokenOk(req)) return (await drain(req), unauthorized(res));
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          chunks.push(chunk);
          size += chunk.length;
          if (size > 1_000_000) return json(res, 413, { ok: false, error: { code: 'too-large', message: 'Request body too large' } });
        }
        const raw = Buffer.concat(chunks).toString('utf8');
        let args: unknown = {};
        if (raw.trim()) {
          try {
            args = JSON.parse(raw);
          } catch {
            return json(res, 400, { ok: false, error: { code: 'invalid', message: 'Body is not valid JSON' } });
          }
        }
        try {
          return json(res, 200, { ok: true, data: await api.call(m[1], args) });
        } catch (e: any) {
          const status = e instanceof ApiError ? e.status : 500;
          return json(res, status, { ok: false, error: { code: e.code ?? 'internal', message: e.message, hint: e.hint } });
        }
      }
      return refuse(404, { ok: false, error: { code: 'not-found', message: `No route for ${req.method} ${url.pathname}` } });
    } catch (e: any) {
      if (!res.headersSent) json(res, 500, { ok: false, error: { code: 'internal', message: e?.message ?? 'Internal error' } });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 4319, '127.0.0.1', () => {
      const collector = setInterval(() => {
        try {
          collectHostEvents(sys);
        } catch {
        }
      }, 1000);
      collector.unref();
      const port = (server.address() as any).port;
      resolve({
        url: `http://127.0.0.1:${port}/`,
        port,
        token,
        close: async () => {
          clearInterval(collector);
          await api.close();
          await new Promise<void>((done) => {
            for (const s of streams) s.end();
            server.close(() => done());
            server.closeAllConnections?.();
          });
        },
      });
    });
  });
}
