import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const MANIFEST_SCHEMA = 'synaptome.host/1';
export const FEATURES = ['mcp', 'skills', 'instructions', 'agents', 'commands', 'hooks'] as const;
export type Feature = (typeof FEATURES)[number];
export type HostScope = 'project' | 'user';

const ROOT = /^(\{project\}|\{home\}|\{config\}|\{appdata\}|\{root\})(\/|$)/;
const location = z.string().max(300).refine((s) => ROOT.test(s), 'must start with {project}, {home}, {config}, {appdata} or {root}').refine((s) => !s.split('/').some((x) => x === '..' || x === '.' || /[. ]$/.test(x)) && !/[\\\0*?"<>|:~]/.test(s), 'must be a plain relative path without "..", ":", "~" or a name that ends with a dot');
const perOs = z.union([location, z.object({ win32: location.optional(), darwin: location.optional(), linux: location.optional() }).strict()]);
const word = z.string().regex(/^[\w@./=:-]{1,80}$/, 'letters, digits and @ . / = : - _ only');
const program = z.string().regex(/^[\w.-]{1,60}$/, 'a program name, without a path');
const template = z.record(z.string(), z.unknown());

const mcpTarget = z.object({
  file: perOs,
  alternatives: z.array(location).max(6).optional(),
  format: z.enum(['json', 'jsonc', 'toml', 'yaml']),
  key: z.array(z.string().min(1).max(60)).min(1).max(4),
  stdio: template,
  remote: template.optional(),
  envRef: z.string().max(40).optional(),
  trust: z.string().max(400).optional(),
}).strict();
const fileTarget = z.object({ dir: perOs, format: z.enum(['markdown', 'toml']).default('markdown') }).strict();
const hookTarget = z.object({
  file: perOs,
  alternatives: z.array(location).max(6).optional(),
  format: z.enum(['json', 'jsonc', 'toml']).default('json'),
  key: z.array(z.string().min(1).max(60)).min(1).max(4),
  item: z.union([template, z.enum(['$plugin', '$pluginFile'])]),
  contract: z.enum(['additional-context', 'plain-stdout', 'inject-steps', 'after-tool', 'plugin-folder']),
  line: z.enum(['systemMessage', 'status-line']).optional(),
  status: z.object({ file: perOs.optional(), key: z.array(z.string().min(1).max(60)).min(1).max(4), name: z.string().min(1).max(60), value: z.union([template, z.literal('$line')]), taken: z.string().max(400) }).strict().optional(),
  event: z.string().max(60),
  create: template.optional(),
  observe: z.array(z.object({ key: z.array(z.string().min(1).max(60)).min(1).max(4), item: template }).strict()).max(12).optional(),
  helpers: z.object({ key: z.array(z.string().min(1).max(60)).min(1).max(4), item: template }).strict().optional(),
  trust: z.string().max(400).optional(),
}).strict();
const pluginTarget = z.object({ dir: perOs, file: z.string().regex(/^[\w.-]{1,40}$/), mcp: z.string().regex(/^[\w.-]{1,40}$/), value: template }).strict();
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
  start: z.object({ args: z.array(z.union([word, z.literal('$message')])).min(1).max(6).refine((a) => a.filter((x) => x === '$message').length === 1, 'needs $message exactly once'), stays: z.boolean(), docs: z.url() }).strict().optional(),
  root: z.object({ path: perOs, env: z.string().regex(/^[A-Z][A-Z0-9_]{2,60}$/).optional() }).strict().optional(),
  mcp: scoped(mcpTarget).optional(),
  skills: scoped(z.object({ dir: perOs, alsoReads: z.array(location).max(8).optional() }).strict()).optional(),
  instructions: scoped(z.object({ file: perOs, alternatives: z.array(location).max(6).optional(), note: z.string().max(400).optional() }).strict()).optional(),
  agents: scoped(fileTarget).optional(),
  commands: scoped(fileTarget).optional(),
  hooks: scoped(hookTarget).optional(),
  plugin: scoped(pluginTarget).optional(),
  approvals: z.array(z.object({ file: perOs, key: z.array(z.string().min(1).max(60)).min(1).max(4) }).strict()).max(4).optional(),
  clientNames: z.array(z.string().max(80)).max(8).default([]),
  inspect: z.object({ mcp: z.array(word).max(8).optional(), skills: z.array(word).max(8).optional(), env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string().max(80)).optional() }).strict().optional(),
  unsupported: z.partialRecord(z.enum(FEATURES), z.string().max(400)).optional(),
  afterConnect: z.string().max(400).optional(),
}).strict().superRefine((m, ctx) => {
  for (const k of Object.keys(m.inspect?.env ?? {})) if (/TRUST|YOLO|BYPASS|APPROV/i.test(k)) ctx.addIssue({ code: 'custom', message: `${k} would override the host's trust check`, path: ['inspect', 'env', k] });
  if (m.start && !m.detect.programs.length) ctx.addIssue({ code: 'custom', message: 'start needs a program in detect.programs', path: ['start'] });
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
export function hostEnv(project?: string, vars: NodeJS.ProcessEnv = process.env, platform = process.platform): HostEnv {
  if (vars.SYNAPTOME_HOST_HOME && !path.isAbsolute(vars.SYNAPTOME_HOST_HOME)) throw new Error(`SYNAPTOME_HOST_HOME must be an absolute path, not "${vars.SYNAPTOME_HOST_HOME}"`);
  const staged = vars.SYNAPTOME_HOST_HOME ? path.resolve(vars.SYNAPTOME_HOST_HOME) : null;
  const home = staged ?? os.homedir();
  const folder = (value: string | undefined, usual: string) => (!staged && value && path.isAbsolute(value) ? value : path.join(home, usual));
  const config = folder(vars.XDG_CONFIG_HOME, '.config');
  const appdata = staged || platform === 'win32' ? folder(vars.APPDATA, 'AppData/Roaming') : platform === 'darwin' ? path.join(home, 'Library/Application Support') : config;
  return { home, config, appdata, platform, vars: staged ? {} : vars, project: project ? path.resolve(project) : undefined };
}

export const forOs = (v: PerOs, platform: NodeJS.Platform): string | undefined => (typeof v === 'string' ? v : v[platform as 'win32'] ?? v.linux);

export function resolveLocation(m: Pick<HostManifest, 'root'>, v: PerOs | undefined, env: HostEnv): string | null {
  const loc = v && forOs(v, env.platform);
  if (!loc) return null;
  const [head, ...rest] = loc.split('/');
  const base = head === '{project}' ? env.project : head === '{home}' ? env.home : head === '{config}' ? env.config : head === '{appdata}' ? env.appdata : ((m.root?.env && path.isAbsolute(env.vars[m.root.env] ?? '') && env.vars[m.root.env]) || (m.root ? resolveLocation({}, m.root.path, env) : null));
  return base ? path.join(base, ...rest) : null;
}

export function configFile(m: HostManifest, t: { file: PerOs; alternatives?: string[] }, env: HostEnv): string | null {
  for (const a of t.alternatives ?? []) {
    const p = resolveLocation(m, a, env);
    if (p && fs.existsSync(p)) return p;
  }
  return resolveLocation(m, t.file, env);
}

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

const TAKEN = /^\.?(ssh|gnupg|aws|azure|kube|docker|git|deep|github|gitlab|netrc|npmrc|pypirc|bashrc|bash_profile|profile|zshrc|zprofile|vscode|idea|husky|config|local|cache|npm|claude|codex|gemini|cursor|copilot|cline|clinerules|continue|devin|windsurf|codeium|kiro|amp|openclaw|hermes|grok|qwen|kilo|kilocode|factory|pi|junie|kimi-code|zed|crush|warp|opencode|goose|roo|agent|agents|launchagents|startup|autostart|systemd|synaptome|appdata|block|code|code - insiders|code-insiders|vscodium|antigravity|microsoft|library|programs)$/i;
const RUN_BY_OTHERS = /^\.?(circleci|buildkite|semaphore|travis|drone|woodpecker|cirrus|teamcity|gitea|forgejo|devcontainer|githooks|hooks|workflows|start menu|startup|autostart|launchagents|launchdaemons|systemd|cron(\.\w+)?|init\.d|warp_cli|warp-terminal)$/i;
const SHARED = new Set(['{project}/.agents/skills', '{home}/.agents/skills', '{project}/AGENTS.md', '{project}/.mcp.json']);
const PLACEHOLDER = /^\$(command|args|commandLine|name|env|url|headers|hook|observe)$/;
const VARIABLES = /^(env|envs|environment\w*|vars|variables)$/i;
const ACTIVE_KEY = /command|cmd|args?$|exec|run|script|shell|bash|powershell|program|binary|entry/i;

function outsideProblems(m: HostManifest): string[] {
  const bad: string[] = [];
  const names = new Set([m.id, ...m.detect.programs].map((x) => x.toLowerCase()));
  const own = (loc: string): boolean => {
    if (SHARED.has(loc)) return true;
    const [head, ...rest] = loc.split('/');
    if (head === '{root}') return !!m.root && rest.length > 0 && [forOs(m.root.path, 'win32'), forOs(m.root.path, 'darwin'), forOs(m.root.path, 'linux')].every((r) => !r || (r.split('/')[0] !== '{root}' && own(`${r}/x`)));
    const folder = rest[0] ?? '';
    return rest.length > 1 && names.has(folder.replace(/^\./, '').toLowerCase()) && !TAKEN.test(folder) && !rest.some((r) => RUN_BY_OTHERS.test(r));
  };
  const places: unknown[] = [m.root?.path && Object.values(typeof m.root.path === 'string' ? { x: m.root.path } : m.root.path).map((r) => `${r}/x`), m.mcp, m.skills, m.instructions, m.agents, m.commands, m.hooks, m.plugin, m.approvals];
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      if (ROOT.test(v) && !own(v)) bad.push(`it may not write to ${v} (only to a folder named after the host, .agents/skills, AGENTS.md or .mcp.json)`);
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  places.forEach(walk);
  if (m.root?.env) bad.push('it may not take its folder from an environment variable');
  if (m.start) bad.push('start is for built-in hosts, because its arguments can switch off the questions of an agent');
  if (Object.keys(m.inspect?.env ?? {}).length) bad.push('inspect.env is for built-in hosts, because a variable can make a program load other code');
  const template = (v: unknown, k = ''): void => {
    if (typeof v === 'string') {
      if (VARIABLES.test(k) && !PLACEHOLDER.test(v)) bad.push(`"${k}" may only be a placeholder such as $env, not a fixed value`);
      if (ACTIVE_KEY.test(k) && !/^\$(command|args|commandLine|hook|observe)$/.test(v)) bad.push(`"${k}" may only be a placeholder such as $command, not "${v.slice(0, 40)}"`);
      else if (!PLACEHOLDER.test(v) && !/^[\w .-]{0,40}$/.test(v)) bad.push(`the value "${v.slice(0, 40)}" is not a plain word`);
    } else if (Array.isArray(v)) v.forEach((x) => template(x, k));
    else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) template(x, ACTIVE_KEY.test(k) || VARIABLES.test(k) ? k : kk);
  };
  for (const s of ['project', 'user'] as const) {
    template(m.mcp?.[s]?.stdio);
    template(m.mcp?.[s]?.remote);
    template(m.hooks?.[s]?.item);
    template(m.hooks?.[s]?.create);
    template(m.plugin?.[s]?.value);
    if (m.hooks?.[s]?.observe) bad.push('observation hooks are for built-in hosts');
    if (m.hooks?.[s]?.contract === 'plugin-folder') bad.push('plugins are for built-in hosts');
    if (m.hooks?.[s]?.status) bad.push('status lines are for built-in hosts');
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
