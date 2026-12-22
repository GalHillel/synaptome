import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Deps, applyAutonomy, approve, evaluateCandidate, grantCovering } from '@synaptome/acquisition';
import { type CandidateDraft, type DiscoveryConnector, PRODUCT, type Sys, emit, isOwnerChannel, estimateTokens, getCandidate, getCapability, listCapabilities } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { defaultStrategy } from '@synaptome/router';
import { bridgeInit, bridgeRemove, bridgeStatus } from './commands/bridge';
import { eligibleForMaterialization, materializeSelection, placedSkills, removeWithdrawnPlaced } from './materialize';
import { type ProjectProfile, nameFitsProfile, profileProject, profileQueries } from './project-profile';

/* =====================================================================
 * `synaptome bootstrap` (plan NG M7): from a read-only look at a project to a small, pinned, owned set of
 * capabilities, with a lockfile and an exact rollback. Nothing outside the project is changed; nothing is installed
 * that was not approved (by a standing grant or by the person running the command with --approve); executables and
 * MCP servers are never part of a bootstrap bundle (they stay individual decisions); Ruflo or Claude Flow owning the
 * prompt hook means coexistence (observer hooks only, no second router), and `ruflo init` is never run.
 * ===================================================================== */

export const LOCKFILE = 'synaptome.lock.json';
const RECORD = '.synaptome-bootstrap.json';
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export interface ProjectInventory {
  skills: string[];
  mcpServers: string[];
  promptHooks: string[];
  statusLine: string | null;
  orchestrators: string[];
  evidence: string[];
}

const readJson = (p: string): any => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};
const isFlow = (t: string) => /\b(ruflo|claude-flow|claude_flow)\b/i.test(t);

/** What the project already has, read from its own files only (never the user's global configuration). */
export function projectInventory(dir: string): ProjectInventory {
  const inv: ProjectInventory = { skills: [], mcpServers: [], promptHooks: [], statusLine: null, orchestrators: [], evidence: [] };
  const skillsDir = path.join(dir, '.claude', 'skills');
  if (fs.existsSync(skillsDir)) for (const e of fs.readdirSync(skillsDir, { withFileTypes: true })) if (e.isDirectory()) inv.skills.push(e.name);
  const mcp = readJson(path.join(dir, '.mcp.json'));
  inv.mcpServers = Object.keys(mcp?.mcpServers ?? {});
  for (const f of ['settings.json', 'settings.local.json']) {
    const s = readJson(path.join(dir, '.claude', f));
    for (const g of s?.hooks?.UserPromptSubmit ?? []) for (const h of g?.hooks ?? []) if (h?.command) inv.promptHooks.push(String(h.command));
    if (s?.statusLine) inv.statusLine = typeof s.statusLine === 'string' ? s.statusLine : String(s.statusLine.command ?? 'set');
  }
  const flowDirs = ['.claude-flow', '.swarm'].filter((d) => fs.existsSync(path.join(dir, d)));
  if (inv.promptHooks.some(isFlow) || inv.mcpServers.some(isFlow) || flowDirs.length) {
    inv.orchestrators.push('Ruflo / Claude Flow');
    inv.evidence.push(`Ruflo / Claude Flow: ${[inv.promptHooks.some(isFlow) ? 'prompt hook' : '', inv.mcpServers.some(isFlow) ? 'MCP server' : '', ...flowDirs.map((d) => `${d}/`)].filter(Boolean).join(', ')}`);
  }
  if (inv.skills.length) inv.evidence.push(`${inv.skills.length} project skill folder(s) in .claude/skills`);
  if (inv.mcpServers.length) inv.evidence.push(`.mcp.json defines ${inv.mcpServers.join(', ')}`);
  return inv;
}

