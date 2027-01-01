import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BUDGET, type ConnectContext, type ConnectOptions, connect, connectionState, descriptionsGuard, disconnect, hostEnv, isOutdated, listConnections, loadHosts, renewConnections, setNamesOnly, showDescriptions } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const claude = loadHosts().hosts.find((h) => h.id === 'claude-code')!;

function connected(settings: string | null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "synaptome names' only-"));
  roots.push(root);
  const project = path.join(root, 'project');
  const file = path.join(project, '.claude', 'settings.local.json');
  fs.mkdirSync(settings === null ? project : path.dirname(file), { recursive: true });
  if (settings !== null) fs.writeFileSync(file, settings);
  const launch = path.join(root, 'home', 'launch.mjs');
  fs.mkdirSync(path.dirname(launch));
  fs.writeFileSync(launch, '');
  const ctx: ConnectContext = { home: path.dirname(launch), env: hostEnv(project, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) };
  const start = { server: { command: 'node', args: [launch] }, cli: `node "${launch}"`, launcher: launch, launch };
  const { record } = connect(ctx, claude, { ...start, scope: 'project' } satisfies ConnectOptions);
  const text = () => fs.readFileSync(file, 'utf8');
  return { root, project, file, launch, ctx, start, id: record.id, text, value: () => JSON.parse(text().replace(/^\uFEFF/, '')), set: (on: boolean) => setNamesOnly(ctx, claude, record.id, start, on) };
}

const THEIRS: Record<string, string | null> = {
  'no file': null,
  'an empty object': '{}\n',
  'other settings': '{\n  "permissions": {\n    "allow": ["Bash(ls:*)"]\n  }\n}\n',
  'Windows line ends': '{\r\n  "model": "x",\r\n  "env": { "A": "1" }\r\n}\r\n',
  'a byte order mark': '\uFEFF{\n  "model": "x"\n}\n',
  'tabs and no last line end': '{\n\t"model": "x",\n\t"hooks": {\n\t\t"SessionStart": [\n\t\t\t{ "hooks": [{ "type": "command", "command": "echo mine" }] }\n\t\t]\n\t}\n}',
  'one line': '{"model":"x","hooks":{"Stop":[]}}',
};

describe.each(Object.entries(THEIRS))('listing skills by name only, beside %s', (_, settings) => {
  it('changes one value and one guard, and off puts back every byte', () => {
    const c = connected(settings);
    const [before, was] = [c.text(), c.value()];
    expect(c.set(true)).toMatchObject({ file: c.file, changed: true, kept: false });
    const now = c.value();
    expect(now[BUDGET.name]).toBe(BUDGET.value);
    expect(now.hooks.SessionStart).toHaveLength(was.hooks.SessionStart.length + 1);
    expect({ ...now, [BUDGET.name]: undefined, hooks: { ...now.hooks, SessionStart: was.hooks.SessionStart } }).toEqual(was);
    expect(connectionState(c.ctx.home, listConnections(c.ctx.home)[0]).every((p) => p.state === 'ok')).toBe(true);
    const on = c.text();
    expect(c.set(true).changed).toBe(false);
    expect(c.text()).toBe(on);
    expect(c.set(false)).toMatchObject({ changed: true, kept: false });
    expect(c.text()).toBe(before);
    expect(c.set(false).changed).toBe(false);
  });

  it('leaves nothing when the host is disconnected while it is on', () => {
    const c = connected(settings);
    c.set(true);
    disconnect(c.ctx, c.id, claude);
    if (settings === null) expect(fs.existsSync(c.file)).toBe(false);
    else expect(c.text()).toBe(settings);
  });

  it('shows the descriptions again after a failure, and can then be switched off or on', () => {
    const c = connected(settings);
    const before = c.text();
    c.set(true);
    const on = c.text();
    fs.mkdirSync(path.join(c.project, 'src', 'deep'), { recursive: true });
    expect(showDescriptions(path.join(c.project, 'src', 'deep'))).toBe(c.file);
    expect(c.value()[BUDGET.name]).toBeUndefined();
    expect(showDescriptions(c.project)).toBeNull();
    expect(connectionState(c.ctx.home, listConnections(c.ctx.home)[0]).find((p) => p.part === 'names')!.state).toBe('missing');
    c.set(true);
    expect(c.text()).toBe(on);
    showDescriptions(c.project);
    c.set(false);
    expect(c.text()).toBe(before);
  });

  it('is undone by the guard without Synaptome, and only then', () => {
    const c = connected(settings);
    const before = c.text();
    c.set(true);
    const guard = (launch: string, env: NodeJS.ProcessEnv = process.env) => {
      const { command, shell } = (descriptionsGuard(c.file, launch, process.platform) as any).hooks[0];
      const r = shell === 'powershell' ? spawnSync(path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', env }) : spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', env });
      expect([r.status, r.stderr]).toEqual([0, '']);
    };
    const [on, was] = [c.text(), c.value()];
    guard(c.launch);
    expect(c.text()).toBe(on);
    guard(path.join(c.root, 'gone.mjs'));
    expect(c.value()).toEqual({ ...was, [BUDGET.name]: undefined });
    c.set(false);
    expect(c.text()).toBe(before);
    c.set(true);
    const none = path.join(c.root, 'no programs');
    fs.mkdirSync(none);
    if (process.platform !== 'win32') for (const name of ['mktemp', 'sed', 'cat', 'rm']) fs.symlinkSync(spawnSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim(), path.join(none, name));
    guard(c.launch, { SystemRoot: process.env.SystemRoot, PATH: none });
    expect(c.value()[BUDGET.name]).toBeUndefined();
  }, 60_000);
});

