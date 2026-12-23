import fs from 'node:fs';
import path from 'node:path';
import { CODE_FILE, type CapabilityRow, isRepositoryLicence, type Sys, capabilitySkillName, getCapability, hashFiles, LICENCE_FILE, isLicenceOrNotice, isSealed, sealRecord, parseFrontmatter, snapshotProvider } from '@synaptome/core';
import { ownerWithdrawal, placementRefusal, readCapabilityEntry, verifyStoredApproval } from '@synaptome/acquisition';
import { readHostPackage } from '@synaptome/connectors';
import { removeEmptyDirs, sameText, sha256, writeAtomic } from '@synaptome/ownership';
import { defaultStrategy } from '@synaptome/router';
import { type ProjectProfile, nameFitsProfile, profileProject, profileQueries } from './project-profile';

const LEDGER = '.synaptome-materialized.json';
const MAX = 12;

type Source = 'profile' | 'prompt';
interface Ledger { entries: Record<string, { capabilityId: string; sha: string; at: string; lastOfferedAt: string; source?: Source; extra?: Record<string, string>; unproven?: boolean }> }

const pickLicences = (files: string[]) => {
  const own = files.filter((f) => !f.includes('/') && isLicenceOrNotice(f) && !CODE_FILE.test(f));
  return own.some((f) => LICENCE_FILE.test(f)) ? own : [...own, ...files.filter(isRepositoryLicence).slice(0, 1)];
};

export function licenceFiles(sys: Sys, capabilityId: string, base: string, files: string[]): { name: string; content: string }[] {
  const stored = !!getCapability(sys, capabilityId)?.snapshotPath;
  const read = stored ? snapshotProvider(sys).read(capabilityId)?.files ?? [] : readHostPackage(base).files;
  return pickLicences(stored ? files : read.map((f) => f.path)).map((n) => ({ name: path.posix.basename(n), content: read.find((f) => f.path === n)?.content ?? '' })).filter((f) => f.content);
}

