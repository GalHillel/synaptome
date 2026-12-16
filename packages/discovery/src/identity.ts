import { type Sys, nowIso } from '@synaptome/core';

/* =====================================================================
 * Publisher identity, identity groups, lifecycle labels and the capability-vs-library classifier (plan NG M4.4).
 * Everything here is derived from what sources state; each result carries the basis it was derived from, and nothing
 * here grants trust or permission (that is the policy engine's job, M6).
 * ===================================================================== */

export interface PublisherIdentity {
  /** Stable key: github:<login>, domain:<host>, npm:@scope, name:<text>. */
  key: string;
  kind: 'github' | 'domain' | 'npm-scope' | 'name';
  display: string;
  /** True only when a source verified the namespace (the MCP Registry authenticates its namespaces). */
  verified: boolean;
  basis: string;
}

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/**
 * The publisher behind a candidate. MCP Registry names are namespaced: `io.github.<login>/…` is authenticated against
 * that GitHub account and reverse-DNS names (`com.example/…`) against the domain, so both count as verified. A GitHub
 * repository owner is the account that holds the code (authentic, but not a verified organisation identity).
 */
export function publisherIdentity(c: { externalId: string; sourceId?: string; publisher?: string | null; repo?: string | null }): PublisherIdentity | null {
  if (c.sourceId === 'mcp-registry') {
    const ns = c.externalId.split('/')[0] ?? '';
    const gh = /^io\.github\.(.+)$/i.exec(ns);
    if (gh && LOGIN.test(gh[1])) return { key: `github:${gh[1].toLowerCase()}`, kind: 'github', display: gh[1], verified: true, basis: `MCP Registry namespace ${ns} (the registry authenticates io.github namespaces against the GitHub account)` };
    const parts = ns.split('.').filter(Boolean);
    if (parts.length >= 2 && parts.every((p) => /^[a-z0-9-]+$/i.test(p))) {
      const host = [...parts].reverse().join('.').toLowerCase();
      return { key: `domain:${host}`, kind: 'domain', display: host, verified: true, basis: `MCP Registry namespace ${ns} (the registry verifies domain namespaces by DNS or HTTP)` };
    }
  }
  if (c.repo && /^[\w.-]+\/[\w.-]+$/.test(c.repo)) {
    const owner = c.repo.split('/')[0];
    return { key: `github:${owner.toLowerCase()}`, kind: 'github', display: owner, verified: false, basis: `owner of github.com/${c.repo} (the account that holds the code; not a verified organisation identity)` };
  }
  const p = (c.publisher ?? '').trim();
  if (/^@[\w.-]+$/.test(p) || /^@[\w.-]+\//.test(c.externalId)) {
    const scope = (p.startsWith('@') ? p : c.externalId.split('/')[0]).toLowerCase();
    return { key: `npm:${scope}`, kind: 'npm-scope', display: scope, verified: false, basis: `npm scope ${scope}` };
  }
  if (p) return { key: `name:${p.toLowerCase()}`, kind: 'name', display: p, verified: false, basis: `publisher name stated by ${c.sourceId ?? 'the source'}` };
  return null;
}

/** Stores the identity on the candidate and keeps one row per publisher (first and last seen, verified if any source verified it). */
export function recordIdentity(sys: Sys, candidateId: string, id: PublisherIdentity | null, now = nowIso()) {
  if (!id) return;
  sys.db.run('UPDATE candidates SET publisher_key=?, publisher_verified=?, publisher_basis=? WHERE id=?', id.key, id.verified ? 1 : 0, id.basis, candidateId);
  sys.db.run(
    `INSERT INTO publishers (key, kind, display, verified, basis, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(key) DO UPDATE SET last_seen_at=excluded.last_seen_at,
       verified=MAX(publishers.verified, excluded.verified),
       basis=CASE WHEN excluded.verified > publishers.verified THEN excluded.basis ELSE publishers.basis END`,
    id.key, id.kind, id.display, id.verified ? 1 : 0, id.basis, now, now,
  );
}

