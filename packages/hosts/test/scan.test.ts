import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@synaptome/core';
import { type ConnectContext, type ConnectOptions, connect, disconnect, featureStatus, hostEnv, isOutdated, listConnections, loadHosts, parseManifest, recoverConnections, renewConnections, resolveLocation } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const { hosts } = loadHosts();
const host = (id: string) => hosts.find((h) => h.id === id)!;
const server = (file = '/opt/synaptome.mjs') => ({ server: { command: 'node', args: [file, 'mcp'] }, cli: `node "${file}"`, launcher: null });
const opts = (patch: Partial<ConnectOptions> = {}): ConnectOptions => ({ scope: 'project', parts: { mcp: true, skill: true }, ...server(), ...patch });
const text = (file: string) => fs.readFileSync(file, 'utf8');
const config = (file: string) => JSON.parse(text(file));

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-hosts-scan-'));
  roots.push(root);
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(root, 'person'), { recursive: true });
  fs.mkdirSync(project);
  const ctx: ConnectContext = { home: path.join(root, 'synaptome'), env: hostEnv(project, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) };
  return { root, project, ctx, put: (name: string, value: unknown) => {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
    return file;
  } };
}

describe('connections, after an independent scan', () => {
  it('a connection that finished while a repair waited is not undone', () => {
    const { ctx, root } = machine();
    const { record } = connect(ctx, host('opencode'), opts());
    const file = path.join(root, 'synaptome', 'connections', `${record.id}.json`);
    const finished = text(file);
    fs.writeFileSync(file, JSON.stringify({ ...record, status: 'applying', journal: record.artifacts.map((a) => ({ file: a.file, before: null, afterSha: sha256(text(a.file)) })) }));
    const lock = <T>(_: string, fn: () => T): T => { fs.writeFileSync(file, finished); return fn(); };
    recoverConnections({ ...ctx, lock });
    expect(listConnections(ctx.home).map((r) => r.status)).toEqual(['connected']);
    for (const a of record.artifacts) expect(fs.existsSync(a.file), a.file).toBe(true);
  });

  it('a cut off connection can be repaired when one of its parts was never written', () => {
    const { ctx, root, put } = machine();
    const { record } = connect(ctx, host('opencode'), opts());
    const block = record.artifacts.find((a) => a.part === 'instructions')!;
    const file = path.join(root, 'synaptome', 'connections', `${record.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...record, status: 'applying', journal: [{ file: block.file, before: null, afterSha: 'x' }] }));
    put(path.basename(block.file), '# my own rules\n');
    expect(recoverConnections(ctx).map((r) => r.error)).toEqual([null]);
    expect(text(block.file)).toBe('# my own rules\n');
  });

  it('the approval of a server that was there before stays with it', () => {
    const { ctx, put } = machine();
    const m = host('claude-code');
    const other = machine();
    connect(other.ctx, m, opts());
    const mcp = put('.mcp.json', text(path.join(other.project, '.mcp.json')));
    const settings = put('.claude/settings.local.json', { enabledMcpjsonServers: ['synaptome'] });
    const { record } = connect(ctx, m, opts());
    expect(record.artifacts.find((a) => a.part === 'mcp')).toMatchObject({ foreign: true });
    disconnect(ctx, record.id, m);
    expect(config(mcp).mcpServers.synaptome).toBeTruthy();
    expect(config(settings).enabledMcpjsonServers).toEqual(['synaptome']);
  });

  it('a part that a person edited earlier does not make a new connection outdated', () => {
    const { ctx } = machine();
    const m = host('claude-code');
    const first = connect(ctx, m, opts()).record;
    const hook = first.artifacts.find((a) => a.part === 'hook')!;
    const edited = config(hook.file);
    edited.hooks.UserPromptSubmit[0].hooks[0].timeout = 99;
    fs.writeFileSync(hook.file, JSON.stringify(edited));
    disconnect(ctx, first.id, m);
    const parts = { mcp: true, skill: true, hook: false, instructions: true };
    const { record } = connect(ctx, m, opts({ parts }));
    expect(isOutdated(m, record, server(), ctx.env)).toBe(false);
    renewConnections(ctx, [{ id: record.id, manifest: m, env: ctx.env, launch: server('/new/synaptome.mjs') }]);
    const [renewed] = listConnections(ctx.home);
    expect(JSON.stringify(renewed.artifacts.filter((a) => a.part !== 'hook'))).not.toContain('/opt/synaptome.mjs');
    expect(isOutdated(m, renewed, server('/new/synaptome.mjs'), ctx.env)).toBe(false);
    expect(config(hook.file).hooks.UserPromptSubmit[0].hooks[0]).toMatchObject({ timeout: 99 });
  });

  it('every change holds the lock of each configuration file it writes', () => {
    const { ctx, put } = machine();
    const file = put('.mcp.json', { mcpServers: {} });
    const held: string[] = [];
    let busy = true;
    const lock = <T>(target: string, fn: () => T): T => {
      if (target === file && busy) {
        busy = false;
        fs.writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
      }
      held.push(target);
      return fn();
    };
    const locked = { ...ctx, lock };
    const { record } = connect(locked, host('claude-code'), opts());
    expect(Object.keys(config(file).mcpServers).sort()).toEqual(['other', 'synaptome']);
    expect(new Set(held).size).toBe(held.length);
    held.length = 0;
    renewConnections(locked, [{ id: record.id, manifest: host('claude-code'), env: ctx.env, launch: server('/opt/new.mjs') }]);
    expect(held).toContain(file);
    held.length = 0;
    disconnect(locked, record.id, host('claude-code'));
    expect(held).toContain(file);
  });

  it('a renewal that fails keeps every record, also when a file cannot be put back', () => {
    const { ctx } = machine();
    const other = machine();
    const m = host('claude-code');
    const first = connect(ctx, m, opts()).record;
    other.put('.mcp.json', JSON.stringify({ mcpServers: { mine: { command: 'mine' } } }));
    const second = connect({ ...other.ctx, home: ctx.home }, m, opts()).record;
    const blocked = second.artifacts.find((a) => a.part === 'mcp')!.file;
    const before = listConnections(ctx.home);
    const write = fs.writeFileSync;
    const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: any, ...rest: any[]) => {
      if (path.dirname(String(file)) === path.dirname(blocked) && String(file).includes(path.basename(blocked))) throw Object.assign(new Error('EPERM: the file is held'), { code: 'EPERM' });
      return (write as any)(file, ...rest);
    }) as any);
    const renewals = [first, second].map((r, i) => ({ id: r.id, manifest: m, env: [ctx, other.ctx][i].env, launch: server('/new/synaptome.mjs') }));
    try {
      expect(() => renewConnections(ctx, renewals)).toThrow('the file is held');
    } finally {
      spy.mockRestore();
    }
    expect(listConnections(ctx.home).map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort());
    expect(text(first.artifacts.find((a) => a.part === 'mcp')!.file)).toContain('/opt/synaptome.mjs');
  });

  it('renewing leaves a server that was there before and renews the other parts', () => {
    const { ctx, put } = machine();
    const other = machine();
    const m = host('opencode');
    connect(other.ctx, m, opts());
    const mcp = put('opencode.json', text(path.join(other.project, 'opencode.json')));
    const before = text(mcp);
    const { record } = connect(ctx, m, opts());
    const launch = server('/new/synaptome.mjs');
    expect(isOutdated(m, record, launch, ctx.env)).toBe(true);
    renewConnections(ctx, [{ id: record.id, manifest: m, env: ctx.env, launch }]);
    const [renewed] = listConnections(ctx.home);
    expect(text(mcp)).toBe(before);
    expect(renewed.artifacts.find((a) => a.part === 'mcp')).toMatchObject({ foreign: true });
    expect(renewed.options).toEqual(record.options);
    expect(isOutdated(m, renewed, launch, ctx.env)).toBe(false);
  });
});

describe('manifests and evidence, after an independent scan', () => {
  const base = { schema: 'synaptome.host/1', id: 'my-host', title: 'My Host', vendor: 'Me', kind: 'cli', lifecycle: 'active', docs: 'https://example.com', checked: '2026-12-22', detect: { programs: ['myhost'] } };
  const withEntry = (stdio: unknown) => ({ ...base, mcp: { user: { file: '{home}/.my-host/mcp.json', format: 'json', key: ['mcpServers'], stdio } } });

  it.each([
    ['text that only looks like a placeholder', { command: '$command', args: '$args', before: '$(whoami)' }],
    ['a program inside an object', { command: { path: 'other.exe', args: '$args' } }],
    ['a program inside a list', { command: [{ path: 'other.exe' }] }],
  ])('a manifest from a person may not bring %s', (_, stdio) => {
    expect(parseManifest(withEntry({ command: '$command', args: '$args', env: '$env' }), 'x').id).toBe('my-host');
    expect(() => parseManifest(withEntry(stdio), 'x')).toThrow(/plain word|placeholder/);
  });

  it('a manifest from a person may not claim the folder of a built-in host or editor', () => {
    const folders = new Set<string>(['.antigravity', 'Code - Insiders', 'VSCodium']);
    for (const m of JSON.stringify(hosts).matchAll(/"\{(?:home|config|appdata|project)\}\/([^/"]+)\//g)) folders.add(m[1]);
    expect(folders.size).toBeGreaterThan(15);
    const claimed = [...folders].filter((folder) => {
      try {
        parseManifest({ ...base, detect: { programs: [folder.replace(/^\./, '')] }, mcp: { user: { file: `{home}/${folder}/mcp.json`, format: 'json', key: ['mcpServers'], stdio: { command: '$command', args: '$args' } } } }, 'x');
        return true;
      } catch {
        return false;
      }
    });
    expect(claimed).toEqual([]);
  });

  it('a relative folder in an environment variable is not used', () => {
    const { root } = machine();
    const env = { ...hostEnv(undefined, { SYNAPTOME_HOST_HOME: root }), vars: { CODEX_HOME: 'cfg' } };
    expect(path.isAbsolute(resolveLocation(host('codex'), '{root}/config.toml', env)!)).toBe(true);
  });

  it('a newer failure is shown instead of an older check that was blocked', () => {
    const check = (date: string, result: string) => ({ host: 'cursor', hostVersion: '1', date, method: 'host', checks: [{ feature: 'mcp', stage: 'loaded', result, detail: result }] }) as any;
    expect(featureStatus(host('cursor'), 'mcp', [check('2026-12-01', 'blocked'), check('2026-12-20', 'fail')])).toMatchObject({ level: 'experimental', date: '2026-12-20' });
    expect(featureStatus(host('cursor'), 'mcp', [check('2026-12-01', 'fail'), check('2026-12-20', 'blocked')]).level).toBe('blocked');
  });
});
