import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type ConnectContext, type ConnectOptions, type HostManifest, type HostScope, connect, connectionState, disconnect, featureStatus, hostEnv, listConnections, loadHosts, parseManifest, planConnection, readEntry, recoverConnections, resolveLocation } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const { hosts } = loadHosts();
const active = hosts.filter((h) => h.lifecycle !== 'discontinued');
const opts = (scope: HostScope): ConnectOptions => ({ scope, parts: { mcp: true, skill: true }, server: { command: 'node', args: ['/opt/syn aptome/synaptome.mjs', '--home', '/data/home', 'mcp'] }, cli: 'node "/opt/syn aptome/synaptome.mjs" --home "/data/home"', launcher: null });

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-host-'));
  roots.push(root);
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(root, 'person'), { recursive: true });
  fs.mkdirSync(project);
  const ctx: ConnectContext = { home: path.join(root, 'synaptome'), env: hostEnv(project, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) };
  return { root, project, ctx };
}
function snapshot(dir: string, skip = 'synaptome') {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = path.join(f.parentPath, f.name);
    const rel = path.relative(dir, full).replace(/\\/g, '/');
    if (!rel.startsWith(`${skip}/`) && rel !== skip) out[rel] = f.isDirectory() ? '<dir>' : fs.readFileSync(full, 'utf8');
  }
  return out;
}
const pad = (n: number) => '  '.repeat(n);
const json = (k: string[]) => `{\n  "theme": "dark",\n${k.map((x, i) => `${pad(i + 1)}${JSON.stringify(x)}: {\n`).join('')}${pad(k.length + 1)}"mine": { "command": "my-server", "env": { "TOKEN": "keep-me" } }\n${k.map((_, i) => `${pad(k.length - i)}}\n`).join('')}}\n`;
const THEIRS: Record<string, (key: string[]) => string> = {
  json,
  jsonc: (k) => `// mine\n${json(k)}`,
  toml: (k) => `# mine\nmodel = "x"\n\n[${k.join('.')}.mine]\ncommand = "my-server"\n`,
  yaml: (k) => `# mine\nmodel: x\n${k.map((x, i) => `${pad(i)}${x}:\n`).join('')}${pad(k.length)}mine:\n${pad(k.length + 1)}command: my-server\n`,
};
const scopes = (m: HostManifest) => (['project', 'user'] as const).filter((s) => m.mcp?.[s] || m.skills?.[s]);

describe.each(active.flatMap((m) => scopes(m).map((s) => [m.id, s, m] as const)))('%s, %s scope', (_id, scope, m) => {
  it('connects beside existing configuration, reads back, and leaves without a trace', () => {
    const { root, ctx } = machine();
    const mcp = m.mcp?.[scope];
    const cfg = mcp && resolveLocation(m, mcp.file, ctx.env)!;
    if (cfg) {
      fs.mkdirSync(path.dirname(cfg), { recursive: true });
      fs.writeFileSync(cfg, THEIRS[mcp.format](mcp.key));
    }
    const ins = m.instructions?.[scope] && resolveLocation(m, m.instructions[scope]!.file, ctx.env);
    if (ins && !fs.existsSync(ins)) {
      fs.mkdirSync(path.dirname(ins), { recursive: true });
      fs.writeFileSync(ins, '# My rules\n\nBe brief.\n');
    }
    const before = snapshot(root);
    const plan = planConnection(ctx, m, opts(scope));
    expect(snapshot(root)).toEqual(before);
    expect(JSON.stringify(plan)).not.toContain('keep-me');
    const { record } = connect(ctx, m, { ...opts(scope), expect: plan.fingerprint });
    expect(record.journal).toBeUndefined();
    expect(connectionState(ctx.home, record).every((p) => p.state === 'ok')).toBe(true);
    if (cfg) expect(readEntry(fs.readFileSync(cfg, 'utf8'), { format: mcp.format, key: mcp.key, name: 'mine' })).toBeTruthy();
    const r = disconnect(ctx, record.id);
    expect(r.kept).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  });

  it('starts from nothing and returns to nothing', () => {
    const { root, ctx } = machine();
    const before = snapshot(root);
    const { record } = connect(ctx, m, opts(scope));
    expect(Object.keys(snapshot(root)).length).toBeGreaterThan(Object.keys(before).length);
    disconnect(ctx, record.id);
    expect(snapshot(root)).toEqual(before);
  });
});

