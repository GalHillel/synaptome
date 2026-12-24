import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as api from '../src/index';
import { type ConnectContext, type ConnectOptions, type HostScope, addEntry, connect, connectionState, disconnect, featureStatus, hostEnv, listConnections, loadHosts, parseConfig, planConnection, readEntry, recoverConnections, resolveLocation } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const { hosts } = loadHosts();
const host = (id: string) => hosts.find((h) => h.id === id)!;
const opts = (scope: HostScope): ConnectOptions => ({ scope, parts: { mcp: true, skill: true }, server: { command: 'node', args: ['/opt/synaptome.mjs', 'mcp'] }, cli: 'node "/opt/synaptome.mjs"', launcher: null });

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-undo-'));
  roots.push(root);
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(root, 'person'), { recursive: true });
  fs.mkdirSync(project);
  const at = (dir?: string): ConnectContext => ({ home: path.join(root, 'synaptome'), env: hostEnv(dir, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) });
  return { root, project, at, ctx: at(project) };
}
const configOf = (ctx: ConnectContext, id: string, scope: HostScope) => resolveLocation(host(id), host(id).mcp![scope]!.file, ctx.env)!;
function put(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const text = (file: string) => fs.readFileSync(file, 'utf8');

describe('disconnecting gives back every byte', () => {
  it.each([
    ['goose', 'user', '# extensions:\n#   example:\nmodel: x\n'],
    ['hermes', 'user', '# mcp_servers:\n#   example:\nold_mcp_servers:\n  a: 1\n'],
    ['goose', 'user', 'a:   1   # x\nextensions: {}\nl:\n- 1\n- 2\n'],
    ['goose', 'user', 'extensions: { mine: { type: "builtin" } }   # mine\n'],
    ['goose', 'user', 'extensions:\n  # add team servers here\nmodel: x\n'],
    ['goose', 'user', 'a: 1'],
    ['opencode', 'project', '{\n  "model": "x",\n  "mcp": {\n    // add team servers here, see wiki/mcp\n  }\n}\n'],
    ['gemini-cli', 'project', '{"mcpServers":{}}'],
    ['gemini-cli', 'project', '{"hooks":{"BeforeAgent":[]},"mcpServers":{}}\n'],
    ['gemini-cli', 'project', ''],
    ['gemini-cli', 'project', '{\n}\n'],
    ['codex', 'project', 'x = 1'],
    ['codex', 'project', '\n\n'],
  ] as const)('%s, %s: %j', (id, scope, before) => {
    const { ctx } = machine();
    const file = configOf(ctx, id, scope);
    put(file, before);
    const plan = planConnection(ctx, host(id), opts(scope));
    expect(plan.changes.find((c) => c.file === file)!.added.map((l) => l.text).join('\n')).toContain('synaptome');
    const { record } = connect(ctx, host(id), opts(scope));
    expect(readEntry(text(file), { format: host(id).mcp![scope]!.format, key: host(id).mcp![scope]!.key, name: 'synaptome' })).toBeTruthy();
    expect(disconnect(ctx, record.id).kept).toEqual([]);
    expect(text(file)).toBe(before);
  });

  it('an instruction file without a last newline', () => {
    const { project, ctx } = machine();
    put(path.join(project, 'AGENTS.md'), '# rules');
    disconnect(ctx, connect(ctx, host('opencode'), opts('project')).record.id);
    expect(text(path.join(project, 'AGENTS.md'))).toBe('# rules');
  });

  it('and keeps what was added next to it meanwhile, on lines of its own', () => {
    const { project, ctx } = machine();
    const toml = configOf(ctx, 'codex', 'project');
    put(toml, 'x = 1');
    put(path.join(project, 'AGENTS.md'), '# rules');
    const { record } = connect(ctx, host('codex'), { ...opts('project'), parts: { mcp: true, skill: true, instructions: true } });
    fs.appendFileSync(toml, '\n[later]\ny = 2\n');
    fs.appendFileSync(path.join(project, 'AGENTS.md'), 'later\n');
    disconnect(ctx, record.id);
    expect(parseConfig(text(toml), 'toml')).toEqual({ x: 1, later: { y: 2 } });
    expect(text(path.join(project, 'AGENTS.md'))).toMatch(/^# rules\n+later\n$/);
  });

  it('a table that was there stays when an entry was added to it and taken out again', () => {
    const { ctx } = machine();
    const file = configOf(ctx, 'gemini-cli', 'project');
    put(file, '{\n  "mcpServers": {}\n}\n');
    const { record } = connect(ctx, host('gemini-cli'), opts('project'));
    fs.writeFileSync(file, JSON.stringify(JSON.parse(text(file))));
    disconnect(ctx, record.id);
    expect(JSON.parse(text(file))).toEqual({ mcpServers: {} });
  });

  it('TOML that a formatter spaced differently, with everything else', () => {
    const { project, ctx } = machine();
    const file = configOf(ctx, 'codex', 'project');
    put(file, '# mine\nmodel = "x"\n\n[later]\ny = 2\n');
    const { record } = connect(ctx, host('codex'), opts('project'));
    fs.writeFileSync(file, `${text(file).replace(/\[ /g, '[').replace(/ \]/g, ']')}\n# about z\n[z]\na = 1\n`);
    const r = disconnect(ctx, record.id);
    expect(r.kept).toEqual([]);
    expect(text(file)).toBe('# mine\nmodel = "x"\n\n[later]\ny = 2\n\n# about z\n[z]\na = 1\n');
    expect(fs.existsSync(path.join(project, '.agents'))).toBe(false);
  });
});

it('a prompt hook the person changed is reported as kept, and stays on record until it is gone', () => {
  const { project, ctx } = machine();
  const file = path.join(project, '.claude', 'settings.local.json');
  const { record } = connect(ctx, host('claude-code'), opts('project'));
  const edited = JSON.parse(text(file));
  edited.hooks.UserPromptSubmit[0].hooks[0].timeout = 77;
  fs.writeFileSync(file, JSON.stringify(edited, null, 2));
  expect(connectionState(ctx.home, record).find((p) => p.part === 'hook')!.state).toBe('changed');
  expect(disconnect(ctx, record.id).kept).toEqual([expect.stringContaining('hook changed since')]);
  expect(JSON.parse(text(file)).hooks.UserPromptSubmit).toHaveLength(1);
  expect(listConnections(ctx.home)).toMatchObject([{ id: record.id, status: 'left', artifacts: [{ part: 'hook' }] }]);
  fs.writeFileSync(file, '{}');
  expect(disconnect(ctx, record.id).kept).toEqual([]);
  expect(listConnections(ctx.home)).toEqual([]);
});

describe('a record that no longer matches the disk', () => {
  it('a deleted project is forgotten, and does not stop the repair of the others', () => {
    const { root, project, at, ctx } = machine();
    const { record } = connect(ctx, host('opencode'), opts('project'));
    const second = path.join(root, 'second');
    fs.mkdirSync(second);
    const other = connect(at(second), host('opencode'), opts('project')).record;
    for (const r of [record, other]) {
      const f = path.join(ctx.home, 'connections', `${r.id}.json`);
      fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(text(f)), status: 'applying', journal: [] }));
    }
    fs.rmSync(project, { recursive: true });
    expect(recoverConnections(at()).map((x) => x.id).sort()).toEqual([record.id, other.id].sort());
    expect(listConnections(ctx.home)).toEqual([]);
    const again = connect(at(second), host('cursor'), opts('project')).record;
    fs.rmSync(second, { recursive: true });
    expect(disconnect(at(second), again.id)).toMatchObject({ removed: [], gone: second });
    expect(listConnections(ctx.home)).toEqual([]);
  });

  it('a damaged record is reported, and connecting again takes over what it had written', () => {
    const { project, ctx } = machine();
    const { record } = connect(ctx, host('opencode'), opts('project'));
    const f = path.join(ctx.home, 'connections', `${record.id}.json`);
    fs.writeFileSync(f, text(f).slice(0, 200));
    expect((api as any).damagedConnections(ctx.home)).toEqual([{ id: record.id, file: f }]);
    expect(() => disconnect(ctx, record.id)).toThrow(/damaged/);
    const again = connect(ctx, host('opencode'), opts('project')).record;
    disconnect(ctx, again.id);
    expect(fs.existsSync(path.join(project, '.agents', 'skills', 'synaptome'))).toBe(false);
    expect(text(path.join(project, 'opencode.json'))).not.toContain('synaptome');
  });

  it('a clone that already holds the same entries can be connected, and keeps them', () => {
    const { root, project, at, ctx } = machine();
    connect(ctx, host('opencode'), opts('project'));
    const clone = path.join(root, 'clone');
    fs.cpSync(project, clone, { recursive: true });
    const { plan, record } = connect(at(clone), host('opencode'), opts('project'));
    expect(plan.changes.every((c) => c.action === 'shared')).toBe(true);
    const files = ['opencode.json', 'AGENTS.md'].map((x) => text(path.join(clone, x)));
    expect(disconnect(at(clone), record.id)).toMatchObject({ removed: [], kept: [] });
    expect(['opencode.json', 'AGENTS.md'].map((x) => text(path.join(clone, x)))).toEqual(files);
  });
});

