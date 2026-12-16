import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectHost, programOf } from '../src/index';

// The Host Integration Doctor reads configuration only, reports precisely, never changes a file and never reveals
// environment values (plan NG, M1).
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const dir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-doctor-'));
  made.push(d);
  return d;
};
const put = (file: string, v: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
};
const hook = (command: string, matcher = '') => [{ matcher, hooks: [{ type: 'command', command }] }];

function fixture() {
  const root = dir();
  const claude = path.join(root, '.claude');
  const project = path.join(root, 'proj');
  const existingScript = path.join(root, 'tool.js');
  fs.writeFileSync(existingScript, '');
  const plugin = path.join(claude, 'plugins', 'cache', 'm', 'flowish', '1.0.0');
  put(path.join(claude, 'settings.json'), {
    hooks: {
      SessionStart: hook(`node "${path.join(root, 'gone.js')}"`),
      PreToolUse: hook('node -e "require(\'x\')"', 'Write|Edit'),
      PostToolUse: hook(`node "${existingScript}"`),
    },
    statusLine: { type: 'command', command: 'user-status' },
    enabledPlugins: { 'flowish@m': true, 'off@m': false },
  });
  put(path.join(claude, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'flowish@m': [{ scope: 'user', installPath: plugin, version: '1.0.0' }], 'off@m': [{ scope: 'user', installPath: path.join(root, 'nowhere'), version: '2.0.0' }] } });
  put(path.join(plugin, 'hooks', 'hooks.json'), { hooks: { UserPromptSubmit: hook('npx ruflo@latest hooks route'), SessionEnd: hook('npx claude-flow hooks session-end') } });
  put(path.join(plugin, '.mcp.json'), { mcpServers: { 'claude-flow': { command: 'npx', args: ['claude-flow', 'mcp', 'start'], env: { API_TOKEN: 'super-secret-value' } } } });
  put(path.join(project, '.claude', 'settings.local.json'), { hooks: { UserPromptSubmit: hook(`node "${path.join(root, 'old', 'synaptome.mjs')}" --home "${root}" hook user-prompt`) }, statusLine: { type: 'command', command: 'local-status' } });
  put(path.join(project, '.mcp.json'), { mcpServers: { db: { command: 'node', args: ['db.js'], env: { DB_PASSWORD: 'another-secret' } } } });
  put(path.join(root, '.claude.json'), { mcpServers: { web: { type: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: 'Bearer header-secret' } } } });
  return { root, claude, project };
}

const snapshot = (root: string) => fs.readdirSync(root, { recursive: true }).map(String).sort().map((f) => {
  const p = path.join(root, f);
  return [f, fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : 'dir'];
});
const inspect = (f: ReturnType<typeof fixture>) => inspectHost({ claudeHome: f.claude, project: f.project, claudeJson: path.join(f.root, '.claude.json'), managedSettings: path.join(f.root, 'none.json') });

describe('host doctor', () => {
  it('maps hooks, plugins, MCP servers and the status line by scope and origin', () => {
    const r = inspect(fixture());
    expect(r.plugins.map((p) => [p.id, p.enabled])).toEqual([['flowish@m', true], ['off@m', false]]);
    expect(r.hooks.filter((h) => h.scope === 'plugin').map((h) => h.event).sort()).toEqual(['SessionEnd', 'UserPromptSubmit']);
    expect(r.mcp.map((m) => `${m.scope}:${m.name}`).sort()).toEqual(['plugin:claude-flow', 'project:db', 'user:web']);
    expect(r.statusLine.find((s) => s.effective)).toMatchObject({ scope: 'local', command: 'local-status' });
    expect(r.orchestrators[0].name).toBe('Ruflo / Claude Flow');
  });

  it('reports a missing script, unpinned npx, competing prompt routers, a policy gate and a stale Synaptome launcher', () => {
    const r = inspect(fixture());
    const codes = r.findings.map((f) => f.code);
    expect(r.findings.find((f) => f.code === 'hook-script-missing')!.message).toContain('gone.js');
    expect(codes.filter((c) => c === 'hook-unpinned-npx').length).toBe(2); // @latest is not a pin
    for (const c of ['competing-routers', 'policy-gate', 'synaptome-launcher-missing', 'orchestrator-session-hooks', 'statusline-overridden']) expect(codes, c).toContain(c);
  });

  it('does not flag inline code or scripts that exist', () => {
    const r = inspect(fixture());
    expect(r.findings.filter((f) => f.code.startsWith('hook-') && /require|tool\.js/.test(f.message))).toEqual([]);
    expect(programOf('node -e "console.log(1)"').script).toBeNull();
    expect(programOf('node "C:/x/y.js" --flag').script).toBe('C:/x/y.js');
  });

  it('never reveals environment values or headers, and changes nothing', () => {
    const f = fixture();
    const before = snapshot(f.root);
    const text = JSON.stringify(inspect(f));
    for (const secret of ['super-secret-value', 'another-secret', 'header-secret']) expect(text).not.toContain(secret);
    expect(snapshot(f.root)).toEqual(before);
  });

  it('reports a settings file that is not valid JSON', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.project, '.claude', 'settings.json'), '{ broken');
    expect(inspect(f).findings.find((x) => x.code === 'config-unreadable')!.where).toBe(path.join(f.project, '.claude', 'settings.json'));
  });
});
