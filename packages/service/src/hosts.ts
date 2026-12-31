import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { PRODUCT, type Sys, emit, envPath, samePlace } from '@synaptome/core';
import { withHostLock } from '@synaptome/acquisition';
import { type ConnectContext, type ConnectOptions, type ConnectionRecord, FEATURES, type HostManifest, type HostScope, type PartKind, connect, connectionAt, connectionState, damagedConnections, detectHost, disconnect, findProgram, featureStatus, hostEnv, hostVersion, isOutdated, listConnections, loadHosts, planConnection, recoverConnections, renewConnections, runHost, setNamesOnly } from '@synaptome/hosts';
import { launchFile, launchIsCurrent, writeLaunch } from './launch';
import { pluginsIn } from './plugin-folder';

export const launcherPath = () => envPath('LAUNCHER') ?? path.join(envPath('ROOT') ?? process.cwd(), 'apps', 'cli', 'bin', 'synaptome.mjs');
export const cliFor = (bin: string, home: string) => `node "${bin.replace(/\\/g, '/')}" --home "${home.replace(/\\/g, '/')}"`;

export interface HostTarget { host: string; scope?: HostScope; project?: string; parts?: Partial<Record<PartKind, boolean>>; observe?: boolean; portable?: boolean }

const context = (sys: Sys, project?: string): ConnectContext => ({ home: sys.home, env: hostEnv(project), lock: (t, fn) => withHostLock(sys, t, fn) });
export function hostManifest(sys: Sys, id: string): HostManifest {
  const c = loadHosts(sys.home);
  const m = c.hosts.find((h) => h.id === id);
  if (!m) throw Object.assign(new Error(`Unknown host "${id}". Known: ${c.hosts.filter((h) => h.lifecycle !== 'discontinued').map((h) => h.id).join(', ')}`), { code: 'unknown-host' });
  return m;
}
function options(sys: Sys, t: HostTarget): ConnectOptions {
  const bin = launcherPath();
  const portable = `${PRODUCT.bin}@${PRODUCT.version}`;
  const cli = t.portable ? `npx -y ${portable}` : cliFor(bin, sys.home);
  return {
    scope: t.scope ?? 'project', parts: t.parts, observe: t.observe, launcher: t.portable ? null : bin,
    server: t.portable ? { command: 'npx', args: ['-y', portable, 'mcp'] } : { command: 'node', args: [bin, '--home', sys.home, 'mcp'] },
    cli, ...(t.portable ? { hookCli: cli } : { hookCli: cliFor(launchFile(sys.home), sys.home), plugins: pluginsIn(sys.home), lineCli: `${cliFor(launchFile(sys.home), sys.home)} line`, launch: launchFile(sys.home) }),
  };
}
const projectOf = (t: HostTarget) => ((t.scope ?? 'project') === 'project' ? path.resolve(t.project ?? process.cwd()) : undefined);

export const planHost = (sys: Sys, t: HostTarget) => planConnection(context(sys, projectOf(t)), hostManifest(sys, t.host), options(sys, t));
export function connectHost(sys: Sys, t: HostTarget & { expect?: string }) {
  if (!t.portable) writeLaunch(sys.home, launcherPath());
  const r = connect(context(sys, projectOf(t)), hostManifest(sys, t.host), { ...options(sys, t), expect: t.expect });
  emit(sys.db, 'host.connected', t.host, { connection: r.record.id, scope: r.record.scope, project: r.record.project, parts: r.record.artifacts.map((a) => a.part) });
  return r.plan;
}
export function disconnectHost(sys: Sys, id: string) {
  const rec = listConnections(sys.home).find((r) => r.id === id);
  const r = disconnect(context(sys, rec?.project ?? undefined), id, loadHosts(sys.home).hosts.find((h) => h.id === rec?.host));
  emit(sys.db, 'host.disconnected', rec?.host ?? id, { connection: id, kept: r.kept });
  return r;
}
export const connectionOf = (sys: Sys, t: HostTarget) => connectionAt(sys.home, t.host, t.scope ?? 'project', projectOf(t) ?? null);
export function listByName(sys: Sys, t: HostTarget, on: boolean) {
  const id = connectionOf(sys, t);
  const r = listConnections(sys.home).find((x) => x.id === id);
  const done = setNamesOnly(context(sys, projectOf(t)), hostManifest(sys, t.host), id, launchOf(sys, r ?? { host: t.host, launcher: launcherPath() }), on);
  emit(sys.db, 'host.names-only', t.host, { connection: id, on });
  return done;
}
export const recoverHosts = (sys: Sys) => recoverConnections(context(sys));

