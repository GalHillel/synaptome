import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectHost, programOf } from '../src/index';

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
  put(path.join(plugin, 'hooks', 'hooks.json'), { hooks: { UserPromptSubmit: hook('npx flowish@latest hooks route'), SessionEnd: hook('npx flowish hooks session-end') } });
  put(path.join(plugin, '.mcp.json'), { mcpServers: { 'flow-server': { command: 'npx', args: ['flowish', 'mcp', 'start'], env: { API_TOKEN: 'super-secret-value' } } } });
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
    expect(r.mcp.map((m) => `${m.scope}:${m.name}`).sort()).toEqual(['plugin:flow-server', 'project:db', 'user:web']);
    expect(r.statusLine.find((s) => s.effective)).toMatchObject({ scope: 'local', command: 'local-status' });
    expect(r.orchestrators[0].name).toBe('flowish@m');
  });

  it('reports a missing script, unpinned npx, competing prompt routers, a policy gate and a stale Synaptome launcher', () => {
    const r = inspect(fixture());
    const codes = r.findings.map((f) => f.code);
    expect(r.findings.find((f) => f.code === 'hook-script-missing')!.message).toContain('gone.js');
    expect(codes.filter((c) => c === 'hook-unpinned-npx').length).toBe(2);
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

  const withHooks = (hooks: object, extra: object = {}) => {
    const root = dir();
    const claude = path.join(root, '.claude');
    const project = path.join(root, 'proj');
    fs.mkdirSync(project, { recursive: true });
    put(path.join(claude, 'settings.json'), { hooks, ...extra });
    return { root, claude, project };
  };
  const command = (value: string, args?: string[]) => ({ hooks: [{ type: 'command', command: value, ...(args ? { args } : {}) }] });

  it('hides keys and tokens in arguments, addresses, hooks and the status line', () => {
    const f = withHooks({ Stop: [command('curl -H "Authorization: Bearer FAKETOKEN1" https://bob:FAKEPASS2@x.example/hook?sig=FAKESIG3')] }, { statusLine: { type: 'command', command: 'bash -c "export API_KEY=FAKEKEY4; show"' } });
    put(path.join(f.root, '.claude.json'), { mcpServers: { a: { command: 'npx', args: ['srv', '--api-key', 'FAKESECRET5', '--token=FAKETOKEN6', '--port', '3000'] }, b: { type: 'http', url: 'https://x.example/mcp?token=FAKETOKEN7' }, c: { command: 'srv', args: ['sk-abcdefghijklmnop1234'] } } });
    const text = JSON.stringify(inspect(f));
    expect(text).not.toMatch(/FAKE|sk-abcdef/);
    expect(text).toContain('--port 3000');
    expect(text).toContain('https://x.example/mcp?token=[hidden]');
  });

  it('does not call a working hook broken because of a variable, a shell word or a relative path', () => {
    const f = withHooks({ Stop: [command('FOO=1 node -v'), command('cd /tmp && ls'), command('if [ -f x ]; then echo y; fi'), command('node ./hooks/a.js'), command('(sleep 1; echo x)')] });
    put(path.join(f.project, 'hooks', 'a.js'), '');
    expect(inspect(f).findings.filter((x) => x.severity === 'error')).toEqual([]);
    fs.rmSync(path.join(f.project, 'hooks', 'a.js'));
    expect(inspect(f).findings.map((x) => x.code)).toEqual(['hook-script-missing']);
  });

  it('reports a missing script although it takes a -p, -c or -e option', () => {
    const missing = path.join(dir(), 'missing.js').replace(/\\/g, '/');
    expect(programOf(`node ${missing} -p 3000`).script).toBe(missing);
    expect(inspect(withHooks({ Stop: [command(`node ${missing} -p 3000`)] })).findings.map((x) => x.code)).toContain('hook-script-missing');
  });

  it('accepts a launcher in a folder with a space', () => {
    const f = withHooks({});
    const launcher = path.join(f.root, 'hd user', 'synaptome.mjs');
    put(launcher, '');
    put(path.join(f.claude, 'settings.json'), { hooks: { UserPromptSubmit: [command(`node "${launcher}" hook`)] } });
    expect(inspect(f).findings).toEqual([]);
    fs.rmSync(launcher);
    expect(inspect(f).findings.map((x) => x.code)).toContain('synaptome-launcher-missing');
  });

  it('reads hook arguments given as a list', () => {
    const f = withHooks({ Stop: [command('node', ['one.js']), command('node', ['two.js'])] });
    const r = inspect(f);
    expect(r.hooks.map((h) => h.command)).toEqual(['node one.js', 'node two.js']);
    expect(r.findings.filter((x) => x.code === 'hook-duplicate')).toEqual([]);
  });

  it('reports a broken user file and plugin list, and says when all hooks are switched off', () => {
    const f = withHooks({ Stop: [command('surely-not-a-program')] }, { disableAllHooks: true });
    put(path.join(f.root, '.claude.json'), '{ broken');
    put(path.join(f.claude, 'plugins', 'installed_plugins.json'), '{ broken');
    const r = inspect(f);
    expect(r.findings.filter((x) => x.code === 'config-unreadable')).toHaveLength(2);
    expect(r.hooks.every((h) => !h.enabled)).toBe(true);
    expect(r.findings.map((x) => x.code)).toContain('hooks-disabled');
    expect(r.findings.map((x) => x.code)).not.toContain('hook-program-missing');
  });
});
