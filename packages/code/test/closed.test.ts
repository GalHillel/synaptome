import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromClaude } from '../src/closed';
import { placeIn, projectFiles } from '../src/project-files';

let top: string;
let home: string;
let made = 0;
beforeEach(() => {
  top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'closed-')));
  home = path.join(top, 'person');
  vi.stubEnv('SYNAPTOME_HOST_HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
  vi.stubEnv('CODEX_HOME', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(top, { recursive: true, force: true });
});

function put(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
const PROJECT = { 'a.ts': '', 'keys.json': '', 'src/keys.json': '', 'src/b.ts': '', 'private/c.md': '', 'src/private/d.md': '' };
function openIn(rules: Record<string, string>, inside = ''): string[] {
  const root = path.join(top, `project-${++made}`);
  put(root, { ...PROJECT, ...rules });
  fs.mkdirSync(path.join(root, '.git'));
  return projectFiles(path.join(root, inside), 100).files.filter((name) => name !== 'opencode.json').sort();
}
const without = (...closed: string[]) => Object.keys(PROJECT).filter((name) => !closed.includes(name)).sort();
const claude = (...deny: string[]) => ({ '.claude/settings.json': JSON.stringify({ permissions: { deny } }) });
const opencode = (config: object) => ({ 'opencode.json': JSON.stringify(config) });

describe('files that an agent may not read', () => {
  it('are left out by the rules of Claude Code: anywhere by name, or from the folder of the settings', () => {
    expect(openIn({})).toEqual(without());
    expect(openIn(claude('Read(keys.json)'))).toEqual(without('keys.json', 'src/keys.json'));
    expect(openIn(claude('Read(./keys.json)'))).toEqual(without('keys.json'));
    expect(openIn(claude('Read(/private/**)', 'Bash(rm *)', 'Edit(a.ts)'))).toEqual(without('private/c.md'));
    expect(openIn({ '.claude/settings.local.json': '{"permissions":{"ask":["Read(**/private/**)"]}}' })).toEqual(without('private/c.md', 'src/private/d.md'));
    expect(openIn(claude('Read'))).toEqual([]);
  });

  it('are left out by the settings of the person, from the home folder and from the top of the disk', () => {
    const whole = path.join(top, `project-${made + 1}`, 'src').replaceAll('\\', '/').replace(/^([A-Z]):/, (_, drive: string) => `/${drive.toLowerCase()}`);
    put(home, { '.claude/settings.json': JSON.stringify({ permissions: { deny: [`Read(/${whole}/**)`, 'Read(~/notes/**)'] } }) });
    expect(openIn({})).toEqual(without('src/keys.json', 'src/b.ts', 'src/private/d.md'));
    put(path.join(home, 'notes'), { 'e.md': '' });
    expect(projectFiles(path.join(home, 'notes'), 100)).toEqual({ files: [], all: true, closed: 1 });
  });

  it('are left out by the settings that an organization manages, in one file or in several', () => {
    const managed = path.join(top, 'managed');
    const deny = (rule: string) => JSON.stringify({ permissions: { deny: [rule] } });
    put(managed, { 'managed-settings.json': deny('Read(one.md)'), 'managed-settings.d/20-more.json': deny('Read(two.md)'), 'managed-settings.d/notes.txt': 'no settings' });
    expect(fromClaude([top], home, managed).map(({ pattern }) => pattern)).toEqual(['one.md', 'two.md']);
  });

  it('stay closed when the agent works in a folder inside the project', () => {
    expect(openIn(claude('Read(/src/private/**)'), 'src')).toEqual(['b.ts', 'keys.json']);
    expect(openIn(opencode({ permission: { read: { '*private*': 'deny' } } }), 'src')).toEqual(['b.ts', 'keys.json']);
  });

  it('are compared with a rule of OpenCode by their place in the project, not by the folder that holds the project', () => {
    top = path.join(top, 'private');
    const denied = opencode({ permission: { read: { '*private*': 'deny' } } });
    expect(openIn(denied)).toEqual(without('private/c.md', 'src/private/d.md'));
    expect(openIn(denied, 'src')).toEqual(['b.ts', 'keys.json']);
    top = path.dirname(top);
  });

  it('stay closed by a place from the top of the project, and by a whole path, whatever a later rule opens', () => {
    expect(openIn(opencode({ permission: { read: { 'src/private/*': 'deny' } } }), 'src')).toEqual(['b.ts', 'keys.json']);
    const whole = path.join(top, `project-${made + 1}`).replaceAll('\\', '/');
    expect(openIn(opencode({ permission: { read: { [`${whole}/src/*`]: 'deny' } } }))).toEqual(without('src/keys.json', 'src/b.ts', 'src/private/d.md'));
    expect(openIn(opencode({ permission: { read: { '*keys.json': 'deny', [`${path.dirname(whole)}/*`]: 'allow' } } }))).toEqual(without('keys.json', 'src/keys.json'));
  });

  it('are left out by the rules of OpenCode in both forms, where the last rule that fits wins', () => {
    expect(openIn(opencode({ permission: { read: { '*': 'allow', '*keys.json': 'deny', 'src/keys.json': 'allow' } } }))).toEqual(without('keys.json'));
    expect(openIn({ 'opencode.jsonc': '{\n  // closed\n  "permissions": [{ "action": "read", "resource": "private/*", "effect": "ask" },],\n}' })).toEqual(without('private/c.md'));
    expect(openIn(opencode({ permission: 'ask' }))).toEqual([]);
    expect(openIn(opencode({ permission: { bash: 'deny', edit: 'ask' } }))).toEqual(without());
  });

  it('are left out by the profiles of Codex', () => {
    expect(openIn({ '.codex/config.toml': '[permissions.work.filesystem.":workspace_roots"]\n"**/keys.json" = "deny"\n"src" = "write"\n' })).toEqual(without('keys.json', 'src/keys.json'));
  });

  it('are left out by the ignore files of agents, and no other file opens them again', () => {
    expect(openIn({ '.cursorignore': 'private\n', 'src/.gitignore': '!private\n' })).toEqual(without('private/c.md', 'src/private/d.md'));
    expect(openIn({ 'src/.geminiignore': '*.json\n' })).toEqual(without('src/keys.json'));
  });

  it('are all files when the rules cannot be read, because then nobody knows which', () => {
    expect(openIn({ '.claude/settings.json': '{ "permissions": ' })).toEqual([]);
    expect(openIn({ 'opencode.json': '[1' })).toEqual([]);
  });

  it('are files with values of the environment, unless the person opens them', () => {
    const root = path.join(top, 'env');
    put(root, { 'live.env': 'KEY=1', 'live.env.example': 'KEY=', 'a.ts': '' });
    expect(placeIn(root, 'live.env')).toBeNull();
    expect(placeIn(root, 'live.env.example')?.place).toBe('live.env.example');
    const open = path.join(top, 'open');
    put(open, { 'live.env': 'KEY=1', ...opencode({ permission: { read: 'allow' } }) });
    expect(placeIn(open, 'live.env')?.place).toBe('live.env');
  });

  it('are not found by name either', () => {
    const root = path.join(top, 'named');
    put(root, { ...PROJECT, ...claude('Read(private/**)') });
    expect(placeIn(root, 'private/c.md')).toBeNull();
    expect(placeIn(root, 'a.ts')?.place).toBe('a.ts');
  });
});
