import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localTime, PRODUCT, DATABASE_VERSION, type Sys, listHostSessions, notify, samePlace } from '@synaptome/core';
import { serviceState } from '@synaptome/discovery';
import { listHostConnections } from '@synaptome/service';
import { bridgedProjects, launcherPath } from './commands/bridge';
import { locateInstallation, readRecords } from './commands/upgrade';

export type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface VersionPanel {
  running: { version: string; where: 'installed package' | 'development checkout'; path: string };
  schema: { database: number; code: number; note: string };
  npm: { latest: string | null; next: string | null; integrity: Record<string, string>; tarball: Record<string, string>; error?: string };
  service: { state: string; version: string | null; since: string | null };
  projects: { dir: string; launcher: string | null; launcherVersion: string | null; stale: string | null }[];
  hosts: { id: string; host: string; project: string | null; stale: string | null }[];
  sessions: { id: string; project: string | null; startedAt: string | null; lastSeenAt: string; state: string; note: string | null }[];
  lastUpgrade: { from: string; to: string | null; at: string; status: string } | null;
  historyProblem?: string;
}

export function launcherVersion(launcher: string): string | null {
  let dir = path.dirname(launcher);
  for (let i = 0; i < 4; i++) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (p?.name === PRODUCT.bin) return String(p.version);
    } catch {
    }
    dir = path.dirname(dir);
  }
  return null;
}

export function launcherStaleness(p: { present: boolean; launcher: string | null; old: boolean }, running = launcherPath()): string | null {
  if (!p.present) return 'the bridge record is gone from the project';
  if (!p.launcher) return 'no launcher recorded (connected by an old version)';
  if (!fs.existsSync(p.launcher)) return `launcher ${p.launcher} no longer exists`;
  const files = p.old ? 'its files were written by another version' : null;
  if (samePlace(p.launcher, running)) return files;
  const v = launcherVersion(p.launcher);
  return v === PRODUCT.version ? files : `starts version ${v ?? 'unknown'} (${p.launcher}); this copy is ${PRODUCT.version}`;
}

