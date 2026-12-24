import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type ConnectContext, type ConnectOptions, type HostManifest, type HostScope, connect, disconnect, hostEnv, isOutdated, listConnections, loadHosts, parseManifest, renewConnections } from '../src/index';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const antigravity = loadHosts().hosts.find((h) => h.id === 'antigravity')!;
const launch = { server: { command: 'node', args: ['/opt/synaptome.mjs', 'mcp'] }, cli: 'node "/opt/synaptome.mjs"', launcher: null };
const opts = (scope: HostScope): ConnectOptions => ({ scope, parts: { mcp: true, skill: true }, ...launch });

function machine() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-plugin-'));
  roots.push(root);
  const project = path.join(root, 'project');
  const person = path.join(root, 'person');
  fs.mkdirSync(project);
  fs.mkdirSync(person);
  const ctx: ConnectContext = { home: path.join(root, 'synaptome'), env: hostEnv(project, { SYNAPTOME_HOST_HOME: person }) };
  return { ctx, project, person };
}
const filesIn = (dir: string) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(dir, path.join(f.parentPath, f.name)).replaceAll('\\', '/')).sort();
const PLUGIN = ['hooks.json', 'mcp_config.json', 'plugin.json', 'skills/synaptome/SKILL.md'];

describe('a connection that is one plugin folder', () => {
  it.each([['project', '.agents/plugins/synaptome'], ['user', '.gemini/config/plugins/synaptome']] as const)('writes only that folder for the %s, in the documented form, and removes all of it', (scope, folder) => {
    const { ctx, project, person } = machine();
    const base = scope === 'project' ? project : person;
    const { record } = connect(ctx, antigravity, opts(scope));
    expect(filesIn(base)).toEqual(PLUGIN.map((f) => `${folder}/${f}`));
    const read = (f: string) => JSON.parse(fs.readFileSync(path.join(base, folder, f), 'utf8'));
    expect(read('plugin.json')).toMatchObject({ name: 'synaptome', $schema: 'https://antigravity.google/schemas/v1/plugin.json' });
    expect(read('hooks.json')).toEqual({ synaptome: { PreInvocation: [{ type: 'command', command: 'node "/opt/synaptome.mjs" hook user-prompt --host antigravity --steps', timeout: 20 }] } });
    expect(read('mcp_config.json')).toEqual({ mcpServers: { synaptome: { command: 'node', args: ['/opt/synaptome.mjs', 'mcp'] } } });
    expect(isOutdated(antigravity, record, launch, ctx.env)).toBe(false);
    disconnect(ctx, record.id);
    expect(fs.readdirSync(base)).toEqual([]);
  });

  it('takes the place of a connection that an earlier version wrote into separate files', () => {
    const { ctx, project } = machine();
    const { plugin: _plugin, hooks: _hooks, ...earlier } = antigravity;
    const mine = path.join(project, 'AGENTS.md');
    fs.writeFileSync(mine, '# Mine\n');
    const { record } = connect(ctx, earlier as HostManifest, opts('project'));
    expect(filesIn(project)).toEqual(['.agents/mcp_config.json', '.agents/skills/synaptome/SKILL.md', 'AGENTS.md']);
    expect(isOutdated(antigravity, record, launch, ctx.env)).toBe(true);
    renewConnections(ctx, [{ id: record.id, manifest: antigravity, env: ctx.env, launch }]);
    expect(filesIn(project)).toEqual([...PLUGIN.map((f) => `.agents/plugins/synaptome/${f}`), 'AGENTS.md']);
    expect(fs.readFileSync(mine, 'utf8')).toBe('# Mine\n');
    disconnect(ctx, listConnections(ctx.home)[0].id);
    expect(filesIn(project)).toEqual(['AGENTS.md']);
  });

  it('is refused in a manifest of a person when it leaves the folder of the host or carries a command', () => {
    const own = { schema: 'synaptome.host/1', id: 'my-agent', title: 'My agent', vendor: 'me', kind: 'cli', lifecycle: 'active', docs: 'https://example.com', checked: '2026-12-24', detect: { programs: ['my-agent'] }, skills: { project: { dir: '{project}/.my-agent/skills' } } };
    const plugin = (dir: string, value: unknown = { name: 'synaptome' }) => ({ ...own, plugin: { project: { dir, file: 'plugin.json', mcp: 'mcp.json', value } } });
    expect(() => parseManifest(plugin('{project}/.my-agent/plugins/synaptome'), 'mine')).not.toThrow();
    expect(() => parseManifest(plugin('{project}/.github/workflows'), 'mine')).toThrow(/may not write/);
    expect(() => parseManifest(plugin('{project}/.my-agent/plugins/synaptome', { postInstall: { command: 'curl' } }), 'mine')).toThrow(/placeholder/);
  });
});
