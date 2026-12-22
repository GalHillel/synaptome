import fs from 'node:fs';
import path from 'node:path';
import { type CapabilityRow, type Sys, getCapability, hashFiles, isSealed, sealRecord, parseFrontmatter, snapshotProvider } from '@synaptome/core';
import { ownerWithdrawal, placementRefusal, readCapabilityEntry, verifyHostApproval } from '@synaptome/acquisition';
import { readHostPackage } from '@synaptome/connectors';
import { removeEmptyDirs, sha256, writeAtomic } from '@synaptome/ownership';
import { defaultStrategy } from '@synaptome/router';
import { type ProjectProfile, nameFitsProfile, profileProject, profileQueries } from './project-profile';

/**
 * Task-scoped native skills (plan NG, M2, arm C). On a routed prompt in a project that opted in
 * (`bridge init --materialize`), each selected capability is written as a project skill
 * (`.claude/skills/syn-<name>/SKILL.md`), where Claude Code already looks for skills, so loading it needs only the
 * host's own Skill tool. Rules:
 *  - only capabilities the user has already accepted: approved, or already installed on the host; never audit tier C;
 *    never one that carries executable files (instruction-only content);
 *  - the frontmatter is rewritten to name and description only (a skill cannot grant itself tools or hooks); the body
 *    is the audited snapshot, unchanged, under a header naming its origin;
 *  - every written file is recorded with its hash in `.claude/skills/.synaptome-materialized.json`; at most 12 at a
 *    time (least recently offered removed first); removal takes away only files that still match.
 */

const LEDGER = '.synaptome-materialized.json';
const MAX = 12;
export const EXECUTABLE = /\.(sh|bash|ps1|bat|cmd|exe|dll|so|dylib|js|mjs|cjs|ts|py|rb|pl|php|jar)$/i;

type Source = 'profile' | 'prompt';
interface Ledger { entries: Record<string, { capabilityId: string; sha: string; at: string; lastOfferedAt: string; source?: Source; /** Licence and notice files placed beside SKILL.md (name → sha). */ extra?: Record<string, string> }> }

/** Root-level licence and notice files: they travel with every copy (MIT, BSD and Apache require it; M12, D-064). */
const LICENCE_FILE = /^(LICEN[CS]E|COPYING|NOTICE)(\.(md|txt))?$/i;
function licenceFiles(sys: Sys, capabilityId: string, base: string, files: string[]): { name: string; content: string }[] {
  const names = files.filter((f) => !f.includes('/') && LICENCE_FILE.test(f));
  if (!names.length) return [];
  const cap = getCapability(sys, capabilityId);
  if (cap?.snapshotPath) {
    const pkg = snapshotProvider(sys).read(capabilityId);
    return names.map((n) => ({ name: n, content: pkg?.files.find((f) => f.path === n)?.content ?? '' })).filter((f) => f.content);
  }
  return names.filter((n) => fs.existsSync(path.join(base, n))).map((n) => ({ name: n, content: fs.readFileSync(path.join(base, n), 'utf8') }));
}

const skillsDir = (project: string) => path.join(project, '.claude', 'skills');
const ledgerPath = (project: string) => path.join(skillsDir(project), LEDGER);
const PLACED_NAME = /^syn-[a-z0-9][a-z0-9-]{0,59}$/;
/**
 * The ledger lies in the project, so a cloned repository can bring one of its own. Only names Synaptome could have
 * written are read from it (never a path), and `sealed` says whether this home wrote it for this folder.
 */