describe('what the plan says', () => {
  it.each(['aider', 'warp', 'cline', 'goose', 'hermes', 'zed'])('%s in a project: no MCP entry, so the block gives the command and the plan says it', (id) => {
    const { ctx } = machine();
    const plan = planConnection(ctx, host(id), opts('project'));
    expect(plan.changes.some((c) => c.parts.includes('mcp'))).toBe(false);
    expect(plan.changes.find((c) => c.parts.includes('instructions'))!.added.map((l) => l.text).join('\n')).toContain('node "/opt/synaptome.mjs" route');
    expect(plan.notes.join('\n')).toMatch(/No MCP entry/);
  });

  it.each(['copilot-cli', 'grok-build', 'claude-code'])('%s for the account: nothing reminds the agent, and the plan says it', (id) => {
    const { ctx } = machine();
    expect(planConnection(ctx, host(id), opts('user')).notes.join('\n')).toMatch(/--instructions/);
  });

  it('valid files that cannot be edited are not called invalid; the lines to add are named, and then accepted', () => {
    const { ctx } = machine();
    const file = configOf(ctx, 'codex', 'project');
    put(file, 'mcp_servers = {}\n');
    let message = '';
    try {
      planConnection(ctx, host('codex'), opts('project'));
    } catch (e: any) {
      message = e.message;
    }
    expect(message).toMatch(/cannot add/);
    expect(message).not.toMatch(/not valid/);
    put(file, message.slice(message.indexOf('[mcp_servers')));
    expect(connect(ctx, host('codex'), opts('project')).plan.changes.find((c) => c.file === file)!.action).toBe('shared');
    expect(parseConfig(addEntry('// only a note\n', { format: 'jsonc', key: ['mcp'], name: 'synaptome' }, { a: 1 }), 'jsonc')).toEqual({ mcp: { synaptome: { a: 1 } } });
  });
});

