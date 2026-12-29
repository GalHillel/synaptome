import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Deps, applyAutonomy, approve, evaluateCandidate, grantCovering } from '@synaptome/acquisition';
import { type CandidateDraft, type DiscoveryConnector, PRODUCT, type Sys, comparablePath, emit, isOwnerChannel, estimateTokens, getCandidate, getCapability, listCapabilities } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { type HookEntry, foreignOrchestrators, foreignPromptTools, hooksFrom, mcpFrom } from '@synaptome/host-doctor';
import { jsonText, readJsonStrict, sha256, writeAtomic } from '@synaptome/ownership';
import { defaultStrategy } from '@synaptome/router';
import { bridgeInit, bridgeRemove, bridgeStatus, hooksOfHost } from './commands/bridge';
import { CliError, EXIT } from './ctx';
import { eligibleForMaterialization, materializeSelection, placedSkills, removeWithdrawnPlaced } from './materialize';
import { readJsonFile } from './json-file';
import { type ProjectProfile, nameFitsProfile, profileProject, profileQueries } from './project-profile';

export const LOCKFILE = 'synaptome.lock.json';
const RECORD = '.synaptome-bootstrap.json';
const sha = (text: string) => sha256(text.replace(/\r\n/g, '\n'));

export interface ProjectInventory {
  skills: string[];
  mcpServers: string[];
  promptTools: string[];
  statusLine: string | null;
  orchestrators: string[];
  evidence: string[];
}

const readJson = (p: string): any => {
  try {
    return readJsonStrict(p);
  } catch {
    return null;
  }
};

export function projectInventory(dir: string): ProjectInventory {
  const inv: ProjectInventory = { skills: [], mcpServers: [], promptTools: [], statusLine: null, orchestrators: [], evidence: [] };
  const skillsDir = path.join(dir, '.claude', 'skills');
  if (fs.existsSync(skillsDir)) for (const e of fs.readdirSync(skillsDir, { withFileTypes: true })) if (e.isDirectory()) inv.skills.push(e.name);
  const mcp = readJson(path.join(dir, '.mcp.json'));
  inv.mcpServers = Object.keys(mcp?.mcpServers ?? {});
  const hooks: HookEntry[] = [];
  for (const f of ['settings.json', 'settings.local.json']) {
    const s = readJson(path.join(dir, '.claude', f));
    hooks.push(...hooksFrom(s, f === 'settings.json' ? 'project' : 'local', f, true));
    if (s?.statusLine) inv.statusLine = typeof s.statusLine === 'string' ? s.statusLine : String(s.statusLine.command ?? 'set');
  }
  const found = foreignOrchestrators(hooks, mcpFrom(mcp?.mcpServers, 'project', '.mcp.json', true));
  inv.promptTools = foreignPromptTools(hooks);
  inv.orchestrators = found.map((o) => o.name);
  inv.evidence.push(...found.map((o) => `${o.name}: ${o.evidence.join(', ')}`));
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
  coexistence: string[];
}

const ownedBy = (inventory: ProjectInventory) => `${inventory.orchestrators.join(', ')} owns the prompt hook: ${PRODUCT.name} connects with observer hooks only, so there is no second router`;

const isConnected = (sys: Sys, dir: string) => bridgeStatus(dir, sys.home).connected || !!hooksOfHost(sys.home, dir);

