import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MIGRATIONS, PRODUCT, type Sys, listHostSessions, notify } from '@synaptome/core';
import { bridgedProjects, launcherPath } from './commands/bridge';
import { locateInstallation, readRecords } from './commands/upgrade';

/* =====================================================================
 * Update Center (plan NG M9): every place a Synaptome version lives, side by side, and what is available.
 * Reading npm's public package document is the only network request; looking never installs anything.
 * ===================================================================== */

export type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface VersionPanel {
  running: { version: string; where: 'installed package' | 'development checkout'; path: string };
  schema: { database: number; code: number; note: string };
  npm: { latest: string | null; next: string | null; integrity: Record<string, string>; tarball: Record<string, string>; error?: string };
  service: { state: string; version: string | null; since: string | null };
  projects: { dir: string; launcher: string | null; launcherVersion: string | null; stale: string | null }[];
  sessions: { id: string; project: string | null; startedAt: string | null; lastSeenAt: string; state: string; note: string | null }[];
  lastUpgrade: { from: string; to: string | null; at: string; status: string } | null;
}

/** The version of the package a launcher belongs to (its nearest package.json of the product), or null. */
export function launcherVersion(launcher: string): string | null {
  let dir = path.dirname(launcher);
  for (let i = 0; i < 4; i++) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (p?.name === PRODUCT.bin) return String(p.version); // the installed package, or a checkout's root (workspace packages have their own numbers)
    } catch {
      /* keep looking upwards */
    }
    dir = path.dirname(dir);
  }
  return null;
}

/** Why a project's bridge would start an old or missing copy, or null when it is current. */
export function launcherStaleness(p: { present: boolean; launcher: string | null }, running = launcherPath()): string | null {
  if (!p.present) return 'the bridge record is gone from the project';
  if (!p.launcher) return 'no launcher recorded (connected by an old version)';
  if (!fs.existsSync(p.launcher)) return `launcher ${p.launcher} no longer exists`;
  if (path.resolve(p.launcher) === path.resolve(running)) return null;
  const v = launcherVersion(p.launcher);
  return v === PRODUCT.version ? null : `starts version ${v ?? 'unknown'} (${p.launcher}); this copy is ${PRODUCT.version}`;
}