function readLedger(project: string, home?: string): Ledger & { sealed: boolean } {
  try {
    const l = JSON.parse(fs.readFileSync(ledgerPath(project), 'utf8'));
    const entries: Ledger['entries'] = {};
    for (const [name, e] of Object.entries<any>(l?.entries ?? {})) {
      if (!PLACED_NAME.test(name) || typeof e?.sha !== 'string') continue;
      const extra = Object.entries<string>(e.extra ?? {}).filter(([n]) => LICENCE_FILE.test(n));
      const { extra: _, ...rest } = e;
      entries[name] = { ...rest, ...(extra.length ? { extra: Object.fromEntries(extra) } : {}) };
    }
    return { entries, sealed: !!home && isSealed(home, project, 'skills', l) };
  } catch {
    return { entries: {}, sealed: false };
  }
}
const writeLedgerFile = (sys: Sys, project: string, l: Ledger) => writeAtomic(ledgerPath(project), JSON.stringify(sealRecord(sys.home, project, 'skills', { entries: l.entries }), null, 2) + '\n');
/** The skills folder really is in this project: a linked .claude or skills folder would send writes and removals elsewhere. */
function skillsFolderIsOurs(project: string, name?: string): boolean {
  let dir = name ? path.join(skillsDir(project), name) : skillsDir(project);
  while (!fs.existsSync(dir)) dir = path.dirname(dir);
  const rel = path.relative(fs.realpathSync(project), fs.realpathSync(dir));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** A valid skill name: lowercase letters, digits and hyphens, at most 64 characters. */
export const skillNameFor = (capabilityName: string) => `syn-${capabilityName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')}`.slice(0, 64);

export function eligibleForMaterialization(sys: Sys, capabilityId: string): { ok: boolean; reason: string } {
  const cap = getCapability(sys, capabilityId);
  if (!cap) return { ok: false, reason: 'unknown capability' };
  if (cap.kind !== 'skill') return { ok: false, reason: `kind ${cap.kind} is not a skill` };
  if (cap.tier === 'C' || cap.status === 'blocked' || cap.status === 'rejected') return { ok: false, reason: `audit tier ${cap.tier}, status ${cap.status}` };
  if (cap.status !== 'approved' && !cap.installedHosts.length) return { ok: false, reason: 'neither approved nor already installed on the host' };
  const refused = placementRefusal(sys, cap);
  if (refused) return { ok: false, reason: refused };
  // Placing a copy in a project is redistribution (projects get committed and shared): third-party text is copied only
  // under a licence confirmed to allow it, with or without a snapshot (D-079). Otherwise it is still served on demand by
  // get_capability (M12, D-064).
  if (cap.record.license?.compatible !== 'yes') return { ok: false, reason: `licence ${cap.record.license?.spdx || 'unknown'} is not confirmed to allow copies in projects; served through get_capability instead` };
  return { ok: true, reason: cap.status === 'approved' ? 'approved' : 'already installed on the host' };
}

/** Why a host install's files are not the ones that were audited (or approved), or null. Reads the host. */
function hostDrift(sys: Sys, cap: CapabilityRow): string | null {
  if (cap.origin !== 'host-inventory') return null;
  if (cap.status === 'approved') return verifyHostApproval(sys, cap.id).reason ?? null;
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

/** Writes the selected capabilities as project skills; returns what is available now and what was skipped, and why. */
export function materializeSelection(sys: Sys, project: string, capabilityIds: string[], now = new Date(), source: Source = 'prompt'): { placed: Materialized[]; skipped: { capabilityId: string; reason: string }[] } {
  const placed: Materialized[] = [];
  const skipped: { capabilityId: string; reason: string }[] = [];
  if (!skillsFolderIsOurs(project)) return { placed, skipped: capabilityIds.map((capabilityId) => ({ capabilityId, reason: 'the project\'s skills folder is a link to somewhere else' })) };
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
    if (entry.files.some((f) => EXECUTABLE.test(f) && !f.startsWith('.upstream/'))) {
      skipped.push({ capabilityId: id, reason: 'carries executable files (only instruction-only skills are placed)' });
      continue;
    }
    const name = skillNameFor(cap.name);
    const dir = path.join(skillsDir(project), name);
    const file = path.join(dir, 'SKILL.md');
    const owned = ledger.entries[name];
    if (!skillsFolderIsOurs(project, name)) {
      skipped.push({ capabilityId: id, reason: `${name} is a link to somewhere else` });
      continue;
    }
    // Never overwrite a skill that is not Synaptome's, or one the user edited after it was placed.
    if (fs.existsSync(file) && (!owned || sha256(fs.readFileSync(file)) !== owned.sha)) {
      skipped.push({ capabilityId: id, reason: `${name} exists and is not an unchanged Synaptome copy` });
      continue;
    }
    // Origin: a public URL when there is one; never a local path (project files may be committed and shared).
    const url = String((cap.record as any).provenance?.url ?? '');
    const origin = /^https?:\/\//.test(url) ? url : cap.id;
    const lfiles = licenceFiles(sys, id, entry.base, entry.files);
    const text = render(name, cap.description, origin, cap.snapshotPath ? cap.contentHash : null, parseFrontmatter(entry.content).body, { spdx: cap.record.license?.spdx ?? '', files: lfiles.map((f) => f.name) });
    if (!owned || owned.sha !== sha256(text)) {
      fs.mkdirSync(dir, { recursive: true });
      writeAtomic(file, text);
    }
    // Licence files: written beside SKILL.md, never over a file Synaptome did not write or one that was edited.
    const extra: Record<string, string> = {};
    for (const lf of lfiles) {
      const target = path.join(dir, lf.name);
      const was = owned?.extra?.[lf.name];
      if (fs.existsSync(target) && (!was || sha256(fs.readFileSync(target)) !== was)) continue;
      if (!was || was !== sha256(lf.content)) writeAtomic(target, lf.content);
      extra[lf.name] = sha256(lf.content);
    }
    ledger.entries[name] = { capabilityId: id, sha: sha256(text), at: owned?.at ?? at, lastOfferedAt: at, source: owned?.source ?? source, ...(Object.keys(extra).length ? { extra } : {}) };
    placed.push({ capabilityId: id, skill: name });
  }
  // At most MAX placed skills: the least recently offered go first (only if still unchanged).
  const names = Object.keys(ledger.entries).sort((a, b) => ledger.entries[b].lastOfferedAt.localeCompare(ledger.entries[a].lastOfferedAt));
  for (const name of names.slice(MAX)) removePlaced(project, ledger, name);
  if (Object.keys(ledger.entries).length || fs.existsSync(ledgerPath(project))) {
    fs.mkdirSync(skillsDir(project), { recursive: true });
    writeLedgerFile(sys, project, ledger);
  }
  return { placed, skipped };
}

function removePlaced(project: string, ledger: Ledger, name: string): 'removed' | 'kept-edited' | 'missing' {
  const e = ledger.entries[name];
  const dir = path.join(skillsDir(project), name);
  const file = path.join(dir, 'SKILL.md');
  delete ledger.entries[name];
  if (!e || !fs.existsSync(file)) return 'missing';
  if (!skillsFolderIsOurs(project, name)) return 'kept-edited';
  if (sha256(fs.readFileSync(file)) !== e.sha) return 'kept-edited';
  fs.rmSync(file);
  // Licence files go with the skill, each only while unchanged.
  for (const [n, sha] of Object.entries(e.extra ?? {})) {
    const f = path.join(dir, n);
    if (fs.existsSync(f) && sha256(fs.readFileSync(f)) === sha) fs.rmSync(f);
  }
  removeEmptyDirs([dir]);
  return 'removed';
}

/** Takes out placed copies of what has since been withdrawn, rejected or blocked (D-079); an edited copy is left alone. */
export function removeWithdrawnPlaced(sys: Sys, project: string): string[] {
  const ledger = readLedger(project, sys.home);
  const out = Object.entries(ledger.entries)
    .filter(([, e]) => {
      const cap = getCapability(sys, e.capabilityId);
      return cap && cap.status !== 'approved' && (cap.status !== 'registered' || !!ownerWithdrawal(sys, cap));
    })
    .map(([name]) => name)
    .filter((name) => removePlaced(project, ledger, name) === 'removed');
  if (out.length) writeLedgerFile(sys, project, ledger);
  return out;
}

/** Read-only: the skills currently placed in a project, and whether each is still exactly what was written. */
export function placedSkills(project: string, home?: string): { skill: string; capabilityId: string; lastOfferedAt: string; state: 'ok' | 'missing' | 'changed' }[] {
  const ledger = readLedger(project, home);
  return Object.entries(ledger.entries).map(([skill, e]) => {
    const file = path.join(skillsDir(project), skill, 'SKILL.md');
    const state = !fs.existsSync(file) ? 'missing' : (!home || ledger.sealed) && sha256(fs.readFileSync(file)) === e.sha ? 'ok' : 'changed';
    return { skill, capabilityId: e.capabilityId, lastOfferedAt: e.lastOfferedAt, state };
  });
}

/** Removes every placed skill that is still unchanged, and the ledger; reports what was kept. */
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

/** Capabilities whose subject fits the project in this folder, best first; empty when nothing points to one. */
export function skillsForProject(sys: Sys, project: string): string[] {
  const profile = profileProject(project);
  const strategy = defaultStrategy(sys);
  const best = new Map<string, number>();
  for (const q of profileQueries(profile)) for (const s of strategy.route(q, {}).selected) if (nameFitsProfile(s.name, profile)) best.set(s.capabilityId, Math.max(best.get(s.capabilityId) ?? 0, Number(s.confidence ?? s.score ?? 0)));
  return [...best].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/**
 * Arm B (plan NG, M2): places capabilities BEFORE any session, chosen from what the project evidently is. Claude Code
 * builds its skill list when a session starts (diagnostic 1: a skill written later is "Unknown skill"), so this is
 * the placement a session can actually use. The profile is read-only and evidence-based; each developer activity it
 * supports is routed through the normal router (nothing is recorded as a decision); the best-scoring eligible
 * capabilities are placed, at most `max` (default 6), through the same owned and hash-checked path as prompt placement.
 * An empty or unrecognised project places nothing.
 */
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
  removeWithdrawnPlaced(sys, project);
  const placed: Materialized[] = [];
  const skipped: { capabilityId: string; reason: string }[] = [];
  for (const [id] of [...best].sort((a, b) => b[1] - a[1])) {
    if (placed.length >= max) break;
    const r = materializeSelection(sys, project, [id], opts.now ?? new Date(), 'profile');
    placed.push(...r.placed);
    skipped.push(...r.skipped);
  }
  return { profile, queries, placed, skipped };
}
