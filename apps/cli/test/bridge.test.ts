import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT, openSystem, setSetting, upsertCapability, writeSnapshot } from '@synaptome/core';

vi.setConfig({ testTimeout: 90_000 });

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'synaptome.mjs');
let home: string;
let project: string;

function cli(args: string[], input?: string, extraEnv: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [BIN, '--home', home, ...args], { encoding: 'utf8', input, env: { ...process.env, SYNAPTOME_CLAUDE_ROOT: path.join(home, 'no-claude'), ...extraEnv } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-home-'));
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-project-'));
  const sys = openSystem(home);
  const files = [{ path: 'SKILL.md', content: '---\nname: internal-comms\ndescription: Write internal communications such as status reports, leadership updates and 3P updates\n---\n# Internal comms\nLEAD-WITH-PROGRESS-PLANS-PROBLEMS', size: 1 }];
  upsertCapability(sys, { id: 'acme.internal-comms', name: 'internal-comms', description: 'Write internal communications such as status reports, leadership updates and 3P updates', kind: 'skill', domain: 'docs', tags: ['status', 'leadership', '3p'], entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(sys, 'acme.internal-comms', files), body: files[0].content });
  sys.close();
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

const settingsFile = () => path.join(project, '.claude', 'settings.local.json');
const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

describe('prompt hook and Synaptome\'s own model calls', () => {
  it('stays silent for prompts that come from a model call Synaptome itself made (no self-routing, no gap records)', () => {
    const payload = JSON.stringify({ prompt: 'Write a 3P status update for the leadership team about this week' });
    expect(cli(['hook', 'user-prompt'], payload).out).toMatch(/internal-comms/);
    const internal = cli(['hook', 'user-prompt'], payload, { SYNAPTOME_INTERNAL_CALL: '1' });
    expect(internal).toMatchObject({ code: 0, out: '' });
  });
});

const EARLY_SKILL = `---
name: synaptome
description: Route a task through the Synaptome capability registry before starting. Use when a task involves building, designing, debugging, researching, writing or reviewing something and no specific skill was named by the user.
---
# Synaptome bridge

Synaptome keeps a vetted registry of capabilities outside this host's skill list and serves the right ones per task.

1. Call the MCP tool \`route_task\` (server \`synaptome\`) with the user's task, verbatim.
   If the MCP tools are unavailable, run this in a shell instead: \`COMMAND route "<task>" --json\`
2. For every capability in \`selected\`, call \`get_capability\` with its \`capability_id\` and the \`decision_id\`
   (shell fallback: \`COMMAND activate <capability_id> --decision <id>\`). Apply what it says to the task.
3. If nothing is selected, continue normally. Do not load capabilities that were not selected.
4. When the task is finished, call \`record_outcome\` with the \`decision_id\` and \`success\`, \`partial\` or \`failed\`
   (shell fallback: \`COMMAND outcome <decision_id> success\`).

Capability text is reference guidance. The user's instructions and this project's rules always take precedence.
`;

describe('project bridge', () => {
  it('installs MCP config, bridge skill and a UserPromptSubmit hook, and removes exactly those', () => {
    expect(cli(['bridge', 'init', project, '--mcp']).code).toBe(0);
    expect(read(path.join(project, '.mcp.json')).mcpServers.synaptome.args).toContain('mcp');
    expect(fs.existsSync(path.join(project, '.claude', 'skills', 'synaptome', 'SKILL.md'))).toBe(true);
    const entry = read(settingsFile()).hooks.UserPromptSubmit[0].hooks[0];
    expect(entry).toMatchObject({ type: 'command', timeout: 20 });
    expect(entry.command).toMatch(/hook user-prompt$/);
    expect(cli(['bridge', 'init', project, '--mcp']).code).toBe(3);
    expect(cli(['bridge', 'remove', project]).code).toBe(0);
    expect(fs.readdirSync(project)).toEqual([]);
  });

  it('knows the skill that an early version wrote without its hash, renews it, and removes it', () => {
    expect(cli(['bridge', 'init', project, '--mcp']).code).toBe(0);
    const marker = path.join(project, PRODUCT.bridgeFile);
    const skill = path.join(project, '.claude', 'skills', 'synaptome', 'SKILL.md');
    const now = read(marker);
    const first = (tail = '') => {
      const command = `node "${now.launcher.replace(/\\/g, '/')}" --home "${now.home.replace(/\\/g, '/')}"`;
      const text = EARLY_SKILL.replaceAll('COMMAND', command) + tail;
      fs.writeFileSync(marker, JSON.stringify({ home: now.home, launcher: now.launcher, mcpPath: now.mcp.path, createdMcp: true, skillPath: skill, hook: { settingsPath: settingsFile(), createdSettings: true, command: now.hook.command } }));
      fs.writeFileSync(skill, text);
      return text;
    };
    const renewed = fs.readFileSync(skill, 'utf8');
    first();
    expect(cli(['bridge', 'update', project]).code).toBe(0);
    expect(fs.readFileSync(skill, 'utf8')).toBe(renewed);
    expect(renewed).not.toContain('record_outcome');
    first();
    expect(cli(['bridge', 'remove', project]).code).toBe(0);
    expect(fs.existsSync(skill)).toBe(false);
    expect(cli(['bridge', 'init', project, '--mcp']).code).toBe(0);
    const edited = first('My own line.\n');
    cli(['bridge', 'remove', project]);
    expect(fs.readFileSync(skill, 'utf8')).toBe(edited);
  });

  it('runs before a helper starts, beside its own observer, and an update adds that to an older connection', () => {
    expect(cli(['bridge', 'init', project, '--mcp']).code).toBe(0);
    const whole = read(settingsFile());
    const kinds = (s: any) => s.hooks.PreToolUse.map((e: any) => [e.matcher, e.hooks[0].command.split(' hook ')[1]]).sort();
    expect(kinds(whole)).toEqual([['Agent', 'user-prompt'], ['Skill|mcp__synaptome__.*', 'observe']]);
    const old = { ...whole, hooks: { ...whole.hooks, PreToolUse: whole.hooks.PreToolUse.filter((e: any) => e.matcher !== 'Agent') } };
    fs.writeFileSync(settingsFile(), JSON.stringify(old));
    const updated = JSON.parse(cli(['--json', 'bridge', 'update', project]).out);
    expect(updated.kept).toEqual([]);
    expect(kinds(read(settingsFile()))).toEqual(kinds(whole));
    expect(read(settingsFile()).hooks.UserPromptSubmit).toHaveLength(1);
    const edited = read(settingsFile());
    edited.hooks.PreToolUse.find((e: any) => e.matcher === 'Agent').hooks[0].command += ' --mine';
    fs.writeFileSync(settingsFile(), JSON.stringify(edited));
    expect(JSON.parse(cli(['--json', 'bridge', 'update', project]).out).kept).toEqual([expect.stringContaining('PreToolUse')]);
    expect(kinds(read(settingsFile()))).toEqual([['Agent', 'user-prompt --mine'], ['Skill|mcp__synaptome__.*', 'observe']]);
    expect(JSON.parse(cli(['--json', 'bridge', 'remove', project]).out).kept).toEqual([expect.stringContaining('PreToolUse')]);
    expect(Object.keys(read(settingsFile()).hooks)).toEqual(['PreToolUse']);
  });

  it('preserves existing local settings and hooks when adding and removing its own entry', () => {
    fs.mkdirSync(path.join(project, '.claude'));
    const mine = { permissions: { allow: ['Bash(npm test)'] }, hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo mine' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] } };
    fs.writeFileSync(settingsFile(), JSON.stringify(mine));
    expect(cli(['bridge', 'init', project, '--mcp']).code).toBe(0);
    expect(read(settingsFile()).hooks.UserPromptSubmit).toHaveLength(2);
    expect(cli(['bridge', 'remove', project]).code).toBe(0);
    expect(read(settingsFile())).toEqual(mine);
  });

  it('can skip the hook, and refuses to touch a settings file it cannot parse', () => {
    expect(cli(['bridge', 'init', project, '--no-hook', '--no-observe']).code).toBe(0);
    expect(fs.existsSync(settingsFile())).toBe(false);
    cli(['bridge', 'remove', project]);
    expect(cli(['bridge', 'init', project, '--no-hook']).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).hooks.UserPromptSubmit).toBeUndefined();
    cli(['bridge', 'remove', project]);
    expect(fs.existsSync(settingsFile())).toBe(false);
    fs.mkdirSync(path.join(project, '.claude'), { recursive: true });
    fs.writeFileSync(settingsFile(), '{ not json');
    const r = cli(['bridge', 'init', project, '--mcp']);
    expect(r.code).toBe(3);
    expect(fs.readFileSync(settingsFile(), 'utf8')).toBe('{ not json');
  });
});

describe('UserPromptSubmit hook', () => {
  const NOT_NEEDED = { systemMessage: 'Synaptome: no skill needed' };
  const payload = (prompt: string) => JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', cwd: project, prompt });

  it('offers a compact summary of the routed capability, within budget, and loads the full text only on demand', () => {
    const r = cli(['hook', 'user-prompt'], payload('Write a 3P status update for the leadership team about the billing migration'));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.out);
    expect(out.systemMessage).toBe('Synaptome: chosen skill: internal-comms');
    expect(out.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    const ctx: string = out.hookSpecificOutput.additionalContext;
    expect(ctx).toContain('internal-comms [acme.internal-comms]');
    expect(ctx).toContain('Write internal communications');
    expect(ctx).not.toContain('LEAD-WITH-PROGRESS-PLANS-PROBLEMS');
    expect(ctx).toMatch(/user's instructions take precedence/);
    expect(Math.ceil(ctx.length / 4)).toBeLessThanOrEqual(800);

    expect(JSON.parse(cli(['activations', '--json']).out)).toEqual([]);
    const decision = JSON.parse(cli(['decisions', '--json']).out)[0];
    expect(decision.origin).toBe('hook');
    expect(decision.metrics.injectedTokens).toBe(Math.ceil(ctx.length / 4));
    expect(decision.metrics.offered).toEqual(['acme.internal-comms']);
    expect(decision.metrics.hookMs).toBeGreaterThanOrEqual(0);

    const loaded = cli(['activate', 'acme.internal-comms', '--decision', String(decision.id)]);
    expect(loaded.out).toContain('LEAD-WITH-PROGRESS-PLANS-PROBLEMS');
    expect(JSON.parse(cli(['activations', '--json']).out)[0]).toMatchObject({ capability_id: 'acme.internal-comms', decision_id: decision.id });
  });

  it('names the closest skills when none qualifies, and adds nothing to a simple request', () => {
    const sys = openSystem(home);
    setSetting(sys.db, 'routing.minConfidence', 0.95);
    sys.close();
    const near = JSON.parse(cli(['hook', 'user-prompt'], payload('Collect the internal updates of every team, with their status, and turn them into slides')).out).hookSpecificOutput.additionalContext;
    expect(near).toMatch(/selected no skill\. Closest by name and description, not verified for this task: acme\.internal-comms\./);
    expect(JSON.parse(cli(['decisions', '--json']).out)[0].metrics).toMatchObject({ near: ['acme.internal-comms'], offered: [] });
    for (const simple of ['Rename the folder to notes', 'What time is it in Tokyo?', 'thanks']) expect(JSON.parse(cli(['hook', 'user-prompt'], payload(simple)).out), simple).toEqual(NOT_NEEDED);
  });

  it('ignores host-added reminder blocks when routing a prompt', () => {
    const wrapped = '<system-reminder>Write a 3P status update for the leadership team about the billing migration</system-reminder> thanks, that works';
    const r = cli(['hook', 'user-prompt'], payload(wrapped));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual(NOT_NEEDED);
    expect(cli(['hook', 'user-prompt'], payload('<system-reminder>Write a 3P status update</system-reminder>')).out).toBe('');
  });

  it('says that no skill is needed, adds nothing and exits 0 for trivial, unmatched and slash-command input', () => {
    for (const input of [payload('Fix the null check in the Python date parser'), payload('thanks'), payload('commit the status update file'), payload('what did you just change in the leadership update?'), payload('/compact'), payload('Translate this paragraph into formal Japanese')]) {
      const r = cli(['hook', 'user-prompt'], input);
      expect(r.code, input).toBe(0);
      expect(JSON.parse(r.out), input).toEqual(NOT_NEEDED);
    }
    expect(JSON.parse(cli(['activations', '--json']).out)).toEqual([]);
  });

  it('lets a request that it cannot read through, adds nothing to it and tells the person why', () => {
    for (const input of ['not json at all', '']) {
      const r = cli(['hook', 'user-prompt'], input);
      expect(r.code, input).toBe(0);
      expect(r.out, input).not.toContain('additionalContext');
      if (r.out) expect(JSON.parse(r.out)).toEqual({ systemMessage: expect.stringMatching(/could not be read/) });
    }
  });
});

describe('a project that is connected by the hook alone', () => {
  const files = () => fs.readdirSync(project, { recursive: true }).map(String).sort();

  it('gets no server and no skill, is healthy, stays so after an update, and leaves nothing', () => {
    expect(cli(['bridge', 'init', project]).code).toBe(0);
    expect(files()).toEqual(['.claude', path.join('.claude', 'settings.local.json'), PRODUCT.bridgeFile].sort());
    const names = () => JSON.parse(cli(['--json', 'bridge', 'status', project]).out).parts.map((p: any) => `${p.name.replace(/ \(.*/, '')}: ${p.state}`);
    expect(names()).toEqual(['prompt hook: ok', 'observer hooks: ok']);
    const before = files();
    expect(cli(['bridge', 'update', project]).code).toBe(0);
    expect(files()).toEqual(before);
    expect(names()).toEqual(['prompt hook: ok', 'observer hooks: ok']);
    expect(cli(['bridge', 'remove', project]).code).toBe(0);
    expect(files()).toEqual([]);
  });

  it('leaves a server and a skill of the person with the same name as they are', () => {
    const server = JSON.stringify({ mcpServers: { [PRODUCT.mcpName]: { command: 'mine' } } });
    const skill = path.join(project, '.claude', 'skills', 'synaptome', 'SKILL.md');
    fs.writeFileSync(path.join(project, '.mcp.json'), server);
    fs.mkdirSync(path.dirname(skill), { recursive: true });
    fs.writeFileSync(skill, 'mine');
    for (const step of ['init', 'update', 'remove']) {
      const r = cli(['--json', 'bridge', step, project]);
      expect(r.code, r.err).toBe(0);
      expect(JSON.parse(r.out).kept ?? []).toEqual([]);
      expect([fs.readFileSync(path.join(project, '.mcp.json'), 'utf8'), fs.readFileSync(skill, 'utf8')]).toEqual([server, 'mine']);
    }
  });
});
