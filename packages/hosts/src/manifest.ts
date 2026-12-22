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
const location = z.string().max(300).refine((s) => ROOT.test(s), 'must start with {project}, {home}, {config}, {appdata} or {root}').refine((s) => !s.split('/').some((x) => x === '..' || x === '.' || /[. ]$/.test(x)) && !/[\\\0*?"<>|:~]/.test(s), 'must be a plain relative path without "..", ":", "~" or a name that ends with a dot');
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
  /** Lists in which the host itself keeps the person's approval of a server by name. Disconnecting takes Synaptome's name out,
   *  so that a later server of the same name is asked about again. */
  approvals: z.array(z.object({ file: perOs, key: z.array(z.string().min(1).max(60)).min(1).max(4) }).strict()).max(4).optional(),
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

/** Names no host of a person's own may use as its folder: secrets, shells, version control, editors and the built-in hosts. */
const TAKEN = /^\.?(ssh|gnupg|aws|azure|kube|docker|git|deep|github|gitlab|netrc|npmrc|pypirc|bashrc|bash_profile|profile|zshrc|zprofile|vscode|idea|husky|config|local|cache|npm|claude|codex|gemini|cursor|copilot|cline|clinerules|continue|devin|windsurf|codeium|kiro|amp|openclaw|hermes|grok|qwen|kilo|kilocode|factory|pi|junie|kimi-code|zed|crush|warp|opencode|goose|roo|agent|agents|launchagents|startup|autostart|systemd|synaptome)$/i;
/** Places several hosts share by agreement; a host of a person's own may use them too. */
const SHARED = new Set(['{project}/.agents/skills', '{home}/.agents/skills', '{project}/AGENTS.md', '{project}/.mcp.json']);
const ACTIVE_KEY = /command|cmd|args?$|exec|run|script|shell|bash|powershell|program|binary|entry/i;

/** Problems of a manifest that did not come with the product. It may describe a place; it may not choose what runs there. */
function outsideProblems(m: HostManifest): string[] {
  const bad: string[] = [];
  const names = new Set([m.id, ...m.detect.programs].map((x) => x.toLowerCase()));
  const own = (loc: string): boolean => {
    if (SHARED.has(loc)) return true;
    const [head, ...rest] = loc.split('/');
    if (head === '{root}') return !!m.root && rest.length > 0 && [forOs(m.root.path, 'win32'), forOs(m.root.path, 'darwin'), forOs(m.root.path, 'linux')].every((r) => !r || (r.split('/')[0] !== '{root}' && own(`${r}/x`)));
    const folder = rest[0] ?? '';
    return rest.length > 1 && names.has(folder.replace(/^\./, '').toLowerCase()) && !TAKEN.test(folder);
  };
  const places: unknown[] = [m.root?.path && Object.values(typeof m.root.path === 'string' ? { x: m.root.path } : m.root.path).map((r) => `${r}/x`), m.mcp, m.skills, m.instructions, m.agents, m.commands, m.hooks, m.approvals];
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      if (ROOT.test(v) && !own(v)) bad.push(`it may not write to ${v} (only to a folder named after the host, .agents/skills, AGENTS.md or .mcp.json)`);
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  places.forEach(walk);
  if (m.root?.env) bad.push('it may not take its folder from an environment variable');
  const template = (v: unknown, k = ''): void => {
    if (typeof v === 'string') {
      if (ACTIVE_KEY.test(k) && !/^\$(command|args|commandLine|hook|observe)$/.test(v)) bad.push(`"${k}" may only be a placeholder such as $command, not "${v.slice(0, 40)}"`);
      else if (!v.startsWith('$') && !/^[\w .-]{0,40}$/.test(v)) bad.push(`the value "${v.slice(0, 40)}" is not a plain word`);
    } else if (Array.isArray(v)) v.forEach((x) => template(x, k));
    else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) template(x, x && typeof x === 'object' && !Array.isArray(x) ? '' : kk);
  };
  for (const s of ['project', 'user'] as const) {
    template(m.mcp?.[s]?.stdio);
    template(m.mcp?.[s]?.remote);
    template(m.hooks?.[s]?.item);
    template(m.hooks?.[s]?.create);
    if (m.hooks?.[s]?.observe) bad.push('observation hooks are for built-in hosts');
  }
  return [...new Set(bad)];
}

export function parseManifest(value: unknown, source: string, trusted = false): HostManifest {
  const r = manifestSchema.safeParse(value);
  if (!r.success) throw new Error(`${source}: ${r.error.issues.map((i) => `${i.path.join('.') || 'manifest'}: ${i.message}`).join('; ')}`);
  const bad = trusted ? [] : outsideProblems(r.data);
  if (bad.length) throw new Error(`${source}: ${bad.join('; ')}`);
  return r.data;
}
