import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/**
 * A host manifest describes one agent host as data: how to recognise it, where it reads skills, MCP servers,
 * instructions and hooks, and in which shape. The engine in `connect.ts` is the same for every host, so supporting a
 * new host is a JSON file, not code. A manifest cannot run anything: the only commands it names are read-only
 * inspection commands of the host's own program, started without a shell and only when the person asks for a live check.
 */

export const MANIFEST_SCHEMA = 'synaptome.host/1';
export const FEATURES = ['mcp', 'skills', 'instructions', 'agents', 'commands', 'hooks'] as const;
export type Feature = (typeof FEATURES)[number];
export type HostScope = 'project' | 'user';

/** A location: starts at a known root, uses forward slashes and never climbs out of it. */
const ROOT = /^(\{project\}|\{home\}|\{config\}|\{appdata\}|\{root\})(\/|$)/;
const location = z.string().max(300).refine((s) => ROOT.test(s), 'must start with {project}, {home}, {config}, {appdata} or {root}').refine((s) => !s.split('/').includes('..') && !/[\\\0*?"<>|]/.test(s), 'must be a plain relative path without ".."');
const perOs = z.union([location, z.object({ win32: location.optional(), darwin: location.optional(), linux: location.optional() }).strict()]);
const word = z.string().regex(/^[\w@./=:-]{1,80}$/, 'letters, digits and @ . / = : - _ only');
const program = z.string().regex(/^[\w.-]{1,60}$/, 'a program name, without a path');
const template = z.record(z.string(), z.unknown());

const mcpTarget = z.object({
  file: perOs,
  /** Other file names the host reads in the same role, most specific first; an existing one is preferred to creating `file`. */
  alternatives: z.array(location).max(6).optional(),
  format: z.enum(['json', 'jsonc', 'toml', 'yaml']),
  key: z.array(z.string().min(1).max(60)).min(1).max(4),
  /** The entry for a local (stdio) server. "$command", "$args", "$commandLine", "$name" and "$env" are filled in. */
  stdio: template,
  /** The entry for a remote server ("$url", "$headers"); left out when the host has none. */
  remote: template.optional(),
  /** How this host refers to an environment variable inside an entry, with NAME as the variable. */
  envRef: z.string().max(40).optional(),
  trust: z.string().max(400).optional(),
}).strict();
const fileTarget = z.object({ dir: perOs, format: z.enum(['markdown', 'toml']).default('markdown') }).strict();
const hookTarget = z.object({
  file: perOs,
  key: z.array(z.string().min(1).max(60)).min(1).max(4),
  /** The list item that runs Synaptome's prompt hook; "$hook" is the command line. */
  item: template,
  /** Which output the host expects (see apps/cli/src/hook-route.ts). */
  contract: z.enum(['additional-context', 'plain-stdout']),
  event: z.string().max(60),
  /** What a new file starts with, for hosts that want more in it than the list. */
  create: template.optional(),
  /** Handlers that only report what happens in a session (names, never content); "$observe" is the command line. */
  observe: z.array(z.object({ key: z.array(z.string().min(1).max(60)).min(1).max(4), item: template }).strict()).max(12).optional(),
  trust: z.string().max(400).optional(),
}).strict();
const scoped = <T extends z.ZodTypeAny>(t: T) => z.object({ project: t.optional(), user: t.optional() }).strict().refine((v) => (v as any).project || (v as any).user, 'needs a project or a user location');

export const manifestSchema = z.object({
  schema: z.literal(MANIFEST_SCHEMA),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  title: z.string().min(2).max(60),
  vendor: z.string().max(80),
  kind: z.enum(['cli', 'ide', 'desktop', 'agent']),
  lifecycle: z.enum(['active', 'legacy', 'discontinued']),
  note: z.string().max(600).optional(),
  docs: z.url().refine((u) => u.startsWith('https://'), 'must be https'),
  checked: z.iso.date(),
  detect: z.object({ programs: z.array(program).max(6).default([]), versionArgs: z.array(word).max(3).default(['--version']), paths: z.array(perOs).max(6).default([]) }).strict(),
  /** The host's own configuration folder ({root}) and the variable that moves it. */
  root: z.object({ path: perOs, env: z.string().regex(/^[A-Z][A-Z0-9_]{2,60}$/).optional() }).strict().optional(),
  mcp: scoped(mcpTarget).optional(),
  skills: scoped(z.object({ dir: perOs, alsoReads: z.array(location).max(8).optional() }).strict()).optional(),
  instructions: scoped(z.object({ file: perOs, alternatives: z.array(location).max(6).optional(), note: z.string().max(400).optional() }).strict()).optional(),
  agents: scoped(fileTarget).optional(),
  commands: scoped(fileTarget).optional(),
  hooks: scoped(hookTarget).optional(),
  /** MCP clientInfo names this host uses, so a connection can be attributed to it. */
  clientNames: z.array(z.string().max(80)).max(8).default([]),
  /** Read-only commands of the host that show what it loaded. They must not need a model. */
  inspect: z.object({ mcp: z.array(word).max(8).optional(), skills: z.array(word).max(8).optional(), env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string().max(80)).optional() }).strict().optional(),
  unsupported: z.partialRecord(z.enum(FEATURES), z.string().max(400)).optional(),
  afterConnect: z.string().max(400).optional(),
}).strict().superRefine((m, ctx) => {
  // A check must never override the host's own trust decision: in an unknown project that would start its servers.
  for (const k of Object.keys(m.inspect?.env ?? {})) if (/TRUST|YOLO|BYPASS|APPROV/i.test(k)) ctx.addIssue({ code: 'custom', message: `${k} would override the host's trust check`, path: ['inspect', 'env', k] });
  if (m.inspect && !m.detect.programs.length) ctx.addIssue({ code: 'custom', message: 'inspect needs a program in detect.programs', path: ['inspect'] });
  if (!m.mcp && !m.skills && !m.instructions && m.lifecycle === 'active') ctx.addIssue({ code: 'custom', message: 'an active host needs at least one of mcp, skills or instructions', path: [] });
  if (!m.root && JSON.stringify(m).includes('{root}')) ctx.addIssue({ code: 'custom', message: '{root} is used but no root is defined', path: ['root'] });
  for (const f of FEATURES) if (m[f] && m.unsupported?.[f]) ctx.addIssue({ code: 'custom', message: `${f} is both supported and listed as unsupported`, path: ['unsupported', f] });
});
export type HostManifest = z.infer<typeof manifestSchema>;
export type McpTarget = z.infer<typeof mcpTarget>;
export type HookTarget = z.infer<typeof hookTarget>;
type PerOs = z.infer<typeof perOs>;

export interface HostEnv { home: string; config: string; appdata: string; platform: NodeJS.Platform; vars: NodeJS.ProcessEnv; project?: string }
/** The machine as hosts see it. SYNAPTOME_HOST_HOME points every host location at another folder (demos, tests). */
export function hostEnv(project?: string, vars: NodeJS.ProcessEnv = process.env, platform = process.platform): HostEnv {
  const staged = vars.SYNAPTOME_HOST_HOME;
  const home = staged ?? os.homedir();
  const appdata = staged ? path.join(home, 'AppData', 'Roaming') : (vars.APPDATA ?? path.join(home, platform === 'darwin' ? 'Library/Application Support' : '.config'));
  return { home, config: staged ? path.join(home, '.config') : (vars.XDG_CONFIG_HOME ?? path.join(home, '.config')), appdata, platform, vars: staged ? {} : vars, project: project ? path.resolve(project) : undefined };
}

export const forOs = (v: PerOs, platform: NodeJS.Platform): string | undefined => (typeof v === 'string' ? v : v[platform as 'win32'] ?? v.linux);

/** An absolute path for a location, or null when it does not exist on this system (or needs a project and has none). */
export function resolveLocation(m: Pick<HostManifest, 'root'>, v: PerOs | undefined, env: HostEnv): string | null {
  const loc = v && forOs(v, env.platform);
  if (!loc) return null;
  const [head, ...rest] = loc.split('/');
  const base = head === '{project}' ? env.project : head === '{home}' ? env.home : head === '{config}' ? env.config : head === '{appdata}' ? env.appdata : ((m.root?.env && env.vars[m.root.env]) || (m.root ? resolveLocation({}, m.root.path, env) : null));
  return base ? path.join(base, ...rest) : null;
}

/** The file to edit: an alternative that already exists, else the main one. */
export function configFile(m: HostManifest, t: { file: PerOs; alternatives?: string[] }, env: HostEnv): string | null {
  for (const a of t.alternatives ?? []) {
    const p = resolveLocation(m, a, env);
    if (p && fs.existsSync(p)) return p;
  }
  return resolveLocation(m, t.file, env);
}

/** Fills a template: a value that is exactly "$x" becomes x's value; empty values drop their key. */
export function fill(t: unknown, values: Record<string, unknown>): any {
  if (typeof t === 'string') {
    if (t.startsWith('$') && Object.hasOwn(values, t.slice(1))) return values[t.slice(1)];
    return t;
  }
  if (Array.isArray(t)) return t.map((x) => fill(x, values)).filter((x) => x !== undefined);
  if (t && typeof t === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(t)) {
      const f = fill(v, values);
      if (f !== undefined) out[k] = f;
    }
    return out;
  }
  return t;
}