export interface BundleItem {
  category: string;
  capabilityId: string;
  name: string;
  publisher: string;
  contentHash: string | null;
  status: 'approved' | 'needs-approval';
  basis: string;
  alternatives: string[];
  tokens: number;
  source: { sourceId: string; externalId: string; repo: string | null; ref: string | null; path: string | null; kind: string; name: string; publisher: string | null } | null;
}

export interface BootstrapPlan {
  dir: string;
  profile: ProjectProfile;
  inventory: ProjectInventory;
  bridged: boolean;
  useHook: boolean;
  items: BundleItem[];
  excluded: { name: string; reason: string }[];
  contextTokens: number;
  notes: string[];
}

/** The plan, read-only: nothing is written. */
export function planBootstrap(sys: Sys, projectDir: string, o: { max?: number } = {}): BootstrapPlan {
  const dir = path.resolve(projectDir);
  const max = o.max ?? 6;
  const profile = profileProject(dir);
  const inventory = projectInventory(dir);
  const bridged = !!bridgeStatus(dir, sys.home).connected;
  const notes: string[] = [];
  const useHook = !inventory.promptHooks.some(isFlow);
  if (!useHook) notes.push('Ruflo / Claude Flow owns the prompt hook: Synaptome connects with observer hooks only (no second router); `ruflo init` is never run');
  else if (inventory.orchestrators.length) notes.push('Ruflo / Claude Flow detected without a prompt hook: Synaptome adds its prompt hook alongside');
  const excluded: { name: string; reason: string }[] = [];
  const items: BundleItem[] = [];
  const chosen = new Set<string>();
  const own = new Set(placedSkills(dir).map((p) => p.skill));
  const strategy = defaultStrategy(sys);
  // Categories: each detected technology (registry search) and each developer activity (routing).
  const categories = [...new Set([...profile.stack, ...profile.areas])].map((t) => ({ name: t, ids: listCapabilities(sys, { q: t, limit: 10 } as any).items.map((c) => c.id) }));
  for (const q of profileQueries(profile)) categories.push({ name: q, ids: strategy.route(q, {}).selected.map((s) => s.capabilityId) });
  for (const cat of categories) {
    if (items.length >= max) break;
    const fits: { id: string; status: BundleItem['status']; basis: string }[] = [];
    for (const id of cat.ids) {
      if (chosen.has(id)) continue;
      const cap = getCapability(sys, id);
      if (!cap || !nameFitsProfile(cap.name, profile)) continue;
      if (inventory.skills.some((s) => s.toLowerCase() === cap.name.toLowerCase()) && !own.has(`syn-${cap.name}`)) {
        if (!excluded.some((x) => x.name === cap.name)) excluded.push({ name: cap.name, reason: 'the project already has a skill with this name' });
        continue;
      }
      const ok = eligibleForMaterialization(sys, id);
      if (ok.ok) fits.push({ id, status: 'approved', basis: ok.reason });
      else if (cap.status === 'registered' && cap.record.security.tier === 'A' && !(cap.record.executables?.length ?? 0)) {
        const g = grantCovering(sys, id, 'approve-static-skill');
        fits.push({ id, status: 'needs-approval', basis: g.grant ? `covered by ${g.grant.id}` : 'needs approval (one confirmation for the whole bundle: --approve)' });
      } else if (!excluded.some((x) => x.name === cap.name)) excluded.push({ name: cap.name, reason: `${ok.reason}${cap.record.security.tier !== 'A' ? '; executables and MCP servers are individual decisions, never part of a bundle' : ''}` });
    }
    const best = fits.find((f) => f.status === 'approved') ?? fits[0];
    if (!best) continue;
    chosen.add(best.id);
    const cap = getCapability(sys, best.id)!;
    const cand = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
    items.push({
      category: cat.name, capabilityId: cap.id, name: cap.name, publisher: cap.record.publisher, contentHash: cap.contentHash, status: best.status, basis: best.basis,
      alternatives: fits.filter((f) => f.id !== best.id).map((f) => f.id).slice(0, 4), tokens: estimateTokens(`${cap.name}: ${cap.description}`) + 8,
      source: cand ? { sourceId: cand.sourceId, externalId: cand.externalId, repo: cand.repo, ref: cand.ref, path: cand.path, kind: cand.kind, name: cand.name, publisher: cand.publisher } : null,
    });
  }
  // Always loaded by the host: each placed skill's name and description, plus the bridge's own skill description.
  const contextTokens = items.reduce((n, i) => n + i.tokens, 0) + 60;
  if (!profile.stack.length && !profile.areas.length && !profile.hasCode) notes.push('nothing in the project shows what it uses: no capability is chosen (the profile never guesses)');
  return { dir, profile, inventory, bridged, useHook, items, excluded, contextTokens, notes };
}