function launchOf(sys: Sys, r: Pick<ConnectionRecord, 'host' | 'launcher'>) {
  const { server, cli, hookCli, plugins, lineCli, launch, launcher } = options(sys, { host: r.host, portable: !r.launcher });
  return { server, cli, hookCli, plugins, lineCli, launch, launcher };
}

function outdated(sys: Sys, r: ConnectionRecord, hosts: HostManifest[]): string | null {
  const m = hosts.find((h) => h.id === r.host);
  const moved = !!r.launcher && r.status === 'connected' && r.artifacts.some((a) => a.part === 'hook') && !launchIsCurrent(sys.home, launcherPath());
  if (!m || (!moved && !isOutdated(m, r, launchOf(sys, r), hostEnv(r.project ?? undefined)))) return null;
  if (r.launcher && !fs.existsSync(r.launcher)) return `it starts ${r.launcher}, which no longer exists`;
  if (r.launcher && !samePlace(r.launcher, launcherPath())) return `it starts another copy (${r.launcher})`;
  if (moved) return `a file that its hooks start, in ${sys.home}, is missing or old`;
  return 'its files were written by another version';
}

export function renewHosts(sys: Sys, ids: string[]): { id: string; error: string | null }[] {
  const { hosts } = loadHosts(sys.home);
  const renewals = listConnections(sys.home).flatMap((r) => {
    const manifest = ids.includes(r.id) ? hosts.find((h) => h.id === r.host) : undefined;
    return manifest ? [{ id: r.id, manifest, env: hostEnv(r.project ?? undefined), launch: launchOf(sys, r) }] : [];
  });
  const renew = (some: typeof renewals) => {
    if (some.some((x) => x.launch.launcher)) writeLaunch(sys.home, launcherPath());
    renewConnections(context(sys), some);
    for (const x of some) emit(sys.db, 'host.renewed', x.manifest.id, { connection: x.id });
  };
  try {
    renew(renewals);
    return renewals.map((x) => ({ id: x.id, error: null }));
  } catch {
    return renewals.map((x) => {
      try {
        renew([x]);
        return { id: x.id, error: null };
      } catch (e) {
        return { id: x.id, error: (e as Error).message };
      }
    });
  }
}

export function listHostConnections(sys: Sys) {
  const { hosts } = loadHosts(sys.home);
  return listConnections(sys.home).map((r) => ({ id: r.id, host: r.host, scope: r.scope, project: r.project, status: r.status, at: r.at, parts: connectionState(sys.home, r), outdated: outdated(sys, r, hosts) })).filter((c) => c.status !== 'left' || c.parts.some((p) => p.state !== 'missing'));
}

export function hostSightings(sys: Sys): Record<string, { at: string; client: string | null; clientVersion: string | null; protocol: string; times: number }> {
  const out: ReturnType<typeof hostSightings> = {};
  for (const r of sys.db.all<{ subject: string; payload: string; created_at: string; n: number }>("SELECT subject, payload, MAX(ts) created_at, COUNT(*) n FROM events WHERE type='mcp.connected' GROUP BY subject")) {
    const p = JSON.parse(r.payload ?? '{}');
    out[r.subject] = { at: r.created_at, client: p.client ?? null, clientVersion: p.clientVersion ?? null, protocol: p.protocol ?? '', times: r.n };
  }
  return out;
}

export function listHosts(sys: Sys) {
  const c = loadHosts(sys.home);
  const e = hostEnv();
  const seen = hostSightings(sys);
  const connections = listHostConnections(sys);
  return {
    hosts: c.hosts.map((m) => ({
      id: m.id, title: m.title, vendor: m.vendor, kind: m.kind, lifecycle: m.lifecycle, note: m.note ?? null, docs: m.docs, checked: m.checked, custom: c.custom.has(m.id),
      detected: detectHost(m, e),
      features: FEATURES.map((f) => featureStatus(m, f, c.evidence)),
      scopes: (['project', 'user'] as const).filter((s) => m.lifecycle !== 'discontinued' && (m.mcp?.[s] || m.skills?.[s] || m.instructions?.[s])),
      connections: connections.filter((x) => x.host === m.id && x.status !== 'left'),
      leftovers: connections.filter((x) => x.host === m.id && x.status === 'left'),
      lastSeen: seen[m.id] ?? null,
    })),
    problems: [...c.problems, ...damagedConnections(sys.home).map((d) => ({ file: d.file, message: 'this connection record is damaged; connect the host again to take over what it had written' }))],
  };
}