it('a program started through a .cmd file ends with its time limit', async () => {
  const { root } = machine();
  const started = path.join(root, 'pid');
  const js = path.join(root, 'slow.js');
  fs.writeFileSync(js, `require('fs').writeFileSync(${JSON.stringify(started)}, String(process.pid)); console.log('started'); setTimeout(() => undefined, 120_000);`);
  let program = process.execPath;
  if (process.platform === 'win32') {
    program = path.join(root, 'slow.cmd');
    fs.writeFileSync(program, `@"${process.execPath}" "${js}" %*\r\n`);
  }
  const r = await api.runHost(program, process.platform === 'win32' ? ['a b'] : [js], { timeoutMs: 5000 });
  expect(r).toMatchObject({ timedOut: true, output: expect.stringMatching(/started[\s\S]*timed out after 5 s/) });
  const pid = Number(fs.readFileSync(started, 'utf8'));
  expect(pid).toBeGreaterThan(0);
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  await vi.waitFor(() => expect(alive()).toBe(false), 5000);
});

it('a newer failure limits the level, and a scope that failed is not covered by the other', () => {
  const m = host('codex');
  const rec = (date: string, ...checks: [string, string, string][]) => ({ host: 'codex', hostVersion: '1', synaptome: 'x', os: 'linux', date, method: 'host' as const, checks: checks.map(([stage, result, detail]) => ({ feature: 'mcp' as const, stage: stage as any, result: result as any, detail })) });
  expect(featureStatus(m, 'mcp', [rec('2026-12-01', ['loaded', 'pass', 'd']), rec('2026-12-20', ['config-read', 'fail', 'd'])]).level).toBe('experimental');
  const split = rec('2026-12-20', ['loaded', 'pass', 'user scope: a'], ['config-read', 'fail', 'project scope: b']);
  expect(featureStatus(m, 'mcp', [split])).toMatchObject({ level: 'native verified', scope: 'user' });
  expect(featureStatus(m, 'mcp', [rec('2026-12-20', ['loaded', 'pass', 'user scope: a'], ['loaded', 'pass', 'project scope: a'])])).toMatchObject({ level: 'native verified', scope: null });
  const { hosts: h, evidence } = loadHosts();
  expect(api.matrixMarkdown(api.hostMatrix(h, evidence)).split('\n').filter((l) => /^\| \[(Pi|Cline|Goose|GitHub Copilot CLI)/.test(l)).every((l) => /\(user scope\)/.test(l))).toBe(true);
});

it('a manifest saved with a byte order mark is read', () => {
  const { ctx } = machine();
  put(path.join(ctx.home, 'hosts', 'my-host.json'), `\ufeff${JSON.stringify({ schema: 'synaptome.host/1', id: 'my-host', title: 'My Host', vendor: 'V', kind: 'cli', lifecycle: 'active', docs: 'https://example.com/docs', checked: '2026-12-01', detect: { programs: ['my-host'] }, skills: { user: { dir: '{home}/.my-host/skills' } } })}`);
  const c = loadHosts(ctx.home);
  expect(c.problems).toEqual([]);
  expect(c.custom.has('my-host')).toBe(true);
});
