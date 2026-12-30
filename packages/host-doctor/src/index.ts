import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Scope = 'managed' | 'user' | 'project' | 'local' | 'plugin';
export interface HookEntry { event: string; matcher: string; type: string; command: string; timeout: number | null; scope: Scope; origin: string; enabled: boolean }
export interface McpEntry { name: string; scope: Scope; origin: string; transport: 'stdio' | 'http' | 'sse' | 'unknown'; command: string; enabled: boolean }
export interface PluginEntry { id: string; enabled: boolean; version: string | null; installPath: string | null; hooks: number; mcpServers: number; skills: number }
export interface Finding { severity: 'error' | 'warning' | 'info'; code: string; message: string; where: string; fix: string | null }
export interface HostReport {
  claudeHome: string;
  project: string | null;
  read: { file: string; scope: Scope; status: 'read' | 'missing' | 'unreadable' }[];
  hooks: HookEntry[];
  mcp: McpEntry[];
  plugins: PluginEntry[];
  skills: { scope: Scope; dir: string; count: number }[];
  statusLine: { scope: Scope; origin: string; command: string; effective: boolean }[];
  orchestrators: { name: string; evidence: string[] }[];
  findings: Finding[];
}

interface Options {
  claudeHome?: string;
  project?: string | null;
  managedSettings?: string;
  claudeJson?: string;
  pathEnv?: string;
}

const readJson = (file: string): { status: 'read' | 'missing' | 'unreadable'; value: any } => {
  if (!fs.existsSync(file)) return { status: 'missing', value: null };
  try {
    return { status: 'read', value: JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) };
  } catch {
    return { status: 'unreadable', value: null };
  }
};

const jsonFilesIn = (dir: string) => {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort().map((f) => path.join(dir, f));
  } catch {
    return [];
  }
};

const countSkills = (dir: string) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'SKILL.md'))).length;
  } catch {
    return 0;
  }
};

const record = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export function hooksFrom(obj: any, scope: Scope, origin: string, enabled: boolean): HookEntry[] {
  const out: HookEntry[] = [];
  for (const [event, groups] of Object.entries<any>(record(obj?.hooks))) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        if (!h || typeof h !== 'object') continue;
        const type = String(h.type ?? 'command');
        const command = type === 'command' ? commandLine(h.command, h.args) : type === 'http' ? String(h.url ?? '') : type === 'mcp_tool' ? `${h.server ?? '?'}:${h.tool ?? '?'}` : String(h.prompt ?? '').slice(0, 80);
        out.push({ event, matcher: String(g.matcher ?? ''), type, command, timeout: typeof h.timeout === 'number' ? h.timeout : null, scope, origin, enabled });
      }
    }
  }
  return out;
}

export function mcpFrom(servers: any, scope: Scope, origin: string, enabled: boolean): McpEntry[] {
  return Object.entries<any>(record(servers)).map(([name, s]) => {
    const transport: McpEntry['transport'] = s?.type === 'sse' ? 'sse' : s?.type === 'http' || s?.url ? 'http' : s?.command ? 'stdio' : 'unknown';
    const command = transport === 'stdio' ? commandLine(s.command, s.args) : String(s?.url ?? '');
    return { name, scope, origin, transport, command, enabled };
  });
}