it.skipIf(process.platform !== 'win32')('finds Node.js on Windows under each name it is installed as, and loads no module of PowerShell', () => {
  const c = connected('{"model":"x"}');
  c.set(true);
  const on = c.text();
  const { command } = (descriptionsGuard(c.file, c.launch, 'win32') as any).hooks[0];
  expect(command).not.toMatch(/\b(Get|Test|New|Set)-\w+/);
  const folder = path.join(c.root, 'node here');
  fs.mkdirSync(folder);
  const run = (PATH: string) => spawnSync(path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot, PATH } });
  for (const name of ['node.exe', 'node.cmd']) {
    fs.writeFileSync(path.join(folder, name), '');
    expect(run(`C:\\nowhere;;"${folder}"`)).toMatchObject({ status: 0, stderr: '' });
    expect(c.text()).toBe(on);
    fs.rmSync(path.join(folder, name));
  }
  expect(run(folder)).toMatchObject({ status: 0, stderr: '' });
  expect(c.value()[BUDGET.name]).toBeUndefined();
}, 60_000);

describe('what a person changed', () => {
  it('stays when it was added while the names were on', () => {
    const c = connected('{\n  "model": "x"\n}\n');
    const before = c.value();
    c.set(true);
    fs.writeFileSync(c.file, c.text().replace('"model": "x"', '"model": "y"').replace(/\n}\s*$/, ',\n  "theme": "dark"\n}\n'));
    c.set(false);
    expect(c.value()).toEqual({ ...before, model: 'y', theme: 'dark' });
  });

  it('stays when it is the value itself', () => {
    const c = connected('{}\n');
    c.set(true);
    fs.writeFileSync(c.file, c.text().replace('0.0001', '0.02'));
    expect(showDescriptions(c.project)).toBeNull();
    expect(() => c.set(true)).toThrow(/already has a value of its own/);
    expect(c.set(false).kept).toBe(true);
    expect(c.value()[BUDGET.name]).toBe(0.02);
  });

  it('is never replaced', () => {
    const settings = `{\n  "${BUDGET.name}": 0.05\n}\n`;
    const c = connected(settings);
    const before = c.text();
    expect(() => c.set(true)).toThrow(/already has a value of its own/);
    expect(c.text()).toBe(before);
    expect(connectionState(c.ctx.home, listConnections(c.ctx.home)[0]).some((p) => p.part === 'names')).toBe(false);
  });

  it('is not touched when the file cannot be read', () => {
    const c = connected('{}\n');
    fs.writeFileSync(c.file, '{ broken');
    expect(() => c.set(true)).toThrow(/not valid JSON/);
    expect(showDescriptions(c.project)).toBeNull();
    expect(c.text()).toBe('{ broken');
  });
});

it('is off for a new connection, and survives a renewal only when it was on', () => {
  const c = connected('{}\n');
  expect(c.text()).not.toContain(BUDGET.name);
  const renew = (start: typeof c.start) => renewConnections(c.ctx, [{ id: c.id, manifest: claude, env: c.ctx.env, launch: start }]);
  const moved = { ...c.start, hookCli: 'node "/another/place/launch.mjs"' };
  renew(moved);
  expect(c.text()).not.toContain(BUDGET.name);
  c.set(true);
  expect(isOutdated(claude, listConnections(c.ctx.home)[0], moved, c.ctx.env)).toBe(false);
  renew(moved);
  expect(c.value()[BUDGET.name]).toBe(BUDGET.value);
  expect(c.value().hooks.SessionStart.at(-1).hooks[0].command).toContain('launch.mjs');
});

it('is not hidden again by a renewal after a failure', () => {
  const c = connected('{}\n');
  c.set(true);
  showDescriptions(c.project);
  const moved = { ...c.start, hookCli: 'node "/another/place/launch.mjs"' };
  renewConnections(c.ctx, [{ id: c.id, manifest: claude, env: c.ctx.env, launch: moved }]);
  expect(c.text()).toContain('/another/place/launch.mjs');
  expect(c.text()).not.toContain(BUDGET.name);
  expect(isOutdated(claude, listConnections(c.ctx.home)[0], moved, c.ctx.env)).toBe(false);
  disconnect(c.ctx, c.id, claude);
  expect(c.text()).toBe('{}\n');
});

it('needs Claude Code, connected with its hook', () => {
  const c = connected('{}\n');
  expect(() => setNamesOnly(c.ctx, claude, 'claude-code--project--0', c.start, true)).toThrow(/no connection/);
  expect(() => setNamesOnly(c.ctx, claude, c.id, { ...c.start, launch: undefined }, true)).toThrow(/cannot list skills by name only/);
  expect(() => setNamesOnly(c.ctx, loadHosts().hosts.find((h) => h.id === 'codex')!, c.id, c.start, true)).toThrow(/cannot list skills by name only/);
});