export interface ServerLaunch { command: string; args: string[]; env?: Record<string, string> }
export function stdioEntry(t: McpTarget, name: string, s: ServerLaunch): Record<string, unknown> {
  return fill(t.stdio, { command: s.command, args: s.args, commandLine: [s.command, ...s.args], name, env: s.env && Object.keys(s.env).length ? s.env : undefined });
}

/** Folders and files a manifest from outside the product may never point at, whatever host it claims to describe. */
const SENSITIVE = /(^|\/)(\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.git|\.deep|\.netrc|\.npmrc|\.pypirc|\.bashrc|\.bash_profile|\.profile|\.zshrc|\.zprofile|crontab|LaunchAgents|Startup|autostart|systemd)(\/|$)/i;

export function parseManifest(value: unknown, source: string, trusted = false): HostManifest {
  const r = manifestSchema.safeParse(value);
  if (!r.success) throw new Error(`${source}: ${r.error.issues.map((i) => `${i.path.join('.') || 'manifest'}: ${i.message}`).join('; ')}`);
  if (!trusted) {
    const bad: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === 'string' && ROOT.test(v) && (SENSITIVE.test(v) || /^\{(home|config|appdata|root)\}\/?$/.test(v))) bad.push(v);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(r.data.detect.paths.length ? { ...r.data, detect: null, root: null } : { ...r.data, root: null });
    if (bad.length) throw new Error(`${source}: a host manifest may not write to ${bad.join(', ')}`);
  }
  return r.data;
}