/** Candidates stored before identities existed get theirs (bounded per call; runs at the start of each scan). */
export function backfillIdentities(sys: Sys, limit = 20000): number {
  const rows = sys.db.all<any>('SELECT id, external_id, source_id, publisher, repo FROM candidates WHERE publisher_key IS NULL LIMIT ?', limit);
  if (!rows.length) return 0;
  sys.db.tx(() => {
    for (const r of rows) {
      const id = publisherIdentity({ externalId: r.external_id, sourceId: r.source_id, publisher: r.publisher, repo: r.repo });
      if (id) recordIdentity(sys, r.id, id);
      else sys.db.run("UPDATE candidates SET publisher_key='' WHERE id=?", r.id); // nothing to derive; not retried
    }
  });
  return rows.length;
}

/* ---------- identity groups: one capability, every catalog that lists it ---------- */

export interface IdentityGroup {
  canonical: { id: string; sourceId: string; name: string; firstSeenAt: string };
  references: { id: string; sourceId: string; name: string; firstSeenAt: string; basis: string }[];
}

/**
 * The canonical candidate (the first seen of the same unit) and every candidate from any source recorded as the same
 * unit (`duplicate_of`, decided by `sameUnit`). A capability listed in three catalogs is one group with three references.
 */
export function identityGroup(sys: Sys, candidateId: string): IdentityGroup | null {
  let row = sys.db.get<any>('SELECT id, source_id, name, first_seen_at, duplicate_of FROM candidates WHERE id=?', candidateId);
  if (!row) return null;
  for (let hops = 0; row.duplicate_of && hops < 10; hops++) {
    const up = sys.db.get<any>('SELECT id, source_id, name, first_seen_at, duplicate_of FROM candidates WHERE id=?', row.duplicate_of);
    if (!up) break;
    row = up;
  }
  const refs = sys.db.all<any>('SELECT id, source_id, name, first_seen_at, overlap FROM candidates WHERE duplicate_of=? ORDER BY first_seen_at', row.id);
  return {
    canonical: { id: row.id, sourceId: row.source_id, name: row.name, firstSeenAt: row.first_seen_at },
    references: refs.map((r) => {
      let basis = 'same unit';
      try {
        basis = (JSON.parse(r.overlap ?? '[]') as { id: string; basis: string }[]).find((o) => o.id === row.id)?.basis ?? basis;
      } catch {
        /* keep the default */
      }
      return { id: r.id, sourceId: r.source_id, name: r.name, firstSeenAt: r.first_seen_at, basis };
    }),
  };
}

/* ---------- lifecycle labels ---------- */

export type LifecycleLabel = 'newly-published' | 'newly-discovered' | 'updated' | 'trending' | 'established' | 'deprecated' | 'deleted-upstream' | 'risky';