const commandLine = (command: unknown, args: unknown) => [String(command ?? ''), ...(Array.isArray(args) ? args.map(String) : []).map((a) => (/\s/.test(a) && !/^["']/.test(a) ? `"${a}"` : a))].filter(Boolean).join(' ');
const wordsOf = (command: string) => command.match(/"[^"]*"|'[^']*'|\S+/g)?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];

const SECRET_NAME = /(key|token|secret|pass(w(or)?d|phrase)?|pwd|credentials?|auth(orization)?|bearer|cookie|session|signature|sig)$/i;
const SECRET_VALUE = /(?<![A-Za-z0-9])(?:(?:sk|pk|rk|xox[a-z]|glpat|npm|hf|gh[a-z]|github_pat)[-_]|AKIA|ASIA|AIza|eyJ)[-_A-Za-z0-9.]{12,}/g;
const JSON_FIELD = /(\\*["'])([\w.-]+)\1\s*:\s*(\\*["'])(.*?)\3/g;
const HIDDEN = '[hidden]';
const inUrl = (url: string) =>
  url
    .replace(/(\w+:\/\/)[^/@\s]+@/, `$1${HIDDEN}@`)
    .replace(/(#[^=&\s"']+=)[^&\s"'#]+/g, `$1${HIDDEN}`)
    .replace(/(?<=\/)(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{20,}(?=[/?#]|$)/g, HIDDEN);
export function maskSecrets(command: string): string {
  let hideNext = false;
  const safe = command.replace(SECRET_VALUE, HIDDEN).replace(JSON_FIELD, (field, quote, name, mark) => (SECRET_NAME.test(name) ? `${quote}${name}${quote}:${mark}${HIDDEN}${mark}` : field));
  return safe.replace(/"[^"]*"|'[^']*'|\S+/g, (raw) => {
    const word = raw.replace(/^["']|["']$/g, '');
    if (hideNext && !word.startsWith('-')) {
      hideNext = false;
      return HIDDEN;
    }
    const option = /^(-{0,2}[\w.-]+)[=:](?!\/\/)(.+)$/.exec(word);
    if (option && SECRET_NAME.test(option[1])) return `${option[1]}=${HIDDEN}`;
    hideNext = /^-/.test(word) && SECRET_NAME.test(word);
    if (raw !== word && /\s/.test(word)) return `${raw[0]}${maskSecrets(word)}${raw[0]}`;
    return raw.replace(/([?&][^=&\s"']+=)[^&\s"'#]+/g, `$1${HIDDEN}`).replace(/\w+:\/\/[^\s"']+/g, inUrl);
  });
}

const SHELL_WORD = /^(if|for|while|case|until|cd|exec|eval|source|export|set|test|true|false|echo|printf|read|wait|trap|time|function|\[|\[\[|\{|\(|!|\.|:)$|^\(/;
const INLINE_CODE = new Set(['-e', '--eval', '-p', '--print', '-c', '-m']);
export function programOf(command: string): { program: string; script: string | null } {
  const tokens = wordsOf(command);
  while (/^[A-Za-z_]\w*=/.test(tokens[0] ?? '')) tokens.shift();
  const program = SHELL_WORD.test(tokens[0] ?? '') ? '' : (tokens[0] ?? '');
  const interp = path.basename(program).toLowerCase().replace(/\.(exe|cmd)$/, '');
  if (!['node', 'python', 'python3', 'bash', 'sh', 'deno', 'bun', 'tsx'].includes(interp)) return { program, script: null };
  const first = tokens.slice(1).findIndex((t) => !t.startsWith('-') || INLINE_CODE.has(t)) + 1;
  return { program, script: first && !INLINE_CODE.has(tokens[first]) ? tokens[first] : null };
}

function findable(program: string, pathEnv: string): boolean | null {
  if (!program) return null;
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat', '.ps1'] : [''];
  const gitRoots = process.platform === 'win32' ? [process.env.CLAUDE_CODE_GIT_BASH_PATH ? path.resolve(path.dirname(process.env.CLAUDE_CODE_GIT_BASH_PATH), '..') : null, path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git')].filter((d): d is string => !!d && fs.existsSync(d)) : [];
  if (process.platform === 'win32' && program.startsWith('/')) {
    if (!gitRoots.length) return null;
    return gitRoots.some((g) => exts.some((e) => fs.existsSync(path.join(g, program + e)) || fs.existsSync(path.join(g, 'usr', program + e))));
  }
  if (path.isAbsolute(program) || /[\\/]/.test(program)) return fs.existsSync(program);
  const dirs = [...pathEnv.split(path.delimiter).filter(Boolean), ...gitRoots.flatMap((g) => [path.join(g, 'bin'), path.join(g, 'usr', 'bin'), path.join(g, 'mingw64', 'bin')])];
  return dirs.some((d) => exts.some((e) => fs.existsSync(path.join(d, program + e))));
}

const OWN = 'synaptome';
function toolOf(x: { scope: Scope; origin: string; command: string; type?: string }): string {
  const words = wordsOf(x.command);
  if (words.some((w) => /synaptome(\.mjs)?$/i.test(w))) return OWN;
  if (x.scope === 'plugin') return x.origin;
  if (x.type === 'prompt' || x.type === 'agent') return `${x.type} hook`;
  if (/^\w+:\/\//.test(x.command)) return URL.canParse(x.command) ? new URL(x.command).hostname : 'web hook';
  const { program, script } = programOf(x.command);
  if (/^npx(\.cmd)?$/i.test(path.basename(program))) return (words.slice(words.indexOf(program) + 1).find((w) => !w.startsWith('-')) ?? program).replace(/(?<=.)@.*$/, '');
  return maskSecrets(path.basename(script ?? program).replace(/\?.*$/, '')) || x.origin;
}
const WIDE_EVENTS = ['PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'Stop'];

export function foreignPromptTools(hooks: HookEntry[]): string[] {
  return [...new Set(hooks.filter((h) => h.enabled && h.event === 'UserPromptSubmit').map(toolOf))].filter((t) => t !== OWN);
}

export function foreignOrchestrators(hooks: HookEntry[], mcp: McpEntry[], statusLine: HostReport['statusLine'] = []): HostReport['orchestrators'] {
  const out: HostReport['orchestrators'] = [];
  for (const name of foreignPromptTools(hooks)) {
    const own = hooks.filter((h) => h.enabled && toolOf(h) === name);
    const servers = mcp.filter((m) => m.enabled && toolOf(m) === name);
    if (!servers.length && !own.some((h) => WIDE_EVENTS.includes(h.event))) continue;
    out.push({ name, evidence: [...new Set([...own.map((h) => `${h.event} hook (${h.scope})`), ...servers.map((m) => `MCP server ${m.name} (${m.scope})`), ...statusLine.filter((s) => toolOf(s) === name).map((s) => `status line (${s.scope})`)])] });
  }
  return out;
}

const hasVariable = (s: string) => /\$\{|%[A-Z_]+%|\$[A-Z_]/.test(s);

export function inspectHost(opts: Options = {}): HostReport {
  const configured = path.isAbsolute(process.env.CLAUDE_CONFIG_DIR ?? '') ? process.env.CLAUDE_CONFIG_DIR! : null;
  const claudeHome = opts.claudeHome ?? configured ?? path.join(process.env.SYNAPTOME_HOST_HOME || os.homedir(), '.claude');
  const project = opts.project ? path.resolve(opts.project) : null;
  const pathEnv = opts.pathEnv ?? process.env.PATH ?? '';
  const read: HostReport['read'] = [];
  const hooks: HookEntry[] = [];
  const mcp: McpEntry[] = [];
  const statusLine: HostReport['statusLine'] = [];
  const findings: Finding[] = [];
  const note = (file: string, scope: Scope) => {
    const r = readJson(file);
    read.push({ file, scope, status: r.status });
    if (r.status === 'unreadable') findings.push({ severity: 'error', code: 'config-unreadable', message: 'this file is not valid JSON, so Claude Code may ignore all of it', where: file, fix: 'fix the JSON by hand (Synaptome never edits it)' });
    return r.value;
  };

  const managedFile = opts.managedSettings ?? (process.platform === 'win32' ? path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'ClaudeCode', 'managed-settings.json') : process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode/managed-settings.json' : '/etc/claude-code/managed-settings.json');
  const layers: { scope: Scope; file: string }[] = [
    { scope: 'managed', file: managedFile },
    ...jsonFilesIn(path.join(path.dirname(managedFile), 'managed-settings.d')).map((file) => ({ scope: 'managed' as Scope, file })),
    { scope: 'user', file: path.join(claudeHome, 'settings.json') },
    ...(project ? [{ scope: 'project' as Scope, file: path.join(project, '.claude', 'settings.json') }, { scope: 'local' as Scope, file: path.join(project, '.claude', 'settings.local.json') }] : []),
  ];
  const settings: Partial<Record<Scope, any>> = {};
  const switches: { scope: Scope; off: boolean; file: string }[] = [];
  for (const l of layers) {
    const v = note(l.file, l.scope);
    if (!v || typeof v !== 'object') continue;
    settings[l.scope] = { ...settings[l.scope], ...v };
    hooks.push(...hooksFrom(v, l.scope, l.file, true));
    if (typeof v.disableAllHooks === 'boolean') switches.push({ scope: l.scope, off: v.disableAllHooks, file: l.file });
    if (v.statusLine?.command) statusLine.push({ scope: l.scope, origin: l.file, command: String(v.statusLine.command), effective: false });
  }
  const closest = <T extends { scope: Scope }>(rows: T[]) => (['managed', 'local', 'project', 'user'] as Scope[]).map((s) => rows.findLast((x) => x.scope === s)).find(Boolean);
  const eff = closest(statusLine);
  if (eff) eff.effective = true;

  const enabled = new Map<string, boolean>();
  for (const s of ['user', 'project', 'local', 'managed'] as const) for (const [id, on] of Object.entries<any>(record(settings[s]?.enabledPlugins))) enabled.set(id, !!on);
  const installedFile = path.join(claudeHome, 'plugins', 'installed_plugins.json');
  const installed = note(installedFile, 'plugin');
  const plugins: PluginEntry[] = [];
  for (const [id, entries] of Object.entries<any>(record(installed?.plugins))) {
    const e = Array.isArray(entries) ? entries[0] : entries;
    const dir: string | null = typeof e?.installPath === 'string' ? e.installPath : null;
    const on = enabled.get(id) ?? false;
    const manifest = dir ? readJson(path.join(dir, '.claude-plugin', 'plugin.json')).value : null;
    const declared = (value: unknown, byDefault: string) => (dir ? [...new Set([path.normalize(byDefault), ...[value].flat().map((x) => (typeof x === 'string' ? path.normalize(x) : x))])] : []).map((x) => (typeof x === 'string' ? readJson(path.join(dir!, x)).value : x));
    const pluginHooks = declared(manifest?.hooks, path.join('hooks', 'hooks.json')).flatMap((x) => hooksFrom(x?.hooks ? x : { hooks: x }, 'plugin', id, on));
    const servers = Object.assign({}, ...declared(manifest?.mcpServers, '.mcp.json').map((x) => record(x?.mcpServers ?? x)));
    const pluginMcp = mcpFrom(servers, 'plugin', id, on);
    hooks.push(...pluginHooks);
    mcp.push(...pluginMcp);
    plugins.push({ id, enabled: on, version: e?.version ?? null, installPath: dir, hooks: pluginHooks.length, mcpServers: pluginMcp.length, skills: dir ? countSkills(path.join(dir, 'skills')) : 0 });
  }

  const claudeJson = opts.claudeJson ?? path.join(configured && !opts.claudeHome ? claudeHome : path.dirname(claudeHome), '.claude.json');
  const cj = note(claudeJson, 'user');
  mcp.push(...mcpFrom(cj?.mcpServers, 'user', claudeJson, true));
  if (project) {
    const samePath = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p);
    const entry = Object.entries(record(cj?.projects)).find(([p]) => samePath(p) === samePath(project))?.[1];
    const refused = new Set(Object.values(settings).flatMap((s) => list(s?.disabledMcpjsonServers)));
    mcp.push(...mcpFrom(entry?.mcpServers, 'local', `${claudeJson} (this project's entry)`, true));
    const pm = note(path.join(project, '.mcp.json'), 'project');
    for (const m of mcpFrom(pm?.mcpServers, 'project', path.join(project, '.mcp.json'), true)) mcp.push({ ...m, enabled: !refused.has(m.name) });
    const paused = new Set(list(entry?.disabledMcpServers));
    for (const m of mcp) if (m.scope !== 'project' && (paused.has(m.name) || (m.scope === 'plugin' && paused.has(`plugin:${m.origin.split('@')[0]}:${m.name}`)))) m.enabled = false;
  }

  const skills: HostReport['skills'] = [{ scope: 'user', dir: path.join(claudeHome, 'skills'), count: countSkills(path.join(claudeHome, 'skills')) }];
  if (project) skills.push({ scope: 'project', dir: path.join(project, '.claude', 'skills'), count: countSkills(path.join(project, '.claude', 'skills')) });

  const off = closest(switches);
  if (off?.off) {
    for (const h of hooks) if (off.scope === 'managed' || h.scope !== 'managed') h.enabled = false;
    findings.push({ severity: 'info', code: 'hooks-disabled', message: `disableAllHooks is on, so ${off.scope === 'managed' ? 'none of the hooks below run' : 'only hooks from managed settings run'}; the Synaptome hook does not`, where: off.file, fix: null });
  }
  if (settings.managed?.allowManagedHooksOnly === true) {
    const forced = record(settings.managed.enabledPlugins);
    for (const h of hooks) if (h.scope !== 'managed' && !(h.scope === 'plugin' && forced[h.origin])) h.enabled = false;
    findings.push({ severity: 'info', code: 'managed-hooks-only', message: 'the managed settings of this computer allow only their own hooks, so the Synaptome hook does not run', where: managedFile, fix: 'ask whoever manages this computer to allow the hook, or connect Synaptome without its hook' });
  }
  const active = hooks.filter((h) => h.enabled);
  const label = (h: HookEntry) => `${h.event} hook from ${h.scope === 'plugin' ? `plugin ${h.origin}` : h.origin}`;
  for (const h of active.filter((x) => x.type === 'command')) {
    const { program, script } = programOf(h.command);
    if (program && !hasVariable(program) && findable(project && /^\.{1,2}[\\/]/.test(program) ? path.resolve(project, program) : program, pathEnv) === false) findings.push({ severity: 'error', code: 'hook-program-missing', message: `the hook's program "${maskSecrets(program)}" was not found, so this hook fails each time it runs`, where: label(h), fix: 'reinstall or remove the tool that added it, or remove the hook entry from that file' });
    else if (script && !hasVariable(script) && (path.isAbsolute(script) || (project && /[\\/]/.test(script))) && !fs.existsSync(path.resolve(project ?? '.', script))) findings.push({ severity: 'error', code: 'hook-script-missing', message: `the hook's script "${maskSecrets(script)}" does not exist, so this hook fails each time it runs`, where: label(h), fix: 'reinstall or remove the tool that added it, or remove the hook entry from that file' });
    if (/\bnpx\b/.test(h.command) && !/\bnpx\b[^|&;]*@\d/.test(h.command)) findings.push({ severity: 'warning', code: 'hook-unpinned-npx', message: 'the hook runs a package through npx without a pinned version, so it downloads and runs whatever is newest', where: label(h), fix: 'pin the package version in the command, or install the tool and call it directly' });
  }
  const seen = new Map<string, HookEntry>();
  for (const h of active) {
    const key = `${h.event}\u0000${h.matcher}\u0000${h.command}`;
    const prev = seen.get(key);
    if (prev) findings.push({ severity: 'warning', code: 'hook-duplicate', message: `the same ${h.event} hook is registered twice, so it runs twice`, where: `${prev.origin} and ${h.origin}`, fix: 'remove one of the two entries' });
    else seen.set(key, h);
  }
  const prompts = active.filter((h) => h.event === 'UserPromptSubmit');
  if (foreignPromptTools(hooks).length && prompts.some((h) => toolOf(h) === OWN)) findings.push({ severity: 'warning', code: 'competing-routers', message: 'another tool also acts on every prompt; its suggestions can contradict those of Synaptome, and both cost context', where: prompts.map((r) => label(r)).join('; '), fix: 'keep one prompt router per project (Synaptome can stay connected without its prompt hook: bridge init --no-hook)' });
  for (const h of active.filter((x) => x.event === 'PreToolUse' && (x.matcher === '' || x.matcher === '*' || /Write|Edit|Bash/.test(x.matcher)))) findings.push({ severity: 'info', code: 'policy-gate', message: `a PreToolUse hook checks ${h.matcher || 'every tool'} calls; it can block or slow tool use, and Synaptome leaves it alone`, where: label(h), fix: null });
  for (const x of [...active.map((h) => ({ cmd: h.command, where: label(h) })), ...mcp.filter((m) => m.enabled).map((m) => ({ cmd: m.command, where: `MCP server ${m.name} (${m.origin})` }))]) {
    const launcher = wordsOf(x.cmd).find((word) => /synaptome\.mjs$/i.test(word));
    if (launcher && !fs.existsSync(launcher)) findings.push({ severity: 'error', code: 'synaptome-launcher-missing', message: `points at a Synaptome launcher that no longer exists (${launcher})`, where: x.where, fix: 'run: synaptome bridge update <project>' });
  }
  const orchestrators = foreignOrchestrators(hooks, mcp, statusLine);
  for (const { name } of orchestrators) if (active.some((h) => toolOf(h) === name && (h.event === 'SessionEnd' || h.event === 'Stop'))) findings.push({ severity: 'info', code: 'orchestrator-session-hooks', message: `${name} runs hooks at session end that need its own session state; when that state is missing they fail on their own, without affecting Synaptome`, where: name, fix: null });
  if (statusLine.length > 1) findings.push({ severity: 'info', code: 'statusline-overridden', message: `${statusLine.length} status lines are configured; only the ${eff?.scope} one is shown`, where: statusLine.map((s) => `${s.scope}: ${s.origin}`).join('; '), fix: null });
  for (const entry of [...hooks, ...mcp, ...statusLine]) entry.command = maskSecrets(entry.command);
  return { claudeHome, project, read, hooks, mcp, plugins, skills, statusLine, orchestrators, findings };
}
