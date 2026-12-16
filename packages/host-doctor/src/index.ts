import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Host Integration Doctor (plan NG, M1). A read-only map of everything that shapes a Claude Code session in a project:
 * hooks, MCP servers, skill folders, plugins and the status line, each with its scope and the file it comes from, plus
 * findings with a suggested, reversible fix. It reads configuration files only: it never runs a hook, never changes a
 * file, and never prints environment values (MCP entries can hold tokens).
 */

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
  /** Managed (enterprise) settings file; read when it exists. */
  managedSettings?: string;
  /** User-level MCP file (Claude Code keeps it next to the .claude folder). */
  claudeJson?: string;
  /** PATH used to resolve hook programs (defaults to the process PATH). */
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

const countSkills = (dir: string) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'SKILL.md'))).length;
  } catch {
    return 0;
  }
};

/** Hooks as written in a settings file or a plugin's hooks.json: { hooks: { Event: [{ matcher, hooks: [...] }] } }. */
function hooksFrom(obj: any, scope: Scope, origin: string, enabled: boolean): HookEntry[] {
  const out: HookEntry[] = [];
  for (const [event, groups] of Object.entries<any>(obj?.hooks ?? {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const type = String(h?.type ?? 'command');
        const command = type === 'command' ? String(h.command ?? [h.command, ...(h.args ?? [])].filter(Boolean).join(' ')) : type === 'http' ? String(h.url ?? '') : type === 'mcp_tool' ? `${h.server ?? '?'}:${h.tool ?? '?'}` : String(h.prompt ?? '').slice(0, 80);
        out.push({ event, matcher: String(g.matcher ?? ''), type, command, timeout: typeof h.timeout === 'number' ? h.timeout : null, scope, origin, enabled });
      }
    }
  }
  return out;
}

function mcpFrom(servers: any, scope: Scope, origin: string, enabled: boolean): McpEntry[] {
  return Object.entries<any>(servers ?? {}).map(([name, s]) => {
    const transport: McpEntry['transport'] = s?.type === 'sse' ? 'sse' : s?.type === 'http' || s?.url ? 'http' : s?.command ? 'stdio' : 'unknown';
    // Commands and URLs only; `env` and `headers` are never read into the report.
    const command = transport === 'stdio' ? [s.command, ...(Array.isArray(s.args) ? s.args : [])].join(' ') : String(s?.url ?? '');
    return { name, scope, origin, transport, command, enabled };
  });
}

/** The program a hook command starts, and the script it hands to an interpreter, as far as they can be told. */
export function programOf(command: string): { program: string; script: string | null } {
  const tokens = command.match(/"[^"]*"|'[^']*'|\S+/g)?.map((t) => t.replace(/^["']|["']$/g, '')) ?? [];
  const program = tokens[0] ?? '';
  const interp = path.basename(program).toLowerCase().replace(/\.(exe|cmd)$/, '');
  if (!['node', 'python', 'python3', 'bash', 'sh', 'deno', 'bun', 'tsx'].includes(interp)) return { program, script: null };
  // Inline code (`node -e "…"`, `bash -c "…"`, `python -c "…"`) has no script file to check.
  if (tokens.slice(1).some((t) => ['-e', '--eval', '-p', '--print', '-c'].includes(t))) return { program, script: null };
  return { program, script: tokens.slice(1).find((t) => !t.startsWith('-')) ?? null };
}

/**
 * Whether a program can be found, or null when that cannot be told. On Windows Claude Code runs hook commands through
 * Git Bash when it is installed, so POSIX paths such as /bin/bash and bare names are also looked up in Git's folders.
 */
