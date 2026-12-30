import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inspectHost, maskSecrets } from '../src/index';

let root: string;
let claude: string;
let project: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-doctor-gaps-'));
  claude = path.join(root, '.claude');
  project = path.join(root, 'proj');
  fs.mkdirSync(project);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file: string, v: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(v));
};
const inspect = () => inspectHost({ claudeHome: claude, project, claudeJson: path.join(root, '.claude.json'), managedSettings: path.join(root, 'managed', 'managed-settings.json') });
const stop = (command: string) => ({ Stop: [{ hooks: [{ type: 'command', command }] }] });
const running = () => Object.fromEntries(inspect().hooks.map((h) => [h.command, h.enabled]));

it('hides secrets in web hooks, tool names, JSON arguments and messages', () => {
  const web = (url: string) => [{ hooks: [{ type: 'http', url }] }];
  put(path.join(claude, 'settings.json'), {
    hooks: {
      UserPromptSubmit: [...web('https://hooks.example.com/run?token=FAKEtoken1'), ...web('https://bob:FAKEpass2@two.example.com')],
      Stop: [...web('https://hooks.example.com/run?token=FAKEtoken1'), ...web('https://bob:FAKEpass2@two.example.com'), ...web('https://hooks.example.com/services/T01/B02/FAKE3aBcDeFgHiJkLmNoPq')],
      SessionEnd: [{ hooks: [{ type: 'command', command: 'node /gone/run.js?key=FAKEkey4' }] }],
    },
  });
  put(path.join(root, '.claude.json'), { mcpServers: { a: { command: 'srv', args: ['--config', '{"apiKey":"FAKEkey5"}', '--more', '{"password": "FAKE pass6", "port": 1}', '--pass', 'FAKEpass7', '--model=sk-FAKEabcdefgh1234'] } } });
  const r = inspect();
  expect(JSON.stringify(r)).not.toContain('FAKE');
  expect(r.orchestrators.map((o) => o.name).sort()).toEqual(['hooks.example.com', 'two.example.com']);
});

it('leaves ordinary words, addresses and options readable', () => {
  for (const plain of ['node skills-server-main.js --port 3000', 'npx pkg-builder-something-long@1.2.3', 'curl https://example.com/api/v2/events?', 'tool --format json {"name":"x"}']) expect(maskSecrets(plain)).toBe(plain);
});

it('goes on when entries have a shape nobody expects', () => {
  put(path.join(claude, 'settings.json'), { hooks: { Stop: [null, { hooks: [null, 'x', { type: 'command', command: 'node -v' }] }], Start: 'x' }, enabledPlugins: ['x'] });
  put(path.join(root, '.claude.json'), { mcpServers: 'none', projects: { [project]: { disabledMcpServers: 5 } } });
  put(path.join(project, '.mcp.json'), { mcpServers: { a: null, b: { command: 'b' } } });
  const r = inspect();
  expect(r.hooks.map((h) => h.command)).toEqual(['node -v']);
  expect(r.mcp.map((m) => m.name)).toEqual(['a', 'b']);
});

it('switches hooks off the way the host does: the closest file decides, and managed hooks stay', () => {
  put(path.join(claude, 'settings.json'), { hooks: stop('user-hook'), disableAllHooks: true });
  put(path.join(root, 'managed', 'managed-settings.json'), { hooks: stop('managed-hook') });
  expect(running()).toEqual({ 'managed-hook': true, 'user-hook': false });
  put(path.join(project, '.claude', 'settings.json'), { disableAllHooks: false });
  expect(running()).toEqual({ 'managed-hook': true, 'user-hook': true });
  put(path.join(root, 'managed', 'managed-settings.d', '10-only.json'), { hooks: stop('second-managed-hook'), allowManagedHooksOnly: true });
  expect(running()).toEqual({ 'managed-hook': true, 'second-managed-hook': true, 'user-hook': false });
  expect(inspect().findings.map((f) => f.code)).toContain('managed-hooks-only');
  put(path.join(root, 'managed', 'managed-settings.d', '20-off.json'), { disableAllHooks: true });
  expect(Object.values(running())).toEqual([false, false, false]);
});

it('knows which servers of a project and of a person are switched off', () => {
  put(path.join(project, '.mcp.json'), { mcpServers: { kept: { command: 'a' }, refused: { command: 'b' } } });
  put(path.join(project, '.claude', 'settings.local.json'), { disabledMcpjsonServers: ['refused'] });
  put(path.join(root, '.claude.json'), { mcpServers: { mine: { command: 'c' }, paused: { command: 'd' } }, projects: { [project.replace(/\\/g, '/')]: { disabledMcpServers: ['paused'] } } });
  expect(Object.fromEntries(inspect().mcp.map((m) => [m.name, m.enabled]))).toEqual({ kept: true, refused: false, mine: true, paused: false });
});

it('reads hooks and servers that a plugin declares beside its default files', () => {
  const plugin = path.join(root, 'plugin');
  put(path.join(claude, 'settings.json'), { enabledPlugins: { 'p@m': true } });
  put(path.join(claude, 'plugins', 'installed_plugins.json'), { plugins: { 'p@m': [{ installPath: plugin }] } });
  put(path.join(plugin, '.claude-plugin', 'plugin.json'), { hooks: ['./more/hooks.json', stop('inline-hook')], mcpServers: './more/mcp.json' });
  put(path.join(plugin, 'hooks', 'hooks.json'), { hooks: stop('default-hook') });
  put(path.join(plugin, 'more', 'hooks.json'), { hooks: stop('listed-hook') });
  put(path.join(plugin, '.mcp.json'), { mcpServers: { one: { command: 'one' }, both: { command: 'old' } } });
  put(path.join(plugin, 'more', 'mcp.json'), { mcpServers: { two: { command: 'two' }, both: { command: 'new' } } });
  const r = inspect();
  expect(r.hooks.map((h) => h.command)).toEqual(['default-hook', 'listed-hook', 'inline-hook']);
  expect(r.mcp.map((m) => `${m.name}:${m.command}`).sort()).toEqual(['both:new', 'one:one', 'two:two']);
  expect(r.plugins[0]).toMatchObject({ hooks: 3, mcpServers: 3 });
});

it('looks where the host looks: the folder it was told to use, and the managed file of this system', () => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claude;
  try {
    const files = inspectHost().read.map((x) => x.file);
    expect(files).toContain(path.join(claude, 'settings.json'));
    expect(files).toContain(path.join(claude, '.claude.json'));
    if (process.platform === 'win32') expect(files[0]).toMatch(/\\Program Files\\ClaudeCode\\managed-settings\.json$/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

it.skipIf(process.platform !== 'win32')('finds the entry of a project whatever the case of the path', () => {
  put(path.join(root, '.claude.json'), { projects: { [project.toUpperCase()]: { mcpServers: { here: { command: 'x' } } } } });
  expect(inspect().mcp.map((m) => m.name)).toEqual(['here']);
});

it('reads the settings below the folder of the person that was named, and not the one of the computer', () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', '');
  vi.stubEnv('SYNAPTOME_HOST_HOME', root);
  put(path.join(claude, 'settings.json'), { hooks: stop('node here.js') });
  const { read, hooks } = inspectHost({ project, managedSettings: path.join(root, 'managed', 'managed-settings.json') });
  vi.unstubAllEnvs();
  expect(hooks.map((h) => h.command)).toEqual(['node here.js']);
  expect(read.filter((r) => path.relative(root, r.file).startsWith('..'))).toEqual([]);
});