export interface LockItem extends Omit<BundleItem, 'status' | 'basis'> { approvedBy: string }

/**
 * The lockfile travels with the project (and is meant to be committed), so it never carries this machine's paths: a
 * local source path under the user's home folder is written as `~/…` (no user name, no folder layout above it) and
 * expanded again where the lockfile is reproduced.
 */
const HOME_DIR = () => path.resolve(os.homedir());
export function portablePath(p: string | null): string | null {
  if (!p || !path.isAbsolute(p)) return p;
  const rel = path.relative(HOME_DIR(), path.resolve(p));
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join('/')}` : p;
}
export function localPath(p: string | null): string | null {
  return p && /^~[/\\]/.test(p) ? path.join(HOME_DIR(), ...p.slice(2).split(/[/\\]/)) : p;
}
const portableSource = (s: BundleItem['source']): BundleItem['source'] => (s ? { ...s, externalId: portablePath(s.externalId) ?? s.externalId, path: portablePath(s.path) } : s);
export interface Lockfile { format: 1; generator: string; generatedAt: string; items: LockItem[]; coexistence: string[]; contextTokens: number }

/** Applies a plan: bridge (if not connected), approvals given with --approve, owned skills, lockfile. `origin` is the
 *  surface the request came from; without one it is not the owner's. */
export function applyBootstrap(sys: Sys, deps: Deps, plan: BootstrapPlan, o: { approve?: boolean; now?: Date; origin?: string } = {}): { placed: string[]; skipped: { capabilityId: string; reason: string }[]; lockfile: string; bridged: boolean; withdrawn: string[] } {
  const skipped: { capabilityId: string; reason: string }[] = [];
  const ready: BundleItem[] = [];
  const origin = o.origin ?? 'cli';
  // The project's own files are checked and the bridge written first: a foreign lockfile or an unreadable project file
  // stops the run before anything is approved (D-079).
  checkLockWritable(plan.dir);
  if (!plan.bridged) bridgeInit(sys, plan.dir, { hook: plan.useHook, observe: true });
  for (const i of plan.items) {
    if (i.status === 'approved') ready.push(i);
    else if (o.approve) {
      try {
        // D-077 (review 2, H1): an approval by bootstrap is a person's only at the owner's terminal; from any other
        // shell the policy engine decides, within the owner's autonomy scope, and nothing else is placed.
        if (isOwnerChannel(origin)) {
          approve(sys, deps, i.capabilityId, { by: 'bootstrap --approve' });
          ready.push({ ...i, status: 'approved', basis: 'approved with bootstrap --approve' });
        } else {
          const d = applyAutonomy(sys, deps, i.capabilityId, { origin });
          if (!d.acted && !d.alreadyApproved) throw new Error(`not authorized by policy: ${d.decision} (${d.reasons.join('; ')})`);
          ready.push({ ...i, status: 'approved', basis: 'authorized by policy' });
        }
      } catch (e) {
        skipped.push({ capabilityId: i.capabilityId, reason: (e as Error).message });
      }
    } else skipped.push({ capabilityId: i.capabilityId, reason: i.basis });
  }
  const withdrawn = removeWithdrawnPlaced(sys, plan.dir);
  // Skills already placed and unchanged are left alone (a repeat run writes nothing).
  const already = new Set(placedSkills(plan.dir, sys.home).filter((p) => p.state === 'ok').map((p) => p.capabilityId));
  const m = materializeSelection(sys, plan.dir, ready.map((i) => i.capabilityId).filter((id) => !already.has(id)), o.now ?? new Date(), 'profile');
  skipped.push(...m.skipped);
  const placedIds = new Set([...m.placed.map((p) => p.capabilityId), ...ready.map((i) => i.capabilityId).filter((id) => already.has(id))]);
  const lock: Lockfile = {
    format: 1, generator: `${PRODUCT.bin} bootstrap`, generatedAt: (o.now ?? new Date()).toISOString(),
    items: ready.filter((i) => placedIds.has(i.capabilityId)).map(({ status: _s, basis, ...rest }) => ({ ...rest, source: portableSource(rest.source), approvedBy: basis })),
    coexistence: plan.notes.filter((n) => /Ruflo/.test(n)), contextTokens: plan.contextTokens,
  };
  const file = writeLock(plan.dir, lock);
  emit(sys.db, 'bootstrap.applied', plan.dir, { items: lock.items.length, skipped: skipped.length, origin }, 'bootstrap');
  return { placed: lock.items.map((i) => i.capabilityId), skipped, lockfile: file, bridged: true, withdrawn };
}

function checkLockWritable(dir: string) {
  const file = path.join(dir, LOCKFILE);
  const rec = readJson(path.join(dir, RECORD));
  if (fs.existsSync(file) && (!rec || sha(fs.readFileSync(file, 'utf8')) !== rec.lockSha)) throw new Error(`${file} exists and was not written by ${PRODUCT.bin} bootstrap (or was edited since); nothing was changed`);
}
function writeLock(dir: string, lock: Lockfile): string {
  checkLockWritable(dir);
  const file = path.join(dir, LOCKFILE);
  const text = `${JSON.stringify(lock, null, 2)}\n`;
  // A repeat run with the same result leaves the lockfile byte-identical (no new timestamp).
  const prev = fs.existsSync(file) ? readJson(file) : null;
  const same = (l: any) => JSON.stringify([l?.items, l?.coexistence, l?.contextTokens]);
  if (prev && same(prev) === same(lock)) return file;
  fs.writeFileSync(file, text);
  fs.writeFileSync(path.join(dir, RECORD), `${JSON.stringify({ lockSha: sha(text), at: lock.generatedAt }, null, 2)}\n`);
  return file;
}

/** Undoes a bootstrap: lockfile and record (if unchanged), then the bridge and its skills (each only if unchanged). */
export function rollbackBootstrap(sys: Sys, projectDir: string): { removed: string[]; kept: string[] } {
  const dir = path.resolve(projectDir);
  const removed: string[] = [];
  const kept: string[] = [];
  const rec = readJson(path.join(dir, RECORD));
  const file = path.join(dir, LOCKFILE);
  if (rec && fs.existsSync(file)) {
    if (sha(fs.readFileSync(file, 'utf8')) === rec.lockSha) {
      fs.rmSync(file);
      removed.push(file);
    } else kept.push(`${file} (edited after bootstrap)`);
  }
  if (rec) {
    fs.rmSync(path.join(dir, RECORD));
    removed.push(path.join(dir, RECORD));
  }
  if (bridgeStatus(dir, sys.home).connected) {
    const r = bridgeRemove(sys, dir);
    removed.push(...r.removed);
    kept.push(...r.kept);
  }
  emit(sys.db, 'bootstrap.rolled-back', dir, { removed: removed.length, kept: kept.length }, 'bootstrap');
  return { removed, kept };
}

/**
 * Reproduces a lockfile in this home: every item must exist at the locked content hash. A missing one is acquired from
 * its source at its pinned ref (quarantine, audit, registration as usual); content that differs from the lock is
 * refused. Approval follows the policy (standing grant) or --approve, as for any bootstrap. The file comes from someone
 * else: what it says about approval or publisher is returned as a claim and never stands for a decision made here, and
 * it cannot name a folder of this machine as a host install (that would be indexed as one later; D-079).
 */
export async function bootstrapFromLock(sys: Sys, deps: Deps, projectDir: string, lockPath: string, o: { approve?: boolean; now?: Date; origin?: string } = {}) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as Lockfile;
  if (lock.format !== 1 || !Array.isArray(lock.items)) throw new Error(`${lockPath} is not a ${PRODUCT.bin} lockfile`);
  const dir = path.resolve(projectDir);
  checkLockWritable(dir);
  const problems: string[] = [];
  const claims: { capabilityId: string; approvedBy: string }[] = [];
  const items: BundleItem[] = [];
  for (const it of lock.items) {
    let cap = getCapability(sys, it.capabilityId);
    if ((!cap || cap.contentHash !== it.contentHash) && it.source) {
      if (it.source.sourceId === 'local-claude') {
        problems.push(`${it.capabilityId}: the lockfile points at a host install (${it.source.externalId}) that is not in this registry with the locked content; a lockfile cannot add one`);
        continue;
      }
      const real = deps.connectors.list().find((c) => c.id === it.source!.sourceId);
      if (!real) {
        problems.push(`${it.capabilityId}: source ${it.source.sourceId} is not registered here`);
        continue;
      }
      const s = { ...it.source, externalId: localPath(it.source.externalId) ?? it.source.externalId, path: localPath(it.source.path) };
      const draft: CandidateDraft = { externalId: s.externalId, kind: s.kind as any, name: s.name, description: '', repo: s.repo ?? undefined, ref: s.ref ?? undefined, path: s.path ?? undefined, publisher: s.publisher ?? undefined };
      const pinned: DiscoveryConnector = { ...real, search: async () => ({ drafts: [draft], notes: ['one item from a lockfile'] }) };
      const reg = new ConnectorRegistry().register(pinned);
      syncSources(sys, reg);
      const r = await scan(sys, pinned, { mode: 'need', query: s.externalId, origin: 'bootstrap --from-lock', force: true });
      const candId = r.candidateIds[0];
      if (!candId) {
        problems.push(`${it.capabilityId}: could not register it from ${s.sourceId} (${r.error ?? r.notes.join('; ')})`);
        continue;
      }
      await evaluateCandidate(sys, { ...deps, connectors: reg }, candId, { ref: s.ref ?? undefined });
      cap = getCapability(sys, getCandidate(sys, candId)?.capabilityId ?? it.capabilityId);
    }
    if (!cap) {
      problems.push(`${it.capabilityId}: not in this registry and no source recorded`);
      continue;
    }
    if (cap.contentHash !== it.contentHash) {
      problems.push(`${it.capabilityId}: content ${String(cap.contentHash).slice(0, 12)} differs from the locked ${String(it.contentHash).slice(0, 12)}; refused`);
      continue;
    }
    claims.push({ capabilityId: cap.id, approvedBy: String(it.approvedBy ?? '') });
    const { approvedBy: _claim, ...rest } = it;
    items.push({ ...rest, capabilityId: cap.id, name: cap.name, publisher: cap.record.publisher, status: cap.status === 'approved' ? 'approved' : 'needs-approval', basis: cap.status === 'approved' ? 'approved' : 'needs approval (--approve)' });
  }
  const plan: BootstrapPlan = { dir, profile: profileProject(dir), inventory: projectInventory(dir), bridged: !!bridgeStatus(dir, sys.home).connected, useHook: !lock.coexistence.some((n) => /owns the prompt hook/.test(n)), items, excluded: [], contextTokens: lock.contextTokens, notes: lock.coexistence };
  const res = applyBootstrap(sys, deps, plan, o);
  return { ...res, problems, claims };
}