const host = (id: string) => hosts.find((h) => h.id === id)!;

describe('connections', () => {
  it('keep what the person changed afterwards, and say so', () => {
    const { project, ctx } = machine();
    const { record } = connect(ctx, host('opencode'), opts('project'));
    const cfg = path.join(project, 'opencode.json');
    fs.writeFileSync(cfg, fs.readFileSync(cfg, 'utf8').replace('"enabled": true', '"enabled": false'));
    fs.appendFileSync(path.join(project, 'AGENTS.md'), '\nMy own rule.\n');
    expect(connectionState(ctx.home, record).find((p) => p.part === 'mcp')!.state).toBe('changed');
    const r = disconnect(ctx, record.id);
    expect(r.kept).toHaveLength(1);
    expect(fs.readFileSync(cfg, 'utf8')).toContain('"enabled": false');
    expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8').trim()).toBe('My own rule.');
  });

  it('share files between hosts; the last one to leave cleans up', () => {
    const { root, project, ctx } = machine();
    const before = snapshot(root);
    const a = connect(ctx, host('codex'), { ...opts('project'), parts: { mcp: true, skill: true, instructions: true } }).record;
    const b = connect(ctx, host('opencode'), opts('project'));
    expect(b.plan.changes.filter((c) => c.action === 'shared').flatMap((c) => c.parts).sort()).toEqual(['instructions', 'skill']);
    expect(disconnect(ctx, a.id).stillUsed).toHaveLength(2);
    expect(connectionState(ctx.home, b.record).every((p) => p.state === 'ok')).toBe(true);
    expect(fs.existsSync(path.join(project, '.codex'))).toBe(false);
    disconnect(ctx, b.record.id);
    expect(snapshot(root)).toEqual(before);
  });

  it('take back the approval the host noted for the server, and nothing else the host or person wrote there', () => {
    const { project, ctx } = machine();
    const m = host('claude-code');
    const { record } = connect(ctx, m, opts('project'));
    const f = path.join(project, '.claude', 'settings.local.json');
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.writeFileSync(f, JSON.stringify({ ...s, enabledMcpjsonServers: ['mine', 'synaptome'], theme: 'x' }, null, 2));
    disconnect(ctx, record.id, m);
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ enabledMcpjsonServers: ['mine'], theme: 'x' });
    const again = connect(ctx, m, opts('project')).record;
    const t = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.writeFileSync(f, JSON.stringify({ hooks: t.hooks, enabledMcpjsonServers: ['synaptome'] }));
    disconnect(ctx, again.id, m);
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({});
  });

  it('refuse a name that is already taken, a preview that went stale, and a second connection', () => {
    const { root, project, ctx } = machine();
    const cfg = path.join(project, 'opencode.json');
    fs.writeFileSync(cfg, '{"mcp":{"synaptome":{"type":"local","command":["theirs"]}}}');
    const before = snapshot(root);
    expect(() => connect(ctx, host('opencode'), opts('project'))).toThrow(/already has/);
    expect(snapshot(root)).toEqual(before);
    fs.writeFileSync(cfg, '{}');
    const plan = planConnection(ctx, host('opencode'), opts('project'));
    fs.writeFileSync(cfg, '{"theme":"x"}');
    expect(() => connect(ctx, host('opencode'), { ...opts('project'), expect: plan.fingerprint })).toThrow(/changed since the preview/);
    expect(fs.readFileSync(cfg, 'utf8')).toBe('{"theme":"x"}');
    connect(ctx, host('opencode'), opts('project'));
    expect(() => connect(ctx, host('opencode'), opts('project'))).toThrow(/already connected/);
  });

  it('never follow a linked folder out of the project', () => {
    const { root, project, ctx } = machine();
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(project, '.gemini'), 'junction');
    expect(() => connect(ctx, host('gemini-cli'), opts('project'))).toThrow(/outside the project/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('survive a killed process at every step: the next run puts everything back', { timeout: 60_000 }, () => {
    for (let failAt = 0; failAt < 3; failAt++) {
      const { root, project, ctx } = machine();
      fs.mkdirSync(path.join(project, '.codex'));
      fs.writeFileSync(path.join(project, '.codex', 'config.toml'), '# mine\nmodel = "x"\n');
      const before = snapshot(root);
      const script = path.join(root, 'synaptome', 'crash.ts');
      fs.mkdirSync(path.dirname(script), { recursive: true });
      fs.writeFileSync(script, `import { connect, hostEnv, loadHosts } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
connect({ home: ${JSON.stringify(ctx.home)}, env: hostEnv(${JSON.stringify(project)}, { SYNAPTOME_HOST_HOME: ${JSON.stringify(ctx.env.home)} }) }, loadHosts().hosts.find((h) => h.id === 'codex')!, { ...${JSON.stringify(opts('project'))}, failAt: ${failAt} } as any);`);
      const r = spawnSync(process.execPath, ['--import', 'tsx', script], { encoding: 'utf8', cwd: path.resolve(__dirname, '..') });
      expect(r.status === 0, r.stderr).toBe(false);
      expect(listConnections(ctx.home)[0]?.status, r.stderr).toBe('applying');
      const undone = recoverConnections(ctx);
      expect(undone[0].files.filter((f) => f.result === 'restored')).toHaveLength(failAt);
      expect(snapshot(root)).toEqual(before);
      expect(listConnections(ctx.home)).toEqual([]);
    }
  });
});