export function planBootstrap(sys: Sys, projectDir: string, o: { max?: number } = {}): BootstrapPlan {
  const dir = path.resolve(projectDir);
  const max = o.max ?? 6;
  const profile = profileProject(dir);
  const inventory = projectInventory(dir);
  const bridged = isConnected(sys, dir);
  const notes: string[] = [];
  const useHook = !inventory.orchestrators.length;
  const coexistence = !useHook ? [ownedBy(inventory)]
    : inventory.promptTools.length ? [`${inventory.promptTools.join(', ')} also acts on every prompt: ${PRODUCT.name} adds its own hook next to it`] : [];
  notes.push(...coexistence);
  const excluded: { name: string; reason: string }[] = [];
  const items: BundleItem[] = [];
  const chosen = new Set<string>();
  const own = new Set(placedSkills(dir).map((p) => p.capabilityId));
  const strategy = defaultStrategy(sys);
  const categories = [...new Set([...profile.stack, ...profile.areas])].map((t) => ({ name: t, ids: listCapabilities(sys, { q: t, limit: 10 } as any).items.map((c) => c.id) }));
  for (const q of profileQueries(profile)) categories.push({ name: q, ids: strategy.route(q, {}).selected.map((s) => s.capabilityId) });
  for (const cat of categories) {
    if (items.length >= max) break;
    const fits: { id: string; status: BundleItem['status']; basis: string }[] = [];
    for (const id of cat.ids) {
      if (chosen.has(id)) continue;
      const cap = getCapability(sys, id);
      if (!cap || !nameFitsProfile(cap.name, profile)) continue;
      if (inventory.skills.some((s) => s.toLowerCase() === cap.name.toLowerCase()) && !own.has(id)) {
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
  const contextTokens = items.reduce((n, i) => n + i.tokens, 0) + 60;
  if (!profile.stack.length && !profile.areas.length && !profile.hasCode) notes.push('nothing in the project shows what it uses: no capability is chosen (the profile never guesses)');
  return { dir, profile, inventory, bridged, useHook, items, excluded, contextTokens, notes, coexistence };
}

export interface LockItem extends Omit<BundleItem, 'status' | 'basis'> { approvedBy: string }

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

export function applyBootstrap(sys: Sys, deps: Deps, plan: BootstrapPlan, o: { approve?: boolean; now?: Date; origin?: string; reproduces?: string } = {}): { placed: string[]; skipped: { capabilityId: string; reason: string }[]; lockfile: string; bridged: boolean; withdrawn: string[] } {
  const skipped: { capabilityId: string; reason: string }[] = [];
  const ready: BundleItem[] = [];
  const origin = o.origin ?? 'cli';
  checkLockWritable(plan.dir, o.reproduces);
  if (!plan.bridged) bridgeInit(sys, plan.dir, { hook: plan.useHook, observe: true });
  for (const i of plan.items) {
    if (i.status === 'approved') ready.push(i);
    else if (o.approve) {
      try {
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
  const { removed: withdrawn, kept } = removeWithdrawnPlaced(sys, plan.dir);
  skipped.push(...kept);
  const already = new Set(placedSkills(plan.dir, sys.home).filter((p) => p.state === 'ok').map((p) => p.capabilityId));
  const m = materializeSelection(sys, plan.dir, ready.map((i) => i.capabilityId).filter((id) => !already.has(id)), o.now ?? new Date(), 'profile');
  skipped.push(...m.skipped);
  const placedIds = new Set([...m.placed.map((p) => p.capabilityId), ...ready.map((i) => i.capabilityId).filter((id) => already.has(id))]);
  const lock: Lockfile = {
    format: 1, generator: `${PRODUCT.bin} bootstrap`, generatedAt: (o.now ?? new Date()).toISOString(),
    items: ready.filter((i) => placedIds.has(i.capabilityId)).map(({ status: _s, basis, ...rest }) => ({ ...rest, source: portableSource(rest.source), approvedBy: basis })),
    coexistence: plan.coexistence, contextTokens: plan.contextTokens,
  };
  const file = writeLock(plan.dir, lock, o.reproduces);
  emit(sys.db, 'bootstrap.applied', plan.dir, { items: lock.items.length, skipped: skipped.length, origin }, 'bootstrap');
  return { placed: lock.items.map((i) => i.capabilityId), skipped, lockfile: file, bridged: true, withdrawn };
}

const wroteLock = (rec: any, now: string) => now === rec?.lockSha || (typeof rec?.replaces === 'string' && now === rec.replaces);

function checkLockWritable(dir: string, reproduces?: string) {
  const file = path.join(dir, LOCKFILE);
  const rec = readJson(path.join(dir, RECORD));
  const now = fs.existsSync(file) ? sha(fs.readFileSync(file, 'utf8')) : null;
  if (now && now !== reproduces && !wroteLock(rec, now)) throw new Error(`${file} exists and was not written by ${PRODUCT.bin} bootstrap (or was edited since); nothing was changed. To set the project up from it: ${PRODUCT.bin} bootstrap --from-lock ${LOCKFILE}`);
}
function writeLock(dir: string, lock: Lockfile, reproduces?: string): string {
  checkLockWritable(dir, reproduces);
  const file = path.join(dir, LOCKFILE);
  const existing = readJson(path.join(dir, RECORD));
  const record = (lockSha: string, created: boolean, replaces?: string) => writeAtomic(path.join(dir, RECORD), jsonText({ lockSha, ...(replaces ? { replaces } : {}), at: lock.generatedAt, ...(created ? {} : { created }) }));
  if (reproduces && fs.existsSync(file) && sha(fs.readFileSync(file, 'utf8')) === reproduces) {
    if (existing?.lockSha !== reproduces) record(reproduces, false);
    return file;
  }
  const text = `${JSON.stringify(lock, null, 2)}\n`;
  const prev = fs.existsSync(file) ? readJson(file) : null;
  const same = (l: any) => JSON.stringify([l?.items, l?.coexistence, l?.contextTokens]);
  if (prev && same(prev) === same(lock)) return file;
  record(sha(text), existing?.created !== false, prev ? sha(fs.readFileSync(file, 'utf8')) : undefined);
  writeAtomic(file, text);
  return file;
}

export function bootstrappedProjects(sys: Sys): string[] {
  const last = new Map<string, { dir: string; type: string }>();
  for (const e of sys.db.all<{ type: string; subject: string }>("SELECT type, subject FROM events WHERE type IN ('bootstrap.applied','bootstrap.rolled-back') ORDER BY id")) last.set(comparablePath(e.subject), { dir: e.subject, type: e.type });
  return [...last.values()].filter(({ dir, type }) => type === 'bootstrap.applied' && fs.existsSync(path.join(dir, RECORD))).map(({ dir }) => dir);
}

export function rollbackBootstrap(sys: Sys, projectDir: string): { removed: string[]; kept: string[] } {
  const dir = path.resolve(projectDir);
  const removed: string[] = [];
  const kept: string[] = [];
  const rec = readJson(path.join(dir, RECORD));
  const file = path.join(dir, LOCKFILE);
  if (rec && fs.existsSync(file)) {
    if (rec.created === false) kept.push(`${file} (it was in the project before bootstrap)`);
    else if (wroteLock(rec, sha(fs.readFileSync(file, 'utf8')))) {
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

function readLock(file: string): Lockfile {
  const l = readJsonFile(file, 'object');
  const text = (v: unknown) => typeof v === 'string';
  const item = (i: any) => i && text(i.capabilityId) && (i.contentHash == null || text(i.contentHash)) && (i.source == null || (text(i.source.sourceId) && text(i.source.externalId)));
  if (l.format !== 1 || !Array.isArray(l.items) || !l.items.every(item)) throw new CliError(`${file} is not a ${PRODUCT.bin} lockfile`, EXIT.usage, l.format > 1 ? `it was written by a newer version of ${PRODUCT.name}` : undefined);
  return { ...l, coexistence: Array.isArray(l.coexistence) ? l.coexistence.filter(text) : [], contextTokens: Number(l.contextTokens) || 0 };
}

export async function bootstrapFromLock(sys: Sys, deps: Deps, projectDir: string, lockPath: string, o: { approve?: boolean; now?: Date; origin?: string } = {}) {
  const lock = readLock(lockPath);
  const reproduces = sha(fs.readFileSync(lockPath, 'utf8'));
  const dir = path.resolve(projectDir);
  checkLockWritable(dir, reproduces);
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
  const inventory = projectInventory(dir);
  const taken = lock.coexistence.some((n) => /owns the prompt hook/.test(n));
  const notes = inventory.orchestrators.length && !taken ? [...lock.coexistence, ownedBy(inventory)] : lock.coexistence;
  const plan: BootstrapPlan = { dir, profile: profileProject(dir), inventory, bridged: isConnected(sys, dir), useHook: !taken && !inventory.orchestrators.length, items, excluded: [], contextTokens: lock.contextTokens, notes, coexistence: lock.coexistence };
  const res = applyBootstrap(sys, deps, plan, { ...o, reproduces });
  return { ok: !problems.length && !res.skipped.length, ...res, problems, claims, notes };
}
