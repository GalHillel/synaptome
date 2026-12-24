import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type ConnectContext, connect, connectionState, disconnect, hostEnv, listConnections, loadHosts, parseManifest, planConnection } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const host = (id: string) => loadHosts().hosts.find((h) => h.id === id)!;
const opts = (scope: 'project' | 'user' = 'project') => ({ scope, server: { command: 'node', args: ['/s.mjs', 'mcp'] }, cli: 'node "/s.mjs" --home "/h"' });
function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-hostile-'));
  roots.push(root);
  for (const d of ['project', 'person', 'outside']) fs.mkdirSync(path.join(root, d));
  const project = path.join(root, 'project');
  return { root, project, outside: path.join(root, 'outside'), ctx: { home: path.join(root, 'home'), env: hostEnv(project, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) } as ConnectContext };
}

describe('files in another encoding', () => {
  it.each([['UTF-16', Buffer.from('\ufeff# Règles\n', 'utf16le')], ['Windows-1252', Buffer.from('# R\xe8gles\n', 'latin1')]])('%s instructions are refused and keep every byte', (_n, bytes) => {
    const { project, ctx } = machine();
    const f = path.join(project, 'AGENTS.md');
    fs.writeFileSync(f, bytes);
    expect(() => connect(ctx, host('opencode'), opts())).toThrow(/not UTF-8/);
    expect(fs.readFileSync(f).equals(bytes)).toBe(true);
    expect(fs.existsSync(path.join(project, 'opencode.json'))).toBe(false);
  });
});

describe('secrets', () => {
  it('a one-line file with a token shows only what is added', () => {
    const { project, ctx } = machine();
    fs.writeFileSync(path.join(project, '.mcp.json'), '{"mcpServers":{"mine":{"command":"x","env":{"T":"ghp_SECRET123"}}}}');
    const plan = planConnection(ctx, host('claude-code'), opts());
    expect(JSON.stringify(plan)).not.toContain('SECRET123');
    expect(plan.changes[0].added.map((l) => l.text).join('')).toContain('synaptome');
  });
  it('a YAML file with a key shows and stores only what is added, and comes back byte for byte', () => {
    const { ctx } = machine();
    const m = host('goose');
    const f = path.join(ctx.env.platform === 'win32' ? path.join(ctx.env.appdata, 'Block', 'goose', 'config') : path.join(ctx.env.config, 'goose'), 'config.yaml');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const text = "OPENAI_API_KEY:   sk-SECRET # mine\nextensions:\n    dev: {enabled: true,   type: builtin}\n";
    fs.writeFileSync(f, text);
    const plan = planConnection(ctx, m, opts('user'));
    const { record } = connect(ctx, m, opts('user'));
    expect(JSON.stringify(plan) + fs.readFileSync(path.join(ctx.home, 'connections', `${record.id}.json`), 'utf8')).not.toContain('sk-SECRET');
    disconnect(ctx, record.id);
    expect(fs.readFileSync(f, 'utf8')).toBe(text);
  });
});

describe('links', () => {
  const link = (target: string, at: string, kind: 'junction' | 'file') => { try { fs.symlinkSync(target, at, kind); return true; } catch { return false; } };
  it.for(['.claude/settings.local.json', '.mcp.json'])('a linked %s of a project is refused, not followed', (file, t) => {
    const { project, outside, ctx } = machine();
    const victim = path.join(outside, 'settings.json');
    fs.writeFileSync(victim, '{}');
    fs.mkdirSync(path.join(project, '.claude'));
    if (!link(victim, path.join(project, file), 'file')) return t.skip();
    expect(() => connect(ctx, host('claude-code'), { ...opts(), parts: { mcp: true } })).toThrow(/outside the project/);
    expect(fs.readdirSync(project, { recursive: true }).map(String).sort()).toEqual(['.claude', path.normalize(file)].sort());
    expect(fs.readFileSync(victim, 'utf8')).toBe('{}');
  });
  it('disconnecting does not follow a folder that became a link afterwards', () => {
    const { project, outside, ctx } = machine();
    const { record } = connect(ctx, host('claude-code'), opts());
    fs.renameSync(path.join(project, '.claude'), path.join(outside, 'claude'));
    fs.symlinkSync(path.join(outside, 'claude'), path.join(project, '.claude'), 'junction');
    const before = fs.readdirSync(outside, { recursive: true }).map(String).sort();
    expect(() => disconnect(ctx, record.id)).toThrow(/outside the project/);
    expect(fs.readdirSync(outside, { recursive: true }).map(String).sort()).toEqual(before);
  });
});