describe('manifests', () => {
  const base = { schema: 'synaptome.host/1', id: 'my-host', title: 'My Host', vendor: 'Me', kind: 'cli', lifecycle: 'active', docs: 'https://example.com', checked: '2026-12-17', detect: { programs: ['myhost'] }, mcp: { user: { file: '{home}/.myhost/mcp.json', format: 'json', key: ['mcpServers'], stdio: { command: '$command', args: '$args' } } } };
  it('from a person are checked: no paths out of a root, no sensitive places, no shell in a command, no unknown keys', () => {
    expect(parseManifest(base, 'x').id).toBe('my-host');
    const withFile = (file: string) => ({ ...base, mcp: { user: { ...base.mcp.user, file } } });
    for (const bad of ['/etc/passwd', '{home}/../x.json', '{home}/.ssh/config', '{home}/.bashrc', '{project}/.git/config', 'C:/x.json', '{home}']) expect(() => parseManifest(withFile(bad), 'x'), bad).toThrow();
    expect(() => parseManifest({ ...base, inspect: { mcp: ['list; whoami'] } }, 'x')).toThrow();
    expect(() => parseManifest({ ...base, detect: { programs: ['../evil'] } }, 'x')).toThrow();
    expect(() => parseManifest({ ...base, run: 'x' }, 'x')).toThrow(/[Uu]nrecognized/);
    const start = { args: ['--yes', '$message'], stays: false, docs: 'https://example.com' };
    const startable = { ...base, detect: { programs: ['my-host'] }, start };
    expect(() => parseManifest(startable, 'x')).toThrow(/start is for built-in hosts/);
    expect(parseManifest(startable, 'x', true).start).toEqual(start);
    expect(() => parseManifest({ ...startable, start: { ...start, args: ['--yes'] } }, 'x', true)).toThrow(/\$message exactly once/);
    expect(() => parseManifest({ ...startable, detect: { programs: [] } }, 'x', true)).toThrow(/needs a program/);
  });
  it('in the home folder add a host, cannot replace a built-in one, and a broken one is reported, not fatal', () => {
    const { ctx } = machine();
    const dir = path.join(ctx.home, 'hosts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(base));
    fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify({ ...base, id: 'codex' }));
    fs.writeFileSync(path.join(dir, 'c.json'), '{');
    const c = loadHosts(ctx.home);
    expect([...c.custom]).toEqual(['my-host']);
    expect(c.problems).toHaveLength(2);
    const { record } = connect(ctx, c.hosts.find((h) => h.id === 'my-host')!, opts('user'));
    expect(disconnect(ctx, record.id).removed).toHaveLength(1);
  });
  it('claim nothing: a level comes only from evidence, and a newer failure wins over an older pass', () => {
    const m = host('codex');
    const rec = (date: string, stage: any, result: any, method: any = 'host') => ({ host: 'codex', hostVersion: '1', synaptome: 'x', os: 'linux', date, method, checks: [{ feature: 'mcp' as const, stage, result, detail: 'd' }] });
    expect(featureStatus(m, 'mcp', []).level).toBe('protocol compatible');
    expect(featureStatus(m, 'mcp', [rec('2026-12-01', 'loaded', 'pass', 'fixture')]).level).toBe('contract tested');
    expect(featureStatus(m, 'mcp', [rec('2026-12-01', 'loaded', 'pass')]).level).toBe('native verified');
    expect(featureStatus(m, 'mcp', [rec('2026-12-01', 'loaded', 'pass'), rec('2026-12-05', 'loaded', 'fail')]).level).toBe('experimental');
    expect(featureStatus(m, 'commands', []).level).toBe('unsupported');
  });
});

