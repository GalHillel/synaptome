import path from 'node:path';
import { PRODUCT, type Sys, emit, env } from '@synaptome/core';
import { withHostLock } from '@synaptome/acquisition';
import { type ConnectContext, type ConnectOptions, FEATURES, type HostManifest, type HostScope, type PartKind, connect, connectionId, connectionState, detectHost, disconnect, findProgram, featureStatus, hostEnv, listConnections, loadHosts, planConnection, recoverConnections, runHost } from '@synaptome/hosts';

/** What every interface needs to know and do about agent hosts; the engine itself is in @synaptome/hosts. */

export const launcherPath = () => env('LAUNCHER') ?? path.join(env('ROOT') ?? process.cwd(), 'apps', 'cli', 'bin', 'synaptome.mjs');
export const cliFor = (bin: string, home: string) => `node "${bin.replace(/\\/g, '/')}" --home "${home.replace(/\\/g, '/')}"`;

export interface HostTarget { host: string; scope?: HostScope; project?: string; parts?: Partial<Record<PartKind, boolean>>; observe?: boolean; /** An entry without paths of this machine, for a project that is shared: npx runs the published package. */ portable?: boolean }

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
  return {
    scope: t.scope ?? 'project', parts: t.parts, observe: t.observe, launcher: t.portable ? null : bin,
    server: t.portable ? { command: 'npx', args: ['-y', portable, 'mcp'] } : { command: 'node', args: [bin, '--home', sys.home, 'mcp'] },
    cli: t.portable ? `npx -y ${portable}` : cliFor(bin, sys.home),
  };
}
const projectOf = (t: HostTarget) => ((t.scope ?? 'project') === 'project' ? path.resolve(t.project ?? process.cwd()) : undefined);

export const planHost = (sys: Sys, t: HostTarget) => planConnection(context(sys, projectOf(t)), hostManifest(sys, t.host), options(sys, t));
export function connectHost(sys: Sys, t: HostTarget & { expect?: string }) {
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
export const connectionOf = (t: HostTarget) => connectionId(t.host, t.scope ?? 'project', projectOf(t) ?? null);
export const recoverHosts = (sys: Sys) => recoverConnections(context(sys));

export function listHostConnections(sys: Sys) {
  return listConnections(sys.home).map((r) => ({ id: r.id, host: r.host, scope: r.scope, project: r.project, status: r.status, at: r.at, parts: connectionState(sys.home, r) }));
}

/** Last time a host's own MCP client really connected, as Synaptome's server saw it. */
export function hostSightings(sys: Sys): Record<string, { at: string; client: string | null; clientVersion: string | null; protocol: string; times: number }> {
  const out: ReturnType<typeof hostSightings> = {};
  for (const r of sys.db.all<{ subject: string; payload: string; created_at: string; n: number }>("SELECT subject, payload, MAX(ts) created_at, COUNT(*) n FROM events WHERE type='mcp.connected' GROUP BY subject")) {
    const p = JSON.parse(r.payload ?? '{}');
    out[r.subject] = { at: r.created_at, client: p.client ?? null, clientVersion: p.clientVersion ?? null, protocol: p.protocol ?? '', times: r.n };
  }
  return out;
}

export function listHosts(sys: Sys, opts: { version?: boolean; /** Ask only this host's program for its version. */ only?: string } = {}) {
  const c = loadHosts(sys.home);
  const e = hostEnv();
  const seen = hostSightings(sys);
  const connections = listHostConnections(sys);
  return {
    hosts: c.hosts.map((m) => ({
      id: m.id, title: m.title, vendor: m.vendor, kind: m.kind, lifecycle: m.lifecycle, note: m.note ?? null, docs: m.docs, checked: m.checked, custom: c.custom.has(m.id),
      detected: detectHost(m, e, { version: !!opts.version && !c.custom.has(m.id) && (!opts.only || opts.only === m.id) }),
      features: FEATURES.map((f) => featureStatus(m, f, c.evidence)),
      scopes: (['project', 'user'] as const).filter((s) => m.lifecycle !== 'discontinued' && (m.mcp?.[s] || m.skills?.[s] || m.instructions?.[s])),
      connections: connections.filter((x) => x.host === m.id),
      lastSeen: seen[m.id] ?? null,
    })),
    problems: c.problems,
  };
}

/** Asks the host's own program what it loaded. Runs only the read-only commands its manifest names. */
export function checkHost(sys: Sys, t: HostTarget & { /** The person agreed to run this host's program (hosts they added themselves). */ mayRun?: boolean }) {
  const m = hostManifest(sys, t.host);
  const e = hostEnv(projectOf(t));
  const program = m.detect.programs.map((p) => findProgram(p, e)).find(Boolean);
  if (!program) return { host: m.id, program: null, version: null, checks: [] as { what: string; command: string; sees: boolean; status: number | null; output: string }[], note: `${m.title} was not found on this machine` };
  const commands = [m.detect.versionArgs, m.inspect?.mcp, m.inspect?.skills].filter(Boolean).map((a) => `${program} ${a!.join(' ')}`);
  if (loadHosts(sys.home).custom.has(m.id) && !t.mayRun) return { host: m.id, program, version: null, checks: [], commands, note: `${m.title} is a host you added. Checking it runs: ${commands.join(' ; ')}` };
  const before = sys.db.get<{ id: number }>('SELECT COALESCE(MAX(id),0) id FROM events')!.id;
  const checks = (['mcp', 'skills'] as const).flatMap((what) => {
    const args = m.inspect?.[what];
    if (!args) return [];
    const r = runHost(program, args, { cwd: projectOf(t), env: m.inspect?.env, timeoutMs: 45_000 });
    return [{ what, command: `${path.basename(program).replace(/\.(cmd|exe|bat)$/i, '')} ${args.join(' ')}`, sees: /\bsynaptome\b/i.test(r.output), status: r.status, output: r.output.slice(0, 4000) }];
  });
  const handshake = sys.db.get<{ payload: string }>("SELECT payload FROM events WHERE id > ? AND type='mcp.connected' ORDER BY id DESC LIMIT 1", before);
  return { host: m.id, program, version: detectHost(m, e, { version: true }).version, checks, handshake: handshake ? JSON.parse(handshake.payload) : null, note: m.inspect ? null : `${m.title} has no command that shows what it loaded without a model; open it and look there` };
}
