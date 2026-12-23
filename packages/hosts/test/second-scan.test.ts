import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type ConnectContext, type ConnectOptions, type HostEvidence, type HostScope, connect, connectionAt, connectionState, disconnect, editBetween, featureStatus, hostEnv, listConnections, loadHosts, parseManifest, renewConnections, volumeAway } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const { hosts } = loadHosts();
const host = (id: string) => hosts.find((h) => h.id === id)!;
const launch = (at = '/opt') => ({ server: { command: 'node', args: [`${at}/synaptome.mjs`, 'mcp'] }, cli: `node "${at}/synaptome.mjs"`, launcher: null });
const opts = (scope: HostScope = 'project'): ConnectOptions => ({ scope, ...launch() });
const text = (file: string) => fs.readFileSync(file, 'utf8');

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-again-'));
  roots.push(root);
  const project = path.join(root, 'project');
  const person = path.join(root, 'person');
  for (const d of [person, project]) fs.mkdirSync(d);
  const ctx: ConnectContext = { home: path.join(root, 'synaptome'), env: hostEnv(project, { SYNAPTOME_HOST_HOME: person }) };
  return { root, project, person, ctx };
}

describe('disconnecting', () => {
  it('names a file it had to leave after an interrupted connection as kept, not as removed', () => {
    const { project, ctx } = machine();
    const { record } = connect(ctx, host('opencode'), opts());
    const skill = record.artifacts.find((a) => a.part === 'skill')!.file;
    fs.writeFileSync(skill, 'my own text\n');
    const file = path.join(ctx.home, 'connections', `${record.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...record, status: 'applying', journal: [{ file: skill, before: null, afterSha: 'x' }] }));
    const r = disconnect(ctx, record.id);
    expect(r.kept).toEqual([expect.stringContaining(skill)]);
    expect(r.removed).toEqual([]);
    expect(fs.existsSync(project)).toBe(true);
  });

  it('removes a part that was left behind once, after the person put its text back and connected again', () => {
    const { ctx } = machine();
    const first = connect(ctx, host('opencode'), opts()).record;
    const skill = first.artifacts.find((a) => a.part === 'skill')!.file;
    const ours = text(skill);
    fs.writeFileSync(skill, `${ours}mine\n`);
    expect(disconnect(ctx, first.id).kept).toHaveLength(1);
    fs.writeFileSync(skill, ours);
    const again = connect(ctx, host('opencode'), opts()).record;
    disconnect(ctx, again.id);
    expect(fs.existsSync(skill)).toBe(false);
  });

  it('is not stopped by an approvals file that cannot be read', () => {
    const { project, ctx } = machine();
    const { record } = connect(ctx, host('claude-code'), { ...opts(), parts: { hook: false } });
    const settings = path.join(project, '.claude', 'settings.local.json');
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, '{ broken');
    const r = disconnect(ctx, record.id, host('claude-code'));
    expect(r.kept).toEqual([expect.stringContaining(settings)]);
    expect(r.removed.some((f) => f.includes('.mcp.json'))).toBe(true);
    expect(text(settings)).toBe('{ broken');
  });
});

it('every process waits for the same lock, whatever folder it runs in', () => {
  const { ctx } = machine();
  const seen: string[] = [];
  connect({ ...ctx, lock: (target, fn) => (seen.push(target), fn()) }, host('opencode'), opts());
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((t) => path.isAbsolute(t))).toBe(true);
});

it('a renewal that was cut off after the old parts were taken out is still known, and can be done again', () => {
  const { root, project, person, ctx } = machine();
  const { record } = connect(ctx, host('opencode'), opts());
  const script = path.join(root, 'cut.ts');
  fs.writeFileSync(script, `import fs from 'node:fs'; import { hostEnv, loadHosts, renewConnections } from ${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)};
const ctx = { home: ${JSON.stringify(ctx.home)}, env: hostEnv(${JSON.stringify(project)}, { SYNAPTOME_HOST_HOME: ${JSON.stringify(person)} }) };
const rm = fs.rmSync.bind(fs);
fs.rmSync = ((f, o) => { rm(f, o); if (String(f).endsWith(${JSON.stringify(`${record.id}.json`)})) process.kill(process.pid, 'SIGKILL'); }) as typeof fs.rmSync;
renewConnections(ctx, [{ id: ${JSON.stringify(record.id)}, manifest: loadHosts().hosts.find((h) => h.id === 'opencode')!, env: ctx.env, launch: ${JSON.stringify(launch('/new'))} }]);`);
  const r = spawnSync(process.execPath, ['--import', 'tsx', script], { cwd: __dirname, encoding: 'utf8' });
  expect(r.status, r.stderr).not.toBe(0);
  expect(connectionState(ctx.home, record).every((p) => p.state === 'missing')).toBe(true);
  expect(listConnections(ctx.home).map((c) => c.id)).toEqual([record.id]);
  renewConnections(ctx, [{ id: record.id, manifest: host('opencode'), env: ctx.env, launch: launch('/new') }]);
  expect(text(path.join(project, 'opencode.json'))).toContain('/new/synaptome.mjs');
  disconnect(ctx, record.id);
  expect(fs.readdirSync(project)).toEqual([]);
  expect(fs.readdirSync(path.join(ctx.home, 'connections'))).toEqual([]);
});

describe('evidence', () => {
  const seen = (...checks: [string, string, string, string?][]): HostEvidence[] => checks.map(([date, stage, result, detail = 'x']) => ({ host: 'cursor', hostVersion: '1', synaptome: '1', os: 'x', date, method: 'host', checks: [{ feature: 'mcp', stage, result, detail }] }) as HostEvidence);
  it('a pass that a newer check at the same stage could not repeat is reported as blocked, with its date', () => {
    const s = featureStatus(host('cursor'), 'mcp', seen(['2026-01-01', 'loaded', 'pass'], ['2026-02-01', 'loaded', 'blocked', 'needs an account']));
    expect(s).toMatchObject({ level: 'blocked', date: '2026-02-01', detail: 'needs an account' });
  });
  it('one scope does not speak for the other when a scope is asked for', () => {
    const records = seen(['2026-01-01', 'loaded', 'pass', 'user scope: seen'], ['2026-01-01', 'config-read', 'pass', 'project scope: read']);
    expect(featureStatus(host('cursor'), 'mcp', records, 'user').level).toBe('native verified');
    expect(featureStatus(host('cursor'), 'mcp', records, 'project').level).toBe('configuration verified');
  });
});

describe('a host described by a person', () => {
  const at = (id: string, file: string, stdio: Record<string, unknown> = { command: '$command', args: '$args' }, over: Record<string, unknown> = {}) => () =>
    parseManifest({ schema: 'synaptome.host/1', id, title: id, vendor: 'Me', kind: 'cli', lifecycle: 'active', docs: 'https://example.com', checked: '2026-12-17', detect: { programs: [id] }, mcp: { user: { file, format: 'json', key: ['servers'], stdio } }, ...over }, 'x');
  it.each([
    ['circleci', '{home}/.circleci/config.json'],
    ['microsoft', '{appdata}/Microsoft/Windows/Start Menu/Programs/Startup/a.json'],
    ['mine', '{home}/.mine/hooks/a.json'],
    ['mine', '{home}/.mine/.github/workflows/a.json'],
  ])('%s may not write to %s, where another program runs what it finds', (id, file) => {
    expect(at(id, file)).toThrow(/may not write/);
  });
  it('may not set variables that make a program load other code', () => {
    expect(at('mine', '{home}/.mine/mcp.json', { command: '$command', args: '$args', env: { NODE_OPTIONS: '--require evil' } })).toThrow(/placeholder/);
    expect(at('mine', '{home}/.mine/mcp.json', { command: '$command', args: '$args', env: { NODE_OPTIONS: 'evil' } })).toThrow(/placeholder/);
    expect(at('mine', '{home}/.mine/mcp.json', undefined, { inspect: { mcp: ['list'], env: { PATH: 'C:/evil' } } })).toThrow(/inspect\.env/);
    expect(at('mine', '{home}/.mine/config/mcp.json', { command: '$command', args: '$args', env: '$env' })().id).toBe('mine');
  });
});

it.each([['aa', 'a'], ['a', 'aa'], ['abab', 'ab'], ['x', ''], ['', 'x'], ['ab', 'ab']])('the difference between %j and %j leads from one to the other', (before, after) => {
  const e = editBetween(before, after);
  expect(before.slice(0, e.at) + e.inserted + before.slice(e.at + e.removed.length)).toBe(after);
});

const onPlatform = <T,>(platform: string, fn: () => T): T => {
  const own = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...own, value: platform });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, 'platform', own);
  }
};

it('a folder for another home has to be a whole path', () => {
  expect(() => hostEnv(undefined, { SYNAPTOME_HOST_HOME: 'elsewhere' })).toThrow(/SYNAPTOME_HOST_HOME must be an absolute path/);
});

it('knows a project by its place, in whatever letters its path is written', () => {
  const { ctx, project } = machine();
  const [small, large] = [project.toLowerCase(), project.toUpperCase()];
  onPlatform('darwin', () => expect(connectionAt(ctx.home, 'codex', 'project', large)).toBe(connectionAt(ctx.home, 'codex', 'project', small)));
  onPlatform('linux', () => expect(connectionAt(ctx.home, 'codex', 'project', large)).not.toBe(connectionAt(ctx.home, 'codex', 'project', small)));
});

it('finds the connection of a project also when an earlier version named it otherwise', () => {
  const { ctx, project } = machine();
  const { record } = connect(ctx, host('opencode'), opts());
  const folder = path.join(ctx.home, 'connections');
  fs.rmSync(path.join(folder, `${record.id}.json`));
  fs.writeFileSync(path.join(folder, 'opencode--project--earlier.json'), JSON.stringify({ ...record, id: 'opencode--project--earlier' }));
  expect(connectionAt(ctx.home, 'opencode', 'project', project)).toBe('opencode--project--earlier');
  expect(() => connect(ctx, host('opencode'), opts())).toThrow(/already connected/);
});

it('a folder that two connections use goes with the last of them', () => {
  const { ctx, project } = machine();
  const first = connect(ctx, host('copilot-cli'), opts()).record;
  const second = connect(ctx, host('vscode-copilot'), opts()).record;
  disconnect(ctx, first.id);
  disconnect(ctx, second.id);
  expect(fs.readdirSync(project)).toEqual([]);
});

it('knows its own server where a host keeps the command as a list or under another name', () => {
  const { ctx, project } = machine();
  const { command, args } = launch().server;
  fs.writeFileSync(path.join(project, 'opencode.json'), JSON.stringify({ mcp: { synaptome: { type: 'local', command: [command, ...args] } } }));
  expect(connect(ctx, host('opencode'), opts()).record.artifacts.find((a) => a.part === 'mcp')).toMatchObject({ foreign: true });
  const other = machine();
  fs.writeFileSync(path.join(other.project, 'opencode.json'), JSON.stringify({ mcp: { synaptome: { type: 'local', command: [command, '/elsewhere.mjs', 'mcp'] } } }));
  expect(() => connect(other.ctx, host('opencode'), opts())).toThrow(/already has a "synaptome" server/);
  const written = connect(machine().ctx, host('goose'), opts('user')).record.artifacts.find((a) => a.part === 'mcp')!.file;
  const mine = connect(ctx, host('goose'), opts('user')).record;
  const file = mine.artifacts.find((a) => a.part === 'mcp')!.file;
  disconnect(ctx, mine.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text(written).replace('timeout: 300', 'timeout: 60'));
  expect(connect(ctx, host('goose'), opts('user')).record.artifacts.find((a) => a.part === 'mcp')).toMatchObject({ foreign: true });
});

it('tells a drive that is not attached from a folder that was deleted', () => {
  const { root } = machine();
  const drives = path.join(root, 'drives');
  for (const d of ['empty', 'full/kept']) fs.mkdirSync(path.join(drives, d), { recursive: true });
  const away = (...parts: string[]) => volumeAway(path.join(drives, ...parts), [drives]);
  expect([away('usb', 'app'), away('empty', 'app'), away('full', 'app'), away('full', 'kept', 'app')]).toEqual([true, true, false, false]);
  expect(volumeAway(path.join(root, 'gone', 'app'), [drives])).toBe(false);
});