export async function versionPanel(sys: Sys, o: { fetchImpl?: FetchLike; launcher?: string } = {}): Promise<VersionPanel> {
  const launcher = o.launcher ?? launcherPath();
  const inst = locateInstallation(launcher);
  const database = sys.db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0;
  const code = Math.max(...MIGRATIONS.map((m) => m.version));
  const npm: VersionPanel['npm'] = { latest: null, next: null, integrity: {}, tarball: {} };
  try {
    const f = o.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    // The registry npm itself would install from, so the integrity shown is the one npm will check.
    const registry = (process.env.npm_config_registry || 'https://registry.npmjs.org/').replace(/\/?$/, '/');
    const res = await f(`${registry}${PRODUCT.bin}`, { headers: { Accept: 'application/json', 'User-Agent': PRODUCT.userAgent }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`the npm registry answered ${res.status}`);
    const doc = JSON.parse(await res.text());
    npm.latest = doc['dist-tags']?.latest ?? null;
    npm.next = doc['dist-tags']?.next ?? null;
    for (const v of [npm.latest, npm.next]) {
      const dist = v ? doc.versions?.[v]?.dist : null;
      if (dist?.integrity) npm.integrity[v!] = dist.integrity;
      if (dist?.tarball) npm.tarball[v!] = dist.tarball;
    }
  } catch (e) {
    npm.error = (e as Error).message;
  }
  const w = sys.db.get<any>("SELECT * FROM watch_state WHERE id='discover'");
  const started = sys.db.get<{ payload: string }>("SELECT payload FROM events WHERE type='watch.started' ORDER BY id DESC LIMIT 1");
  let serviceVersion: string | null = null;
  try {
    serviceVersion = started ? JSON.parse(started.payload).version ?? null : null;
  } catch {
    serviceVersion = null;
  }
  const records = readRecords(sys.home);
  const last = [...records].reverse().find((r) => r.status === 'completed' || r.status === 'rolled-back') ?? null;
  const projects = bridgedProjects(sys).map((p) => ({ dir: p.dir, launcher: p.launcher, launcherVersion: p.launcher ? launcherVersion(p.launcher) : null, stale: launcherStaleness(p, launcher) }));
  // Only an upgrade still in place changes what a running session uses (a rolled-back one put the old version back).
  const applied = [...records].reverse().find((r) => r.status === 'completed') ?? null;
  const firstEvent = (id: string) => sys.db.get<{ ts: string | null }>('SELECT MIN(ts) ts FROM host_events WHERE session_id = ?', id)?.ts ?? null;
  const sessions = listHostSessions(sys, 20)
    .filter((s) => s.state !== 'ended')
    .map((s) => {
      // When SessionStart was not recorded, the session's first recorded event proves it existed by then.
      const existedAt = s.startedAt ?? firstEvent(s.id);
      return {
        id: s.id,
        project: s.project,
        startedAt: s.startedAt,
        lastSeenAt: s.lastSeenAt,
        state: s.state,
        // A session keeps the hooks and MCP server process it started with: one begun before the upgrade runs the old version until restarted.
        note: applied && existedAt && Date.parse(existedAt) < Date.parse(applied.at) ? `${s.startedAt ? 'started' : 'seen'} before the upgrade ${applied.from} -> ${applied.to ?? '?'} (${applied.at.slice(0, 16).replace('T', ' ')}): runs ${applied.from} until restarted` : null,
      };
    });
  return {
    running: { version: PRODUCT.version, where: inst ? 'installed package' : 'development checkout', path: inst?.pkgDir ?? path.dirname(launcher) },
    schema: { database, code, note: database === code ? 'up to date' : database > code ? 'the database was written by a newer version' : 'migrations pending (applied when this copy opens the home)' },
    npm,
    service: { state: !w?.started_at ? 'never run' : w.owner ? 'running' : 'stopped', version: serviceVersion, since: w?.owner ? w.started_at : w?.stopped_at ?? null },
    projects,
    sessions,
    lastUpgrade: last ? { from: last.from, to: last.to, at: last.at, status: last.status } : null,
  };
}

const parts = (v: string) => v.replace(/^v/, '').split('-');
/** Semantic-version order: numeric major.minor.patch, then a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const [ma, pa] = parts(a);
  const [mb, pb] = parts(b);
  const na = ma.split('.').map(Number);
  const nb = mb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((na[i] || 0) !== (nb[i] || 0)) return (na[i] || 0) - (nb[i] || 0);
  if (pa === undefined && pb === undefined) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  return pa.localeCompare(pb, 'en', { numeric: true });
}

/** A major change, or a minor change in 0.x (breaking by semver convention). */
export function isBreaking(from: string, to: string): boolean {
  const [fm, fn] = parts(from)[0].split('.').map(Number);
  const [tm, tn] = parts(to)[0].split('.').map(Number);
  return tm !== fm || (fm === 0 && tn !== fn);
}

export interface UpdateCheck {
  channel: 'stable' | 'beta';
  current: string;
  available: string | null;
  newer: boolean;
  breaking: boolean;
  integrity: string | null;
  note: string;
}

/**
 * What an update would be, under the plan's policy: notify by default; nothing is installed until `self-update apply`;
 * a breaking version (major, or 0.x minor) is flagged so it is never taken by an automatic policy.
 */
export function updateCheck(sys: Sys, panel: VersionPanel, channel: 'stable' | 'beta' = 'stable'): UpdateCheck {
  const current = panel.running.version;
  const latest = panel.npm.latest;
  const next = panel.npm.next;
  const available = channel === 'beta' && next && (!latest || compareVersions(next, latest) > 0) ? next : latest;
  if (!available) return { channel, current, available: null, newer: false, breaking: false, integrity: null, note: panel.npm.error ? `could not read the npm registry: ${panel.npm.error}` : 'nothing published on this channel' };
  const newer = compareVersions(available, current) > 0;
  const breaking = newer && isBreaking(current, available);
  if (newer)
    notify(sys, {
      level: breaking ? 'action' : 'info',
      kind: 'update',
      subject: PRODUCT.bin,
      title: `${PRODUCT.name} ${available} is available (${channel})`,
      body: `This copy is ${current}.${breaking ? ' It is a breaking version: read the release notes first.' : ''} Apply with: ${PRODUCT.bin} self-update apply${channel === 'beta' ? ' --channel beta' : ''}`,
      dedupeKey: `update:${available}`,
    });
  return { channel, current, available, newer, breaking, integrity: panel.npm.integrity[available] ?? null, note: !newer ? 'up to date' : breaking ? 'newer and breaking: installed only by self-update apply, after you read the notes' : 'newer: installed only by self-update apply' };
}

/** The service's daily self-update check: notifies (once per version) and never installs. */
export function selfUpdateJob(sys: Sys, fetchImpl?: FetchLike) {
  return {
    id: 'self-update',
    cadence: 'daily',
    run: async () => {
      const r = updateCheck(sys, await versionPanel(sys, { fetchImpl }));
      return `${r.current} vs ${r.available ?? 'none'}: ${r.note}`;
    },
  };
}

/**
 * Downloads a published package file and checks it against the registry's published integrity (SRI, sha512 or
 * sha1) before anything is installed. The file is written only when it matches; otherwise nothing is kept.
 */
export async function downloadVerified(url: string, integrity: string, dir: string, fetchImpl?: (url: string, init?: any) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>): Promise<string> {
  const f = fetchImpl ?? (globalThis.fetch as any);
  const res = await f(url, { headers: { 'User-Agent': PRODUCT.userAgent }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`downloading ${url} answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const wanted = integrity.split(/\s+/).filter(Boolean);
  const match = wanted.some((sri) => {
    const [alg, b64] = [sri.slice(0, sri.indexOf('-')), sri.slice(sri.indexOf('-') + 1)];
    return ['sha512', 'sha384', 'sha256', 'sha1'].includes(alg) && crypto.createHash(alg).update(bytes).digest('base64') === b64;
  });
  if (!match) throw new Error(`the package downloaded from ${url} (${bytes.length} bytes) does not match its published integrity ${integrity}; nothing was installed`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.basename(new URL(url).pathname));
  fs.writeFileSync(file, bytes);
  return file;
}

/** The version panel for the Command Center and Workbench: one npm request per ten minutes at most. */
export function cachedVersionPanel(sys: Sys, ttlMs = 600_000) {
  let at = 0;
  let last: Promise<VersionPanel> | null = null;
  return () => {
    if (!last || Date.now() - at > ttlMs) {
      at = Date.now();
      last = versionPanel(sys).catch((e) => {
        at = 0; // a failure is not kept for ten minutes
        throw e;
      });
    }
    return last;
  };
}