function findable(program: string, pathEnv: string): boolean | null {
  if (!program) return null;
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat', '.ps1'] : [''];
  const gitRoots = process.platform === 'win32' ? [process.env.CLAUDE_CODE_GIT_BASH_PATH ? path.resolve(path.dirname(process.env.CLAUDE_CODE_GIT_BASH_PATH), '..') : null, path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git')].filter((d): d is string => !!d && fs.existsSync(d)) : [];
  if (process.platform === 'win32' && program.startsWith('/')) {
    if (!gitRoots.length) return null; // a POSIX path on Windows without Git Bash: cannot be told from here
    return gitRoots.some((g) => exts.some((e) => fs.existsSync(path.join(g, program + e)) || fs.existsSync(path.join(g, 'usr', program + e))));
  }
  if (path.isAbsolute(program) || /[\\/]/.test(program)) return fs.existsSync(program);
  const dirs = [...pathEnv.split(path.delimiter).filter(Boolean), ...gitRoots.flatMap((g) => [path.join(g, 'bin'), path.join(g, 'usr', 'bin'), path.join(g, 'mingw64', 'bin')])];
  return dirs.some((d) => exts.some((e) => fs.existsSync(path.join(d, program + e))));
}

const ORCHESTRATORS: [string, RegExp][] = [['Ruflo / Claude Flow', /\b(ruflo|claude-flow|claude_flow|ruv-swarm|flow-nexus)\b/i]];
const hasVariable = (s: string) => /\$\{|%[A-Z_]+%|\$[A-Z_]/.test(s);

export function inspectHost(opts: Options = {}): HostReport {
  const claudeHome = opts.claudeHome ?? path.join(os.homedir(), '.claude');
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

  // Settings layers. Precedence for single values such as the status line: managed > local > project > user.
  const managedFile = opts.managedSettings ?? (process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'ClaudeCode', 'managed-settings.json') : process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode/managed-settings.json' : '/etc/claude-code/managed-settings.json');
  const layers: { scope: Scope; file: string }[] = [
    { scope: 'managed', file: managedFile },
    { scope: 'user', file: path.join(claudeHome, 'settings.json') },
    ...(project ? [{ scope: 'project' as Scope, file: path.join(project, '.claude', 'settings.json') }, { scope: 'local' as Scope, file: path.join(project, '.claude', 'settings.local.json') }] : []),
  ];
  const settings: Partial<Record<Scope, any>> = {};
  for (const l of layers) {
    const v = note(l.file, l.scope);
    settings[l.scope] = v;
    if (!v) continue;
    hooks.push(...hooksFrom(v, l.scope, l.file, true));
    if (v.statusLine?.command) statusLine.push({ scope: l.scope, origin: l.file, command: String(v.statusLine.command), effective: false });
  }
  const eff = (['managed', 'local', 'project', 'user'] as Scope[]).map((s) => statusLine.find((x) => x.scope === s)).find(Boolean);
  if (eff) eff.effective = true;

  // Plugins: enabled per settings (later layers override earlier ones), installed per installed_plugins.json (v2).
  const enabled = new Map<string, boolean>();
  for (const s of ['user', 'project', 'local'] as const) for (const [id, on] of Object.entries<any>(settings[s]?.enabledPlugins ?? {})) enabled.set(id, !!on);
  const installedFile = path.join(claudeHome, 'plugins', 'installed_plugins.json');
  const installed = readJson(installedFile);
  read.push({ file: installedFile, scope: 'plugin', status: installed.status });
  const plugins: PluginEntry[] = [];
  for (const [id, entries] of Object.entries<any>(installed.value?.plugins ?? {})) {
    const e = Array.isArray(entries) ? entries[0] : entries;
    const dir: string | null = e?.installPath ?? null;
    const on = enabled.get(id) ?? false;
    const manifest = dir ? readJson(path.join(dir, '.claude-plugin', 'plugin.json')).value : null;
    const hookObj = manifest?.hooks && typeof manifest.hooks === 'object' ? { hooks: manifest.hooks } : dir ? readJson(typeof manifest?.hooks === 'string' ? path.join(dir, manifest.hooks) : path.join(dir, 'hooks', 'hooks.json')).value : null;
    const pluginHooks = hooksFrom(hookObj, 'plugin', id, on);
    const mcpFile = dir ? readJson(path.join(dir, '.mcp.json')).value : null;
    const mcpObj = manifest?.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : (mcpFile?.mcpServers ?? mcpFile);
    const pluginMcp = mcpFrom(mcpObj, 'plugin', id, on);
    hooks.push(...pluginHooks);
    mcp.push(...pluginMcp);
    plugins.push({ id, enabled: on, version: e?.version ?? null, installPath: dir, hooks: pluginHooks.length, mcpServers: pluginMcp.length, skills: dir ? countSkills(path.join(dir, 'skills')) : 0 });
  }

  // MCP servers: user and local scopes live in ~/.claude.json; project scope in <project>/.mcp.json.
  const claudeJson = opts.claudeJson ?? path.join(path.dirname(claudeHome), '.claude.json');
  const cj = readJson(claudeJson);
  read.push({ file: claudeJson, scope: 'user', status: cj.status });
  mcp.push(...mcpFrom(cj.value?.mcpServers, 'user', claudeJson, true));
  if (project) {
    const entry = cj.value?.projects?.[project] ?? cj.value?.projects?.[project.replace(/\\/g, '/')];
    const disabled = new Set<string>(entry?.disabledMcpServers ?? []);
    mcp.push(...mcpFrom(entry?.mcpServers, 'local', `${claudeJson} (this project's entry)`, true));
    const pm = note(path.join(project, '.mcp.json'), 'project');
    for (const m of mcpFrom(pm?.mcpServers, 'project', path.join(project, '.mcp.json'), true)) mcp.push({ ...m, enabled: !disabled.has(m.name) });
  }

  const skills: HostReport['skills'] = [{ scope: 'user', dir: path.join(claudeHome, 'skills'), count: countSkills(path.join(claudeHome, 'skills')) }];
  if (project) skills.push({ scope: 'project', dir: path.join(project, '.claude', 'skills'), count: countSkills(path.join(project, '.claude', 'skills')) });

  // ---- findings ----
  const active = hooks.filter((h) => h.enabled);
  const label = (h: HookEntry) => `${h.event} hook from ${h.scope === 'plugin' ? `plugin ${h.origin}` : h.origin}`;
  for (const h of active.filter((x) => x.type === 'command')) {
    const { program, script } = programOf(h.command);
    if (program && !hasVariable(program) && findable(program, pathEnv) === false) findings.push({ severity: 'error', code: 'hook-program-missing', message: `the hook's program "${program}" was not found, so this hook fails each time it runs`, where: label(h), fix: 'reinstall or remove the tool that added it, or remove the hook entry from that file' });
    else if (script && !hasVariable(script) && (path.isAbsolute(script) || /[\\/]/.test(script)) && !fs.existsSync(script)) findings.push({ severity: 'error', code: 'hook-script-missing', message: `the hook's script "${script}" does not exist, so this hook fails each time it runs`, where: label(h), fix: 'reinstall or remove the tool that added it, or remove the hook entry from that file' });
    if (/\bnpx\b/.test(h.command) && !/\bnpx\b[^|&;]*@\d/.test(h.command)) findings.push({ severity: 'warning', code: 'hook-unpinned-npx', message: 'the hook runs a package through npx without a pinned version, so it downloads and runs whatever is newest', where: label(h), fix: 'pin the package version in the command, or install the tool and call it directly' });
  }
  // The same command registered twice for the same event runs twice.
  const seen = new Map<string, HookEntry>();
  for (const h of active) {
    const key = `${h.event}\u0000${h.matcher}\u0000${h.command}`;
    const prev = seen.get(key);
    if (prev) findings.push({ severity: 'warning', code: 'hook-duplicate', message: `the same ${h.event} hook is registered twice, so it runs twice`, where: `${prev.origin} and ${h.origin}`, fix: 'remove one of the two entries' });
    else seen.set(key, h);
  }
  // More than one tool routing every prompt.
  const routerOf = (c: string) => (/synaptome|drelqavo/i.test(c) ? 'Synaptome' : /ruflo|claude-flow/i.test(c) ? 'Ruflo / Claude Flow' : null);
  const routers = active.filter((h) => h.event === 'UserPromptSubmit' && routerOf(h.command + ' ' + h.origin));
  if (new Set(routers.map((r) => routerOf(r.command + ' ' + r.origin))).size > 1) findings.push({ severity: 'warning', code: 'competing-routers', message: 'more than one tool routes every prompt; their suggestions can contradict each other and both cost context', where: routers.map((r) => label(r)).join('; '), fix: 'keep one prompt router per project (Synaptome can stay connected without its prompt hook: bridge init --no-hook)' });
  // Policy and permission gates: listed so a blocked tool call can be explained; never changed.
  for (const h of active.filter((x) => x.event === 'PreToolUse' && (x.matcher === '' || x.matcher === '*' || /Write|Edit|Bash/.test(x.matcher)))) findings.push({ severity: 'info', code: 'policy-gate', message: `a PreToolUse hook checks ${h.matcher || 'every tool'} calls; it can block or slow tool use, and Synaptome leaves it alone`, where: label(h), fix: null });
  // Synaptome launchers that no longer exist.
  for (const x of [...active.map((h) => ({ cmd: h.command, where: label(h) })), ...mcp.filter((m) => m.enabled).map((m) => ({ cmd: m.command, where: `MCP server ${m.name} (${m.origin})` }))]) {
    const m = /(\S*(?:synaptome|drelqavo)\.mjs)/i.exec(x.cmd.replace(/"/g, ''));
    if (m && !fs.existsSync(m[1])) findings.push({ severity: 'error', code: 'synaptome-launcher-missing', message: `points at a Synaptome launcher that no longer exists (${m[1]})`, where: x.where, fix: 'run: synaptome bridge update <project>' });
  }
  // Other orchestrators and what they own.
  const orchestrators: HostReport['orchestrators'] = [];
  for (const [name, re] of ORCHESTRATORS) {
    const evidence = [
      ...active.filter((h) => re.test(h.command) || (h.scope === 'plugin' && re.test(h.origin))).map((h) => `${h.event} hook (${h.scope === 'plugin' ? `plugin ${h.origin}` : h.scope})`),
      ...mcp.filter((m) => m.enabled && (re.test(m.name) || re.test(m.command))).map((m) => `MCP server ${m.name} (${m.scope === 'plugin' ? `plugin ${m.origin}` : m.scope})`),
      ...plugins.filter((p) => p.enabled && re.test(p.id)).map((p) => `plugin ${p.id}`),
      ...statusLine.filter((s) => re.test(s.command)).map((s) => `status line (${s.scope})`),
    ];
    if (!evidence.length) continue;
    orchestrators.push({ name, evidence: [...new Set(evidence)] });
    if (active.some((h) => (h.event === 'SessionEnd' || h.event === 'Stop') && re.test(h.command + ' ' + h.origin))) findings.push({ severity: 'info', code: 'orchestrator-session-hooks', message: `${name} runs hooks at session end that need its own session state; when that state is missing they fail on their own, without affecting Synaptome`, where: name, fix: null });
  }
  if (statusLine.length > 1) findings.push({ severity: 'info', code: 'statusline-overridden', message: `${statusLine.length} status lines are configured; only the ${eff?.scope} one is shown`, where: statusLine.map((s) => `${s.scope}: ${s.origin}`).join('; '), fix: null });
  return { claudeHome, project, read, hooks, mcp, plugins, skills, statusLine, orchestrators, findings };
}