export async function versionPanel(sys: Sys, o: { fetchImpl?: FetchLike; launcher?: string } = {}): Promise<VersionPanel> {
  const launcher = o.launcher ?? launcherPath();
  const inst = locateInstallation(launcher);
  const database = sys.db.get<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')?.v ?? 0;
  const code = DATABASE_VERSION;
  const npm: VersionPanel['npm'] = { latest: null, next: null, integrity: {}, tarball: {} };
  try {
    const f = o.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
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
  const service = serviceState(w);
  const started = sys.db.get<{ payload: string }>("SELECT payload FROM events WHERE type='watch.started' ORDER BY id DESC LIMIT 1");
  let serviceVersion: string | null = null;
  try {
    serviceVersion = started ? JSON.parse(started.payload).version ?? null : null;
  } catch {
    serviceVersion = null;
  }
  let records: ReturnType<typeof readRecords> = [];
  let historyProblem: string | undefined;
  try {
    records = readRecords(sys.home);
  } catch (e) {
    historyProblem = (e as Error).message;
  }
  const last = [...records].reverse().find((r) => r.status === 'completed' || r.status === 'rolled-back') ?? null;
  const projects = bridgedProjects(sys).map((p) => ({ dir: p.dir, launcher: p.launcher, launcherVersion: p.launcher ? launcherVersion(p.launcher) : null, stale: launcherStaleness(p, launcher) }));
  const upgradeAfter = (at: string) => records.filter((r) => r.status === 'completed' && Date.parse(at) < Date.parse(r.at)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  const firstEvent = (id: string) => sys.db.get<{ ts: string | null }>('SELECT MIN(ts) ts FROM host_events WHERE session_id = ?', id)?.ts ?? null;
  const sessions = listHostSessions(sys, 20)
    .filter((s) => s.state !== 'ended')
    .map((s) => {
      const existedAt = s.startedAt ?? firstEvent(s.id);
      const applied = existedAt ? upgradeAfter(existedAt) : null;
      return {
        id: s.id,
        project: s.project,
        startedAt: s.startedAt,
        lastSeenAt: s.lastSeenAt,
        state: s.state,
        note: applied ? `${s.startedAt ? 'started' : 'seen'} before the upgrade ${applied.from} -> ${applied.to ?? '?'} (${localTime(applied.at).slice(0, 16)}): runs ${applied.from} until restarted` : null,
      };
    });
  return {
    running: { version: PRODUCT.version, where: inst ? 'installed package' : 'development checkout', path: inst?.pkgDir ?? path.dirname(launcher) },
    schema: { database, code, note: database === code ? 'up to date' : database > code ? 'the database was written by a newer version' : 'migrations pending (applied when this copy opens the home)' },
    npm,
    service: { state: service.state.replace('-', ' '), version: serviceVersion, since: service.since },
    projects,
    hosts: listHostConnections(sys).filter((c) => c.status === 'connected').map((c) => ({ id: c.id, host: c.host, project: c.project, stale: c.outdated })),
    sessions,
    lastUpgrade: last ? { from: last.from, to: last.to, at: last.at, status: last.status } : null,
    ...(historyProblem ? { historyProblem } : {}),
  };
}

const parts = (v: string): [string, string | undefined] => {
  const plain = v.replace(/^v/, '').replace(/\+.*$/, '');
  const i = plain.indexOf('-');
  return i < 0 ? [plain, undefined] : [plain.slice(0, i), plain.slice(i + 1)];
};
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

export function selfUpdateJob(sys: Sys, fetchImpl?: FetchLike) {
  return {
    id: 'self-update',
    cadence: 'daily',
    run: async () => {
      const panel = await versionPanel(sys, { fetchImpl });
      if (panel.npm.error) throw new Error(`could not read the npm registry: ${panel.npm.error}`);
      const r = updateCheck(sys, panel);
      return `${r.current} vs ${r.available ?? 'none'}: ${r.note}`;
    },
  };
}

export const DOWNLOAD_MS = 30 * 60_000;

export async function downloadVerified(url: string, integrity: string, dir: string, fetchImpl?: (url: string, init?: any) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>): Promise<string> {
  const f = fetchImpl ?? (globalThis.fetch as any);
  const res = await f(url, { headers: { 'User-Agent': PRODUCT.userAgent }, signal: AbortSignal.timeout(DOWNLOAD_MS) });
  if (!res.ok) throw new Error(`downloading ${url} answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const wanted = integrity.split(/\s+/).filter(Boolean).map((sri) => ({ alg: sri.slice(0, sri.indexOf('-')), hash: sri.slice(sri.indexOf('-') + 1) }));
  const strongest = ['sha512', 'sha384', 'sha256', 'sha1'].find((alg) => wanted.some((w) => w.alg === alg));
  const actual = strongest && crypto.createHash(strongest).update(bytes).digest('base64');
  const match = wanted.some((w) => w.alg === strongest && w.hash === actual);
  if (!match) throw new Error(`the package downloaded from ${url} (${bytes.length} bytes) does not match its published integrity ${integrity}; nothing was installed`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.basename(new URL(url).pathname));
  fs.writeFileSync(file, bytes);
  return file;
}

export function cachedVersionPanel(sys: Sys, ttlMs = 600_000, fetchImpl?: FetchLike) {
  let at = 0;
  let last: Promise<VersionPanel> | null = null;
  return () => {
    if (!last || Date.now() - at > ttlMs) {
      at = Date.now();
      last = versionPanel(sys, { fetchImpl }).then(
        (p) => {
          if (p.npm.error) at = 0;
          return p;
        },
        (e) => {
          at = 0;
          throw e;
        },
      );
    }
    return last;
  };
}
