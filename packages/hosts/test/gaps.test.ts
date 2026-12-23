import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { sha256 } from '@synaptome/ownership';
import { type ConnectContext, type ConnectOptions, type HostScope, connect, connectionState, disconnect, hostEnv, hostVersion, listConnections, loadHosts } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const { hosts } = loadHosts();
const host = (id: string) => hosts.find((h) => h.id === id)!;
const opts = (scope: HostScope): ConnectOptions => ({ scope, server: { command: 'node', args: ['/opt/synaptome.mjs', 'mcp'] }, cli: 'node "/opt/synaptome.mjs"', launcher: null });
function machine() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-gaps-')));
  roots.push(root);
  const project = path.join(root, 'Project');
  fs.mkdirSync(path.join(root, 'person'), { recursive: true });
  fs.mkdirSync(project);
  const at = (dir?: string): ConnectContext => ({ home: path.join(root, 'synaptome'), env: hostEnv(dir, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) });
  return { root, project, at };
}

it('an environment variable that is empty or relative does not move the folders of the hosts', () => {
  const home = os.homedir();
  for (const value of ['', 'config']) {
    const e = hostEnv(undefined, { XDG_CONFIG_HOME: value, APPDATA: value, SYNAPTOME_HOST_HOME: '' }, 'linux');
    expect(e).toMatchObject({ home, config: path.join(home, '.config'), appdata: path.join(home, '.config') });
  }
  const own = path.join(home, 'own-config');
  expect(hostEnv(undefined, { XDG_CONFIG_HOME: own }, 'linux')).toMatchObject({ config: own, appdata: own });
  expect(hostEnv(undefined, {}, 'win32').appdata).toBe(path.join(home, 'AppData', 'Roaming'));
});

it.skipIf(process.platform === 'linux')('two hosts that were connected with the folder in other letter case share their files', () => {
  const { project, at } = machine();
  const first = connect(at(project), host('opencode'), opts('project')).record;
  const other = path.join(path.dirname(project), 'pROJECT');
  const second = connect(at(other), host('cursor'), opts('project')).record;
  const shared = path.join(project, '.agents', 'skills', 'synaptome', 'SKILL.md');
  expect(second.artifacts.map((a) => a.file.toLowerCase())).toContain(shared.toLowerCase());
  expect(disconnect(at(project), first.id).stillUsed.length).toBeGreaterThan(0);
  expect(fs.existsSync(shared)).toBe(true);
  disconnect(at(other), second.id);
  expect(fs.readdirSync(project)).toEqual([]);
});

it('a changed part that was left behind stays on record when the host is connected again without it', () => {
  const { project, at } = machine();
  const ctx = at(project);
  const file = path.join(project, '.claude', 'settings.local.json');
  const { record } = connect(ctx, host('claude-code'), opts('project'));
  const edited = JSON.parse(fs.readFileSync(file, 'utf8'));
  edited.hooks.UserPromptSubmit[0].hooks[0].timeout = 77;
  fs.writeFileSync(file, JSON.stringify(edited, null, 2));
  expect(disconnect(ctx, record.id).kept).toHaveLength(1);
  connect(ctx, host('claude-code'), { ...opts('project'), parts: { hook: false } });
  expect(disconnect(ctx, record.id).kept).toEqual([expect.stringContaining('hook changed since')]);
  fs.writeFileSync(file, '{}');
  expect(disconnect(ctx, record.id).kept).toEqual([]);
  expect(listConnections(ctx.home)).toEqual([]);
});

it('a number in an error message is not taken for the version of a host', async () => {
  const { root } = machine();
  const js = path.join(root, 'old.js');
  fs.writeFileSync(js, `console.error('needs Node.js 26.1.0 or newer'); process.exit(1);`);
  let program = path.join(root, 'old.cmd');
  if (process.platform === 'win32') fs.writeFileSync(program, `@"${process.execPath}" "${js}" %*\r\n`);
  else fs.writeFileSync((program = path.join(root, 'old')), `#!/bin/sh\nexec '${process.execPath}' '${js}'\n`, { mode: 0o755 });
  expect(await hostVersion(host('codex'), program)).toBeNull();
});

it('a connection that was cut off is repaired before another one is made or taken away', () => {
  const { root, project, at } = machine();
  const ctx = at(project);
  const mcp = path.join(project, '.cursor', 'mcp.json');
  const cut = () => {
    const { record } = connect(ctx, host('cursor'), opts('project'));
    const file = path.join(root, 'synaptome', 'connections', `${record.id}.json`);
    const journal = record.artifacts.filter((a) => a.created).map((a) => ({ file: a.file, before: null, afterSha: sha256(fs.readFileSync(a.file, 'utf8')) }));
    fs.writeFileSync(file, JSON.stringify({ ...record, status: 'applying', journal }));
  };
  const first = connect(ctx, host('opencode'), opts('project')).record;
  cut();
  disconnect(ctx, first.id);
  expect(fs.existsSync(mcp)).toBe(false);
  expect(fs.readdirSync(project)).toEqual([]);
  cut();
  const second = connect(ctx, host('opencode'), opts('project')).record;
  expect(listConnections(ctx.home).map((r) => r.id)).toEqual([second.id]);
  expect(fs.existsSync(path.join(project, '.agents', 'skills', 'synaptome', 'SKILL.md'))).toBe(true);
  disconnect(ctx, second.id);
  expect(fs.readdirSync(project)).toEqual([]);
});

it('a failed connection leaves the record of what an earlier one left behind', () => {
  const { project, at } = machine();
  const ctx = at(project);
  const file = path.join(project, '.claude', 'settings.local.json');
  const { record } = connect(ctx, host('claude-code'), opts('project'));
  const edited = JSON.parse(fs.readFileSync(file, 'utf8'));
  edited.hooks.UserPromptSubmit[0].hooks[0].timeout = 77;
  fs.writeFileSync(file, JSON.stringify(edited, null, 2));
  disconnect(ctx, record.id);
  const write = fs.renameSync;
  let calls = 0;
  fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    if (!String(to).includes('connections') && ++calls === 1) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return write(from, to);
  }) as typeof fs.renameSync;
  try {
    expect(() => connect(ctx, host('claude-code'), { ...opts('project'), parts: { hook: false } })).toThrow(/disk full/);
  } finally {
    fs.renameSync = write;
  }
  expect(listConnections(ctx.home)).toMatchObject([{ id: record.id, status: 'left' }]);
});

it('a skill of ours is still ours after the line endings of the project changed', () => {
  const { project, at } = machine();
  const ctx = at(project);
  const { record } = connect(ctx, host('opencode'), opts('project'));
  const skill = record.artifacts.find((a) => a.address.kind === 'skill')!.file;
  fs.writeFileSync(skill, fs.readFileSync(skill, 'utf8').replace(/\r?\n/g, '\r\n'));
  expect(connectionState(ctx.home, record).filter((p) => p.state !== 'ok')).toEqual([]);
  expect(disconnect(ctx, record.id).kept).toEqual([]);
  expect(fs.readdirSync(project)).toEqual([]);
});
