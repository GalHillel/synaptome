import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realPathOf, tempSystem } from '@synaptome/core';
import { loadHosts } from '@synaptome/hosts';
import { connectHost, disconnectHost, listHostConnections, renewHosts } from '../src/hosts';
import { launchFile } from '../src/launch';

let sys: ReturnType<typeof tempSystem>;
let project: string;
beforeEach(() => {
  sys = tempSystem();
  project = path.join(sys.home, 'project');
  fs.mkdirSync(project);
});
afterEach(() => {
  vi.unstubAllEnvs();
  sys.dispose();
});

function program(name: string): string {
  const file = path.join(sys.home, name, 'synaptome.mjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `console.log(JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(1)]));\n`);
  return file;
}
const install = (file: string) => vi.stubEnv('SYNAPTOME_LAUNCHER', file);
const hookFile = () => path.join(project, '.codex', 'hooks.json');
const launch = (...words: string[]) => spawnSync(process.execPath, [launchFile(sys.home), ...words], { encoding: 'utf8' });

it('keeps the hook that a person trusted, byte for byte, when the program moves to another folder', () => {
  const first = program('one');
  install(first);
  const plan = connectHost(sys, { host: 'codex', project, parts: { mcp: true } });
  expect(plan.notes.join('\n')).toMatch(/type \/hooks.*trust it/);
  const before = fs.readFileSync(hookFile(), 'utf8');
  expect(before).toContain('launch.mjs');
  expect(before).not.toContain(first.replaceAll('\\', '/'));

  const second = program('two');
  install(second);
  expect(listHostConnections(sys)[0].outdated).toMatch(/another copy/);
  expect(renewHosts(sys, [plan.id])[0].error).toBeNull();
  expect(listHostConnections(sys)[0].outdated).toBeNull();
  expect(fs.readFileSync(hookFile(), 'utf8')).toBe(before);
  expect(fs.readFileSync(path.join(project, '.codex', 'config.toml'), 'utf8')).toContain('two');
  expect(JSON.parse(launch('hook', 'user-prompt', '--host', 'codex').stdout)).toEqual(['two', second, 'hook', 'user-prompt', '--host', 'codex']);
});

it('says that the program is gone where a person can see it, and never breaks another agent', () => {
  const only = program('one');
  install(only);
  connectHost(sys, { host: 'codex', project });
  fs.rmSync(only);
  const said = launch('hook', 'user-prompt', '--host', 'codex');
  expect([said.status, said.stderr]).toEqual([0, '']);
  expect(JSON.parse(said.stdout).systemMessage).toMatch(/did not run: .*one.* is gone.*repair --fix/);
  expect(launch('hook', 'user-prompt', '--host', 'antigravity', '--steps').stdout.trim()).toBe('{}');
  expect(launch('hook', 'user-prompt', '--host', 'devin', '--plain').stdout).toBe('');
  expect(launch('hook', 'observe').stdout).toBe('');
});

it.each(loadHosts().hosts.filter((h) => h.hooks).map((h) => [h.id, (h.hooks!.user ?? h.hooks!.project)!] as const))('lets %s go on when the program is gone, and says so where it shows a line', (id, target) => {
  const only = program('one');
  install(only);
  connectHost(sys, { host: 'codex', project });
  fs.rmSync(only);
  const flag = { 'plain-stdout': ['--plain'], 'inject-steps': ['--steps'], 'after-tool': ['--later'] }[target.contract as string] ?? [];
  const said = launch('hook', 'user-prompt', '--host', id, ...flag);
  expect([said.status, said.stderr]).toEqual([0, '']);
  if (target.contract === 'plugin-folder' || target.line === 'systemMessage') expect(JSON.parse(said.stdout).systemMessage).toMatch(/did not run/);
});

it('is written again when it is gone', () => {
  install(program('one'));
  const { id } = connectHost(sys, { host: 'codex', project });
  fs.rmSync(launchFile(sys.home));
  expect(listHostConnections(sys)[0].outdated).toMatch(/hooks start/);
  expect(renewHosts(sys, [id])[0].error).toBeNull();
  expect(fs.existsSync(launchFile(sys.home))).toBe(true);
  expect(listHostConnections(sys)[0].outdated).toBeNull();
});

describe('the line of an agent that shows it only in its status line', () => {
  const settings = () => path.join(process.env.SYNAPTOME_HOST_HOME!, '.qwen', 'settings.json');
  const session = { session_id: 'one-session', prompt: 'x' };
  const started = (input: object, ...words: string[]) => spawnSync(process.execPath, [launchFile(sys.home), ...words], { encoding: 'utf8', input: JSON.stringify(input) }).stdout.trim();
  beforeEach(() => {
    vi.stubEnv('SYNAPTOME_HOST_HOME', path.join(sys.home, 'account'));
    fs.mkdirSync(path.dirname(settings()), { recursive: true });
  });
  const connected = () => {
    install(program('one'));
    return connectHost(sys, { host: 'qwen-code', scope: 'user' });
  };

  it('is a command in the settings of the account that leaves with the connection', () => {
    fs.writeFileSync(settings(), '{\n  "ui": { "theme": "dark" }\n}\n');
    const plan = connected();
    const { ui } = JSON.parse(fs.readFileSync(settings(), 'utf8'));
    expect(ui).toEqual({ theme: 'dark', statusLine: { type: 'command', command: expect.stringMatching(/launch\.mjs"? .* line$/) } });
    expect(listHostConnections(sys)[0].outdated).toBeNull();
    disconnectHost(sys, plan.id);
    expect(fs.readFileSync(settings(), 'utf8')).toBe('{\n  "ui": { "theme": "dark" }\n}\n');
  });

  it('never replaces a status line of the person, before or after the connection', () => {
    const theirs = { ui: { statusLine: { type: 'command', command: 'my-line' } } };
    fs.writeFileSync(settings(), JSON.stringify(theirs));
    const first = connected();
    expect(first.notes.join('\n')).toMatch(/already have a status line, so it stays/);
    expect(JSON.parse(fs.readFileSync(settings(), 'utf8'))).toMatchObject(theirs);
    expect(listHostConnections(sys)[0].outdated).toBeNull();
    disconnectHost(sys, first.id);

    fs.writeFileSync(settings(), '{}');
    const second = connected();
    fs.writeFileSync(settings(), JSON.stringify({ ...JSON.parse(fs.readFileSync(settings(), 'utf8')), ...theirs }));
    expect(listHostConnections(sys)[0].outdated).toBeNull();
    install(program('two'));
    expect(renewHosts(sys, [second.id])[0].error).toBeNull();
    disconnectHost(sys, listHostConnections(sys)[0].id);
    expect(JSON.parse(fs.readFileSync(settings(), 'utf8'))).toEqual(theirs);
  });

  it('is not written into a project or into files for other machines', () => {
    install(program('one'));
    const plan = connectHost(sys, { host: 'qwen-code', project });
    expect(plan.notes.join('\n')).toMatch(/only for an account-wide connection/);
    expect(fs.readFileSync(path.join(project, '.qwen', 'settings.json'), 'utf8')).not.toContain('statusLine');
    connectHost(sys, { host: 'qwen-code', scope: 'user', portable: true });
    expect(fs.readFileSync(settings(), 'utf8')).not.toContain('statusLine');
  });

  it('keeps the model, folder and branch in the footer that Kimi Code gives up for the line', () => {
    const footer = path.join(process.env.SYNAPTOME_HOST_HOME!, '.kimi-code', 'tui.toml');
    fs.mkdirSync(path.dirname(footer));
    fs.writeFileSync(footer, 'theme = "dark"\n\n[status_line]\nitems = ["git"]\n');
    install(program('one'));
    const { id } = connectHost(sys, { host: 'kimi-code', scope: 'user' });
    const config = fs.readFileSync(path.join(path.dirname(footer), 'config.toml'), 'utf8');
    expect(config.match(/^\[\[hooks\]\]$/gm)).toHaveLength(2);
    expect(fs.readFileSync(footer, 'utf8')).toMatch(/\[status_line\]\ncommand = .*launch\.mjs.* line['"]\nitems = \["git"\]/);
    expect(listHostConnections(sys)[0].outdated).toBeNull();
    fs.rmSync(path.join(sys.home, 'one'), { recursive: true });
    started(session, 'hook', 'user-prompt', '--host', 'kimi-code');
    const now = { sessionId: 'one-session', permissionMode: 'manual', model: 'k3', cwd: '/work', gitBranch: null };
    expect(started(now, 'line')).toMatch(/^Synaptome did not run: .* \| manual \| k3 \| \/work$/);
    expect(started({ ...now, sessionId: undefined, gitBranch: 'main' }, 'line')).toBe('Synaptome | manual | k3 | /work | main');
    disconnectHost(sys, id);
    expect(fs.readFileSync(footer, 'utf8')).toBe('theme = "dark"\n\n[status_line]\nitems = ["git"]\n');
    expect(fs.existsSync(path.join(path.dirname(footer), 'config.toml'))).toBe(false);
  });

  it('says what was kept for this session, and that the program is gone', () => {
    connected();
    expect(started(session, 'line')).toBe('Synaptome');
    expect(spawnSync(process.execPath, [launchFile(sys.home), 'line'], { encoding: 'utf8', input: 'not json' }).stdout.trim()).toBe('Synaptome');
    fs.rmSync(path.join(sys.home, 'one'), { recursive: true });
    expect(started(session, 'hook', 'user-prompt', '--host', 'qwen-code')).toBe('');
    expect(started(session, 'line')).toMatch(/did not run: .* is gone.*repair --fix/);
    expect(started({ session_id: 'another' }, 'line')).toBe('Synaptome');
  });
});

it('gives the program the folder it stands in, so that a command without --home finds its data', () => {
  const file = path.join(project, 'where.mjs');
  fs.writeFileSync(file, 'console.log(process.env.SYNAPTOME_HOME);\n');
  install(file);
  connectHost(sys, { host: 'codex', project });
  vi.stubEnv('SYNAPTOME_HOME', path.join(project, 'another'));
  expect(realPathOf(launch('output', 'key').stdout.trim())).toBe(realPathOf(sys.home));
});