const NAMED = /(^|[^\w-])synaptome(?![\w-])/i;
const PATHS = /[^\s"'`=(,]*[\\/][^\s"'`),]*/g;
const FAILED = /[✗✘×]|\b(fail(ed|ure|s)?|error|not connected|disconnected|disabled|timed out|refused|unreachable|unavailable)\b/i;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function lineShows(line: string): boolean {
  const text = line.replace(PATHS, ' ');
  const at = text.search(NAMED);
  return at >= 0 && !/[✗✘×]|\berror:/i.test(text.slice(0, at)) && !FAILED.test(text.slice(at));
}

const works = (entry: unknown) =>
  !isObject(entry) || !(entry.enabled === false || entry.connected === false || entry.disabled === true || (entry.error != null && entry.error !== false && entry.error !== '') || ['status', 'state', 'health'].some((k) => typeof entry[k] === 'string' && FAILED.test(entry[k])));

function valueShows(v: unknown): boolean {
  if (typeof v === 'string') return v.split('\n').some(lineShows);
  if (Array.isArray(v)) return v.some(valueShows);
  if (!isObject(v)) return false;
  if (['name', 'id'].some((k) => typeof v[k] === 'string' && NAMED.test(v[k]))) return works(v);
  return Object.entries(v).some(([k, inner]) => (NAMED.test(k) ? works(inner) : isObject(inner) || Array.isArray(inner) || k === 'text' || k === 'content' ? valueShows(inner) : false));
}

export function showsSynaptome(r: { status: number | null; output: string }): boolean {
  if (r.status !== 0) return false;
  const output = stripVTControlCharacters(r.output);
  const from = output.search(/[[{]/);
  if (from >= 0) {
    try {
      return valueShows(JSON.parse(output.slice(from, Math.max(output.lastIndexOf(']'), output.lastIndexOf('}')) + 1)));
    } catch {
    }
  }
  return output.split('\n').some(lineShows);
}

export async function checkHost(sys: Sys, t: HostTarget & { mayRun?: boolean }) {
  const m = hostManifest(sys, t.host);
  const e = hostEnv(projectOf(t));
  const program = m.detect.programs.map((p) => findProgram(p, e)).find(Boolean);
  if (!program) return { host: m.id, program: null, version: null, checks: [] as { what: string; command: string; sees: boolean; status: number | null; output: string }[], note: `${m.title} was not found on this machine` };
  const commands = [m.detect.versionArgs, m.inspect?.mcp, m.inspect?.skills].filter(Boolean).map((a) => `${program} ${a!.join(' ')}`);
  if (loadHosts(sys.home).custom.has(m.id) && !t.mayRun) return { host: m.id, program, version: null, checks: [], commands, note: `${m.title} is a host you added. Checking it runs: ${commands.join(' ; ')}` };
  const before = sys.db.get<{ id: number }>('SELECT COALESCE(MAX(id),0) id FROM events')!.id;
  const checks: { what: string; command: string; sees: boolean; status: number | null; output: string }[] = [];
  for (const what of ['mcp', 'skills'] as const) {
    const args = m.inspect?.[what];
    if (!args) continue;
    const r = await runHost(program, args, { cwd: projectOf(t), env: m.inspect?.env, timeoutMs: 45_000 });
    checks.push({ what, command: `${path.basename(program).replace(/\.(cmd|exe|bat)$/i, '')} ${args.join(' ')}`, sees: showsSynaptome(r), status: r.status, output: r.output.slice(0, 4000) });
  }
  const handshake = sys.db.get<{ payload: string }>("SELECT payload FROM events WHERE id > ? AND type='mcp.connected' AND subject=? ORDER BY id DESC LIMIT 1", before, m.id);
  return { host: m.id, program, version: await hostVersion(m, program), checks, handshake: handshake ? JSON.parse(handshake.payload) : null, note: m.inspect ? null : `${m.title} has no command that shows what it loaded without a model; open it and look there` };
}