/** Labels for a stored candidate at a given time, each with the fact it rests on. Missing facts give no label, never a guess. */
export function lifecycleLabels(c: { firstSeenAt?: string | null; publishedAt?: string | null; pushedAt?: string | null; updateAvailable?: boolean | number | null; upstreamStatus?: string | null; stars?: number | null; signals?: Record<string, unknown> | null }, now = Date.now()): { label: LifecycleLabel; basis: string }[] {
  const out: { label: LifecycleLabel; basis: string }[] = [];
  const days = (iso?: string | null) => (iso && !Number.isNaN(Date.parse(iso)) ? (now - Date.parse(iso)) / 864e5 : NaN);
  const s = c.signals ?? {};
  const pub = days(c.publishedAt);
  if (pub <= 14) out.push({ label: 'newly-published', basis: `published ${Math.max(0, Math.round(pub))} day(s) ago (source date)` });
  const seen = days(c.firstSeenAt);
  if (seen <= 7) out.push({ label: 'newly-discovered', basis: `first seen by Synaptome ${Math.max(0, Math.round(seen))} day(s) ago` });
  const pushed = days(c.pushedAt);
  if (c.updateAvailable) out.push({ label: 'updated', basis: 'a newer upstream version than the evaluated one exists' });
  else if (pushed <= 30 && !(pub <= 14)) out.push({ label: 'updated', basis: `updated upstream ${Math.max(0, Math.round(pushed))} day(s) ago` });
  const rank = Number(s.listingRank);
  const total = Number(s.listingTotal);
  const recent = Number(s.recentDownloads);
  const downloads = Number(s.downloads);
  if (Number.isFinite(rank) && rank > 0 && rank <= 200) out.push({ label: 'trending', basis: `position ${rank}${Number.isFinite(total) ? ` of ${total}` : ''} in a popularity-ordered listing` });
  else if (Number.isFinite(recent) && Number.isFinite(downloads) && downloads >= 1000 && recent / downloads >= 0.5) out.push({ label: 'trending', basis: `${recent} of ${downloads} downloads are recent` });
  const old = Number.isFinite(pub) ? pub : days(c.firstSeenAt);
  if (old >= 180 && ((c.stars ?? 0) >= 100 || downloads >= 10000)) out.push({ label: 'established', basis: `${Math.round(old)} days old with ${(c.stars ?? 0) >= 100 ? `${c.stars} stars` : `${downloads} downloads`}` });
  if (c.upstreamStatus === 'deprecated') out.push({ label: 'deprecated', basis: 'the source marks it deprecated' });
  if (c.upstreamStatus === 'deleted') out.push({ label: 'deleted-upstream', basis: 'the source no longer lists it' });
  const risks: string[] = [];
  if (s.installPipesToShell === true) risks.push('its listed install command pipes a download into a shell');
  if (s.sourceType === 'command') risks.push('installed by running a local command');
  if (s.pinned === false) risks.push('not pinned to a commit');
  if (risks.length) out.push({ label: 'risky', basis: risks.join('; ') });
  return out;
}

/* ---------- capability or library ---------- */

// Measured on the 77 crates.io packages with the keyword mcp-server (2026-11-17, hand-labelled): the first version
// called 15 packages libraries (13 right) and missed 5 ("building blocks", "shared parts", "-kit", "-spec", "lib").
/** Wording that makes a package a library even beside server words ("MCP server SDK", "building blocks for an MCP server"). */
const LIBRARY_STRONG = /\b(sdk|building blocks|shared parts|companion crate|procedural macros|types generated|server (framework|library|sdk|toolkit))\b/;
/** Wording that suggests a library unless the package describes itself as a server or tools. */
const LIBRARY = /\b(library|libraries|lib|framework|bindings?|toolkit|macros?|derive|crate for building|for building|to build|implementation of the|types for|client library|protocol implementation)\b/;
const SERVER = /\b(mcp server|mcp-server|server) (for|to|that|which|providing|exposing|giving|enabling|connecting|with)\b|\bmcp server\b(?!\s*(sdk|library|framework|kit|toolkit|types|core))|\btools? (for|to)\b|\bexposes?\b/;
const LIB_NAME = /(^|[-_])(sdk|macros?|derive|types|core|codegen|lib|kit|spec)$/;

/**
 * Plan §4: a package is a capability only when it is something an agent can use (a server, skill or plugin); a package
 * for building them is a signal, not a capability. Applied to package registries (npm, PyPI, crates.io), whose keyword
 * searches return both. Words in the package's own description decide, and the basis names them.
 */
export function classifyPackage(d: { name: string; description?: string | null }): { classification: 'capability' | 'library'; basis: string } {
  const text = (d.description ?? '').toLowerCase();
  const libName = LIB_NAME.exec(d.name.toLowerCase());
  if (libName) return { classification: 'library', basis: `name ends in "${libName[2]}"` };
  const strong = LIBRARY_STRONG.exec(text);
  if (strong) return { classification: 'library', basis: `describes itself as "${strong[0]}"` };
  const lib = LIBRARY.exec(text);
  const srv = SERVER.exec(text);
  if (lib && !srv) return { classification: 'library', basis: `describes itself as "${lib[0]}"` };
  return { classification: 'capability', basis: srv ? `describes a server or tools ("${srv[0]}")` : 'no library wording in its description' };
}