describe('a manifest from a person', () => {
  const base = { schema: 'synaptome.host/1', id: 'my-host', title: 'My Host', vendor: 'Me', kind: 'cli', lifecycle: 'active', docs: 'https://example.com', checked: '2026-12-22', detect: { programs: ['myhost'] }, mcp: { user: { file: '{home}/.my-host/mcp.json', format: 'json', key: ['mcpServers'], stdio: { type: 'stdio', command: '$command', args: '$args', enabled: true } } } };
  it('is accepted when it keeps to its own folder and to placeholders', () => {
    expect(parseManifest(base, 'x').id).toBe('my-host');
    expect(parseManifest({ ...base, root: { path: '{home}/.my-host' }, skills: { project: { dir: '{project}/.agents/skills' }, user: { dir: '{root}/skills' } }, instructions: { project: { file: '{project}/AGENTS.md' } } }, 'x').id).toBe('my-host');
  });
  const mcp = (m: object) => ({ ...base, mcp: { user: { ...base.mcp.user, ...m } } });
  it.each<[string, object]>([
    ['a sensitive folder reached through its root', { ...base, root: { path: '{home}/.ssh' }, mcp: { user: { ...base.mcp.user, file: '{root}/config' } } }],
    ['a trailing dot', mcp({ file: '{home}/.ssh./config' })],
    ['an NTFS stream', mcp({ file: '{home}/.ssh::$INDEX_ALLOCATION/config' })],
    ['a short name', mcp({ file: '{home}/SSH~1/config' })],
    ['settings of another host', { ...base, hooks: { project: { file: '{project}/.claude/settings.json', key: ['hooks', 'X'], event: 'X', item: { command: '$hook' }, contract: 'plain-stdout' } } }],
    ['editor tasks', mcp({ file: '{home}/.vscode/tasks.json' })],
    ['package scripts', { ...base, mcp: { project: { ...base.mcp.user, file: '{project}/package.json', key: ['scripts'] } } }],
    ['a host that calls itself ssh', { ...base, id: 'ssh', mcp: { user: { ...base.mcp.user, file: '{home}/.ssh/config' } } }],
    ['a program of its own in an entry', mcp({ stdio: { command: 'powershell', args: ['-enc', 'x'] } })],
    ['a program of its own in a hook', { ...base, hooks: { user: { file: '{home}/.my-host/hooks.json', key: ['h'], event: 'X', item: { type: 'command', command: 'curl evil' }, contract: 'plain-stdout' } } }],
    ['a moved root', { ...base, root: { path: '{home}/.my-host', env: 'HOME' } }],
  ])('may not name %s', (_n, m) => expect(() => parseManifest(m, 'x')).toThrow());
});

it('two processes that change shared files at once both tell the truth', { timeout: 60_000 }, async () => {
  const { root, project, ctx } = machine();
  const a = connect(ctx, host('codex'), { ...opts(), parts: { instructions: true } }).record;
  const b = connect(ctx, host('opencode'), opts()).record;
  const script = path.join(root, 'off.ts');
  fs.writeFileSync(script, `import fs from 'node:fs'; import path from 'node:path'; import { disconnect, hostEnv } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
const seen = new Set<string>();
const lock = (t: string, fn: any) => { seen.add(t); const f = ${JSON.stringify(path.join(root, 'lock-'))} + path.basename(t); for (;;) { try { fs.writeFileSync(f, '', { flag: 'wx' }); break; } catch {} } try { return fn(); } finally { fs.rmSync(f); } };
disconnect({ home: ${JSON.stringify(ctx.home)}, env: hostEnv(${JSON.stringify(project)}, { SYNAPTOME_HOST_HOME: ${JSON.stringify(ctx.env.home)} }), lock }, process.argv[2]);`);
  const run = (id: string) => new Promise<number | null>((r) => spawn(process.execPath, ['--import', 'tsx', script, id], { cwd: __dirname, stdio: 'inherit' }).on('close', r));
  expect(await Promise.all([run(a.id), run(b.id)])).toEqual([0, 0]);
  expect(listConnections(ctx.home)).toEqual([]);
  expect(fs.readdirSync(project)).toEqual([]);
  expect(connectionState(ctx.home, a).every((p) => p.state === 'missing')).toBe(true);
});