describe('a host whose hook sees every message', () => {
  const lean = (more: Partial<ConnectOptions> = {}) => ({ ...opts('project'), parts: undefined, ...more });
  const partsOf = (id: string, o: ConnectOptions) => planConnection(machine().ctx, host(id), o).changes.flatMap((c) => c.parts);

  it.each(['codex', 'claude-code', 'gemini-cli', 'qwen-code', 'droid'])('gets only the hook in %s, and the plan says why', (id) => {
    const plan = planConnection(machine().ctx, host(id), lean());
    expect(new Set(plan.changes.flatMap((c) => c.parts))).toEqual(new Set(['hook']));
    expect(plan.notes.join('\n')).toMatch(/they take room in every turn\. --mcp and --skill add them/);
    expect(plan.notes.join('\n')).not.toMatch(/No MCP entry/);
  });

  it('gets the server or the skill when the person asks for it', () => {
    expect(new Set(partsOf('codex', lean({ parts: { mcp: true } })))).toEqual(new Set(['hook', 'mcp']));
    expect(new Set(partsOf('codex', lean({ parts: { skill: true } })))).toEqual(new Set(['hook', 'skill']));
  });

  it('gets both when the hook is left out, and so does a host without such a hook', () => {
    expect(new Set(partsOf('codex', lean({ parts: { hook: false } })))).toEqual(new Set(['instructions', 'mcp', 'skill']));
    expect(new Set(partsOf('cursor', lean()))).toEqual(new Set(['instructions', 'mcp', 'skill']));
  });

  it('is asked for by name where nobody has seen the hook at work, and leaves without a trace', () => {
    const { root, project, ctx } = machine();
    const file = path.join(project, '.cursor', 'hooks.json');
    const before = snapshot(root);
    const { record } = connect(ctx, host('cursor'), lean({ parts: { hook: true } }));
    const command = expect.stringMatching(/ hook user-prompt --host cursor --later$/);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ version: 1, hooks: { beforeSubmitPrompt: [{ command, timeout: 20 }], postToolUse: [{ command, timeout: 20 }] } });
    disconnect(ctx, record.id);
    expect(snapshot(root)).toEqual(before);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const theirs = '{\n  "version": 1,\n  "hooks": {\n    "postToolUse": [{ "command": "./mine.sh" }]\n  }\n}\n';
    fs.writeFileSync(file, theirs);
    disconnect(ctx, connect(ctx, host('cursor'), lean({ parts: { hook: true } })).record.id);
    expect(fs.readFileSync(file, 'utf8')).toBe(theirs);
  });
});
