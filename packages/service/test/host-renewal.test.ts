import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PRODUCT, tempSystem } from '@synaptome/core';
import { type ConnectOptions, connect, hostEnv, loadHosts } from '@synaptome/hosts';
import { connectHost, disconnectHost, listHostConnections, planHost, renewHosts } from '../src/hosts';

const OLD = `${PRODUCT.bin}@0.9.0`;
let sys: ReturnType<typeof tempSystem>;
let project: string;
beforeEach(() => {
  sys = tempSystem();
  project = path.join(sys.home, 'project');
  fs.mkdirSync(project);
});
afterEach(() => sys.dispose());

const at = (file: string) => path.join(project, file);
const text = (file: string) => fs.readFileSync(at(file), 'utf8');
const files = () => Object.fromEntries(fs.readdirSync(project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort().map((f) => [path.relative(project, f), fs.readFileSync(f, 'utf8')]));
const launch = { server: { command: 'npx', args: ['-y', OLD, 'mcp'] }, cli: `npx -y ${OLD}`, launcher: null };
const connectOld = (id: string, more: Partial<ConnectOptions> = {}) =>
  connect({ home: sys.home, env: hostEnv(project) }, loadHosts().hosts.find((h) => h.id === id)!, { scope: 'project', parts: { mcp: true, skill: true }, ...launch, ...more }).record.id;
const connections = () => listHostConnections(sys);

it('renews what another version wrote for hosts that share files, and can still give back every byte', () => {
  fs.writeFileSync(at('AGENTS.md'), '# rules');
  fs.writeFileSync(at('opencode.json'), '{\n  "model": "x"\n}\n');
  const before = files();
  const ids = ['opencode', 'codex', 'claude-code'].map((id) => connectOld(id));
  expect(connections().map((c) => c.outdated)).toEqual(ids.map(() => 'its files were written by another version'));

  expect(renewHosts(sys, ids).map((r) => r.error)).toEqual([null, null, null]);
  expect(connections().map((c) => [c.outdated, c.parts.every((p) => p.state === 'ok')])).toEqual(ids.map(() => [null, true]));
  expect(Object.values(files()).join('\n')).not.toContain(OLD);
  expect(text('opencode.json')).toContain(`${PRODUCT.bin}@${PRODUCT.version}`);

  for (const id of ids) expect(disconnectHost(sys, id).kept).toEqual([]);
  expect(files()).toEqual(before);
});

it('leaves a host with an edited part as it was, and renews the others', () => {
  const edited = connectOld('opencode', { parts: { mcp: true, skill: false } });
  const other = connectOld('claude-code');
  fs.writeFileSync(at('AGENTS.md'), text('AGENTS.md').replace('This project', 'My project'));
  const mine = [text('AGENTS.md'), text('opencode.json')];
  const r = renewHosts(sys, [edited, other]);
  expect(r.find((x) => x.id === edited)!.error).toMatch(/AGENTS\.md was changed since/);
  expect(r.find((x) => x.id === other)!.error).toBeNull();
  expect([text('AGENTS.md'), text('opencode.json')]).toEqual(mine);
  expect(connections().find((c) => c.id === edited)!.outdated).toBeTruthy();
});

it('puts everything back when a host cannot be connected again', () => {
  const id = connectOld('opencode');
  const other = connectOld('claude-code');
  const before = files();
  fs.rmSync(at('.mcp.json'));
  fs.writeFileSync(at('.mcp.json'), '{ "mcpServers": ');
  const r = renewHosts(sys, [other]);
  expect(r[0].error).toBeTruthy();
  expect(files()).toEqual({ ...before, '.mcp.json': '{ "mcpServers": ' });
  expect(connections().map((c) => c.id).sort()).toEqual([id, other].sort());
});

it('keeps the choices of the person and the approval of the server', () => {
  const id = connectOld('claude-code', { parts: { mcp: true, skill: false }, observe: false });
  const record = path.join(sys.home, 'connections', `${id}.json`);
  const { options: _, ...old } = JSON.parse(fs.readFileSync(record, 'utf8'));
  fs.writeFileSync(record, JSON.stringify(old));
  const settings = path.join('.claude', 'settings.local.json');
  fs.writeFileSync(at(settings), JSON.stringify({ ...JSON.parse(text(settings)), enabledMcpjsonServers: [PRODUCT.mcpName] }, null, 2));
  expect(renewHosts(sys, [id])).toEqual([{ id, error: null }]);
  const now = JSON.parse(text(settings));
  expect(now.enabledMcpjsonServers).toEqual([PRODUCT.mcpName]);
  expect(Object.keys(now.hooks).sort()).toEqual(['PreToolUse', 'UserPromptSubmit']);
  expect(now.hooks.PreToolUse).toHaveLength(1);
  expect(connections()[0]).toMatchObject({ outdated: null });
  expect(connections()[0].parts.map((p) => p.part).sort()).toEqual(['hook', 'mcp']);
});

it('keeps two hooks under one event apart when the person changed one of them', () => {
  const target = { host: 'claude-code', project };
  connectHost(sys, { ...target, expect: planHost(sys, target).fingerprint });
  const { id } = connections()[0];
  const settings = path.join('.claude', 'settings.local.json');
  const now = JSON.parse(text(settings));
  now.hooks.PreToolUse.find((e: any) => e.matcher === 'Agent').hooks[0].timeout = 7;
  fs.writeFileSync(at(settings), JSON.stringify(now));
  expect(connections()[0].parts.filter((p) => p.state !== 'ok')).toHaveLength(1);
  const { kept } = disconnectHost(sys, id);
  expect(kept).toHaveLength(1);
  expect(JSON.parse(text(settings)).hooks).toEqual({ PreToolUse: [expect.objectContaining({ matcher: 'Agent' })] });
});

it.each(['a$HOME', 'a`id`', '%TEMP%'])('does not write commands that a shell would change: %s', (name) => {
  const home = path.join(sys.home, name);
  const at = { home, env: hostEnv(project) };
  const before = files();
  const o: ConnectOptions = { scope: 'project', server: { command: 'node', args: [] }, cli: `node "x.mjs" --home "${home}"`, launcher: 'x.mjs' };
  expect(() => connect(at, loadHosts().hosts.find((h) => h.id === 'codex')!, o)).toThrow(/a shell replaces/);
  expect(files()).toEqual(before);
  expect(connect(at, loadHosts().hosts.find((h) => h.id === 'codex')!, { ...o, launcher: null }).record.status).toBe('connected');
});

it('says nothing about a connection of this version, and names a copy that is gone', () => {
  const target = { host: 'opencode', project };
  connectHost(sys, { ...target, expect: planHost(sys, target).fingerprint });
  expect(connections()[0].outdated).toBeNull();
  const gone = path.join(sys.home, 'gone', 'synaptome.mjs');
  connectOld('claude-code', { server: { command: 'node', args: [gone, 'mcp'] }, cli: `node "${gone}"`, launcher: gone });
  expect(connections().find((c) => c.host === 'claude-code')!.outdated).toContain('no longer exists');
});