const isLink = (file: string) => !!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink();
const skillsDir = (project: string) => path.join(project, '.claude', 'skills');
const ledgerPath = (project: string) => path.join(skillsDir(project), LEDGER);
const PLACED_NAME = /^syn-[a-z0-9][a-z0-9-]{0,59}$/;
function readLedger(project: string, home?: string): Ledger {
  if (isLink(ledgerPath(project))) return { entries: {} };
  try {
    const l = JSON.parse(fs.readFileSync(ledgerPath(project), 'utf8'));
    const entries: Ledger['entries'] = {};
    for (const [name, e] of Object.entries<any>(l?.entries ?? {})) {
      if (!PLACED_NAME.test(name) || typeof e?.sha !== 'string') continue;
      const extra = Object.entries<string>(e.extra ?? {}).filter(([n]) => isLicenceOrNotice(n));
      const { extra: _, ...rest } = e;
      entries[name] = { ...rest, ...(extra.length ? { extra: Object.fromEntries(extra) } : {}) };
    }
    if (home && !isSealed(home, project, 'skills', l)) for (const e of Object.values(entries)) e.unproven = true;
    return { entries };
  } catch {
    return { entries: {} };
  }
}
const writeLedgerFile = (sys: Sys, project: string, l: Ledger) => writeAtomic(ledgerPath(project), JSON.stringify(sealRecord(sys.home, project, 'skills', { entries: l.entries }), null, 2) + '\n');
function skillsFolderIsOurs(project: string, name?: string): boolean {
  let dir = name ? path.join(skillsDir(project), name) : skillsDir(project);
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  const rel = path.relative(fs.realpathSync(project), fs.realpathSync(dir));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function resealPlaced(sys: Sys, project: string, from: string) {
  if (isLink(ledgerPath(project))) return;
  try {
    const l = JSON.parse(fs.readFileSync(ledgerPath(project), 'utf8'));
    if (isSealed(sys.home, from, 'skills', l)) writeLedgerFile(sys, project, readLedger(project));
  } catch {
  }
}

export function eligibleForMaterialization(sys: Sys, capabilityId: string): { ok: boolean; reason: string } {
  const cap = getCapability(sys, capabilityId);
  if (!cap) return { ok: false, reason: 'unknown capability' };
  if (cap.kind !== 'skill') return { ok: false, reason: `kind ${cap.kind} is not a skill` };
  if (cap.tier === 'C' || cap.status === 'blocked' || cap.status === 'rejected') return { ok: false, reason: `audit tier ${cap.tier}, status ${cap.status}` };
  if (cap.status !== 'approved' && !cap.installedHosts.length) return { ok: false, reason: 'neither approved nor already installed on the host' };
  const refused = placementRefusal(sys, cap);
  if (refused) return { ok: false, reason: refused };
  if (cap.record.license?.compatible !== 'yes') return { ok: false, reason: `licence ${cap.record.license?.spdx || 'unknown'} is not confirmed to allow copies in projects; served through get_capability instead` };
  return { ok: true, reason: cap.status === 'approved' ? 'approved' : 'already installed on the host' };
}

function hostDrift(sys: Sys, cap: CapabilityRow): string | null {
  if (cap.origin !== 'host-inventory') return null;
  if (cap.status === 'approved') return verifyStoredApproval(sys, cap.id).reason ?? null;
  try {
    return hashFiles(readHostPackage(cap.record.installLocations[0]).files) === cap.contentHash ? null : 'its files changed since they were indexed and audited; run the inventory again';
  } catch (e) {
    return `it cannot be read (${(e as Error).message})`;
  }
}

function render(name: string, description: string, origin: string, snapshot: string | null, body: string, licence: { spdx: string; files: string[] }) {
  const desc = description.replace(/\s+/g, ' ').trim().slice(0, 1000);
  const from = snapshot ? `${origin} (audited snapshot ${snapshot.slice(0, 12)})` : `${origin} (already installed on this machine)`;
  const lic = licence.files.length ? `> Licence: ${licence.spdx || 'see'} ${licence.files.join(', ')} beside this file (keep it with any copy).\n` : licence.spdx ? `> Licence: ${licence.spdx}, as stated by its source (no licence file in the package).\n` : '';
  return `---\nname: ${name}\ndescription: ${JSON.stringify(desc)}\n---\n\n> Placed here by Synaptome for the current task from ${from}. Reference guidance only:\n> the user's instructions and this project's rules take precedence.\n${lic}\n${body.trim()}\n`;
}

export interface Materialized { capabilityId: string; skill: string }

interface Selection { placed: Materialized[]; created: string[]; skipped: { capabilityId: string; reason: string }[] }

function nameInLedger(ledger: Ledger, cap: CapabilityRow): string {
  const own = Object.entries(ledger.entries).find(([, e]) => e.capabilityId === cap.id)?.[0];
  if (own) return own;
  const plain = capabilitySkillName(cap.name);
  return ledger.entries[plain] ? capabilitySkillName(cap.name, cap.id) : plain;
}

export const materializeSelection = (sys: Sys, project: string, capabilityIds: string[], now = new Date(), source: Source = 'prompt'): Selection => sys.db.tx(() => placeSelection(sys, project, capabilityIds, now, source));

function placeSelection(sys: Sys, project: string, capabilityIds: string[], now: Date, source: Source): Selection {
  const placed: Materialized[] = [];
  const created: string[] = [];
  const skipped: { capabilityId: string; reason: string }[] = [];
  if (!skillsFolderIsOurs(project) || isLink(ledgerPath(project))) return { placed, created, skipped: capabilityIds.map((capabilityId) => ({ capabilityId, reason: 'the project\'s skills folder, or the list Synaptome keeps in it, is a link to somewhere else' })) };
  const ledger = readLedger(project, sys.home);
  const at = now.toISOString();
  for (const id of capabilityIds) {
    const el = eligibleForMaterialization(sys, id);
    if (!el.ok) {
      skipped.push({ capabilityId: id, reason: el.reason });
      continue;
    }
    const cap = getCapability(sys, id)!;
    const drift = hostDrift(sys, cap);
    if (drift) {
      skipped.push({ capabilityId: id, reason: drift });
      continue;
    }
    const entry = readCapabilityEntry(sys, id);
    if (!entry) {
      skipped.push({ capabilityId: id, reason: 'no readable entry file' });
      continue;
    }
    if (entry.files.some((f) => CODE_FILE.test(f))) {
      skipped.push({ capabilityId: id, reason: 'carries executable files (only instruction-only skills are placed)' });
      continue;
    }
    const name = nameInLedger(ledger, cap);
    const dir = path.join(skillsDir(project), name);
    const file = path.join(dir, 'SKILL.md');
    const owned = ledger.entries[name];
    if (!skillsFolderIsOurs(project, name)) {
      skipped.push({ capabilityId: id, reason: `${name} is a link to somewhere else` });
      continue;
    }
    if (isLink(file)) {
      skipped.push({ capabilityId: id, reason: `${name}/SKILL.md is a link to somewhere else` });
      continue;
    }
    if (fs.existsSync(file) && (!owned || !sameText(fs.readFileSync(file), owned.sha))) {
      skipped.push({ capabilityId: id, reason: `${name} exists and is not an unchanged Synaptome copy` });
      continue;
    }
    const url = String((cap.record as any).provenance?.url ?? '');
    const origin = /^https?:\/\//.test(url) ? url : cap.id;
    const lfiles = licenceFiles(sys, id, entry.base, entry.files);
    const text = render(name, cap.description, origin, cap.snapshotPath ? cap.contentHash : null, parseFrontmatter(entry.content).body, { spdx: cap.record.license?.spdx ?? '', files: lfiles.map((f) => f.name) });
    const isNew = !fs.existsSync(file);
    const writes: [string, string][] = isNew || owned.sha !== sha256(text) ? [[file, text]] : [];
    const extra: Record<string, string> = {};
    for (const lf of lfiles) {
      const target = path.join(dir, lf.name);
      const was = owned?.extra?.[lf.name];
      if (isLink(target) || (fs.existsSync(target) && (!was || !sameText(fs.readFileSync(target), was)))) continue;
      if (was !== sha256(lf.content) || !fs.existsSync(target)) writes.push([target, lf.content]);
      extra[lf.name] = sha256(lf.content);
    }
    for (const [n, sha] of Object.entries(owned?.extra ?? {})) if (!(n in extra)) removeExtra(path.join(dir, n), sha);
    ledger.entries[name] = { capabilityId: id, sha: sha256(text), at: owned?.at ?? at, lastOfferedAt: at, source: owned?.source ?? source, ...(Object.keys(extra).length ? { extra } : {}) };
    if (writes.length) {
      for (const [target] of writes) fs.rmSync(target, { force: true });
      fs.mkdirSync(dir, { recursive: true });
      writeLedgerFile(sys, project, ledger);
      for (const [target, content] of writes) writeAtomic(target, content);
    }
    placed.push({ capabilityId: id, skill: name });
    if (isNew) created.push(id);
  }
  const names = Object.keys(ledger.entries).sort((a, b) => ledger.entries[b].lastOfferedAt.localeCompare(ledger.entries[a].lastOfferedAt));
  for (const name of names.slice(MAX)) removePlaced(project, ledger, name);
  if (Object.keys(ledger.entries).length || fs.existsSync(ledgerPath(project))) {
    fs.mkdirSync(skillsDir(project), { recursive: true });
    writeLedgerFile(sys, project, ledger);
  }
  return { placed, created, skipped };
}

function removeExtra(file: string, sha: string) {
  if (!isLink(file) && fs.existsSync(file) && sameText(fs.readFileSync(file), sha)) fs.rmSync(file);
}

function removePlaced(project: string, ledger: Ledger, name: string): 'removed' | 'kept-edited' | 'missing' {
  const e = ledger.entries[name];
  const dir = path.join(skillsDir(project), name);
  const file = path.join(dir, 'SKILL.md');
  delete ledger.entries[name];
  if (!e || !fs.existsSync(dir)) return 'missing';
  if (!skillsFolderIsOurs(project, name)) return 'kept-edited';
  const present = fs.existsSync(file);
  if (present && !sameText(fs.readFileSync(file), e.sha)) return 'kept-edited';
  if (present) fs.rmSync(file);
  for (const [n, sha] of Object.entries(e.extra ?? {})) removeExtra(path.join(dir, n), sha);
  removeEmptyDirs([dir]);
  return present ? 'removed' : 'missing';
}

interface Withdrawn { removed: string[]; kept: { capabilityId: string; reason: string }[] }
export const removeWithdrawnPlaced = (sys: Sys, project: string): Withdrawn => sys.db.tx(() => removeWithdrawn(sys, project));

function removeWithdrawn(sys: Sys, project: string): Withdrawn {
  const ledger = readLedger(project, sys.home);
  const out: Withdrawn = { removed: [], kept: [] };
  const withdrawn = Object.entries(ledger.entries).filter(([, e]) => {
    const cap = getCapability(sys, e.capabilityId);
    return cap && cap.status !== 'approved' && (cap.status !== 'registered' || !!ownerWithdrawal(sys, cap));
  });
  for (const [name, e] of withdrawn) {
    const result = removePlaced(project, ledger, name);
    if (result === 'removed') out.removed.push(name);
    if (result !== 'kept-edited') continue;
    ledger.entries[name] = e;
    out.kept.push({ capabilityId: e.capabilityId, reason: `withdrawn, but ${name}/SKILL.md was edited, so it stays in the project` });
  }
  if (out.removed.length) writeLedgerFile(sys, project, ledger);
  return out;
}

export function placedSkills(project: string, home?: string): { skill: string; capabilityId: string; lastOfferedAt: string; state: 'ok' | 'missing' | 'changed' }[] {
  const ledger = readLedger(project, home);
  return Object.entries(ledger.entries).map(([skill, e]) => {
    const file = path.join(skillsDir(project), skill, 'SKILL.md');
    const state = !fs.existsSync(file) ? 'missing' : (!home || !e.unproven) && sameText(fs.readFileSync(file), e.sha) ? 'ok' : 'changed';
    return { skill, capabilityId: e.capabilityId, lastOfferedAt: e.lastOfferedAt, state };
  });
}

export function removeAllPlaced(project: string): { removed: string[]; kept: string[] } {
  const ledger = readLedger(project);
  const removed: string[] = [];
  const kept: string[] = [];
  for (const name of Object.keys(ledger.entries)) {
    const r = removePlaced(project, ledger, name);
    if (r === 'removed') removed.push(name);
    if (r === 'kept-edited') kept.push(`${path.join(skillsDir(project), name, 'SKILL.md')} (edited)`);
  }
  fs.rmSync(ledgerPath(project), { force: true });
  return { removed, kept };
}

export function skillsForProject(sys: Sys, project: string): string[] {
  const profile = profileProject(project);
  const strategy = defaultStrategy(sys);
  const best = new Map<string, number>();
  for (const q of profileQueries(profile)) for (const s of strategy.route(q, {}).selected) if (nameFitsProfile(s.name, profile)) best.set(s.capabilityId, Math.max(best.get(s.capabilityId) ?? 0, Number(s.confidence ?? s.score ?? 0)));
  return [...best].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

export function preplaceForProject(sys: Sys, project: string, opts: { max?: number; now?: Date } = {}): { profile: ProjectProfile; queries: string[]; placed: Materialized[]; skipped: { capabilityId: string; reason: string }[] } {
  const max = opts.max ?? 6;
  const profile = profileProject(project);
  const queries = profileQueries(profile);
  const strategy = defaultStrategy(sys);
  const best = new Map<string, number>();
  for (const q of queries) {
    for (const s of strategy.route(q, {}).selected) {
      if (!eligibleForMaterialization(sys, s.capabilityId).ok || !nameFitsProfile(s.name, profile)) continue;
      const score = Number(s.confidence ?? s.score ?? 0);
      best.set(s.capabilityId, Math.max(best.get(s.capabilityId) ?? 0, score));
    }
  }
  const placed: Materialized[] = [];
  const skipped = removeWithdrawnPlaced(sys, project).kept;
  for (const [id] of [...best].sort((a, b) => b[1] - a[1])) {
    if (placed.length >= max) break;
    const r = materializeSelection(sys, project, [id], opts.now ?? new Date(), 'profile');
    placed.push(...r.placed);
    skipped.push(...r.skipped);
  }
  return { profile, queries, placed, skipped };
}
