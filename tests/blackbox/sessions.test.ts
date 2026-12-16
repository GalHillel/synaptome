import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClaudeRoot, read, readJson, syn, tempDir, writeJson } from './harness';

// Session observation (plan NG, M2): what a host reports through hooks becomes a session record; offered and loaded
// are separate facts; the status line shows them; disconnecting removes exactly what was added. Payloads below follow
// Claude Code's documented hook input (session_id, hook_event_name, cwd, tool_name, tool_input).

const SKILLS = [
  { name: 'javascript-testing-patterns', description: 'Testing strategies with Jest, Vitest and Testing Library: unit, integration and end-to-end tests. Use when writing JavaScript or TypeScript tests.' },
  { name: 'nodejs-backend-patterns', description: 'Production Node.js backend services with Express or Fastify: middleware, error handling, validation and API design. Use when creating Node.js servers or REST APIs.' },
  { name: 'terraform-modules', description: 'Reusable Terraform modules for cloud infrastructure.' },
];

function setup(opts: string[] = []) {
  const home = tempDir('home');
  const project = tempDir('project');
  const claudeRoot = fakeClaudeRoot(SKILLS);
  expect(syn(home, ['--json', 'inventory'], { claudeRoot }).code).toBe(0);
  const r = syn(home, ['bridge', 'init', project, ...opts], { claudeRoot });
  expect(r.code, r.err).toBe(0);
  return { home, project, claudeRoot };
}
const hook = (home: string, event: string, payload: object, claudeRoot?: string, extra: string[] = []) => syn(home, ['hook', event, ...extra], { input: JSON.stringify(payload), claudeRoot });

describe('observing a session', () => {
  it('connecting a project registers async observer hooks for the documented events, alongside the prompt hook', () => {
    const { project } = setup();
    const s = readJson(path.join(project, '.claude', 'settings.local.json'));
    expect(Object.keys(s.hooks).sort()).toEqual(['Notification', 'PermissionRequest', 'PostToolUseFailure', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'SubagentStart', 'SubagentStop', 'UserPromptSubmit']);
    for (const ev of ['Notification', 'SubagentStart', 'SubagentStop']) expect(s.hooks[ev][0].hooks[0]).toMatchObject({ type: 'command', async: true });
    expect(s.hooks.PreToolUse[0]).toMatchObject({ matcher: 'Skill|mcp__synaptome__.*', hooks: [{ type: 'command', async: true }] });
    expect(s.hooks.PreToolUse[0].hooks[0].command).toMatch(/hook observe$/);
    expect(s.statusLine).toBeUndefined(); // the status line is opt-in
  });

  it('records a session: start, a routed prompt with what was offered, an actual skill load, and the end', () => {
    const { home, project, claudeRoot } = setup();
    const sid = 'bb-session-1';
    expect(hook(home, 'observe', { session_id: sid, hook_event_name: 'SessionStart', cwd: project, source: 'startup' })).toMatchObject({ code: 0, out: '' });
    const routed = hook(home, 'user-prompt', { session_id: sid, hook_event_name: 'UserPromptSubmit', cwd: project, prompt: 'Create a small TypeScript REST API with validation, error handling, and unit tests.' }, claudeRoot);
    expect(routed.code).toBe(0);
    expect(routed.out).toContain('nodejs-backend-patterns');
    // Offered is not loaded: before the host calls the Skill tool, nothing counts as loaded.
    expect(hook(home, 'status-line', { session_id: sid }).out.trim()).toMatch(/^Synaptome ● \d+ offered · 0 loaded/);
    hook(home, 'observe', { session_id: sid, hook_event_name: 'PreToolUse', cwd: project, tool_name: 'Skill', tool_input: { skill: 'nodejs-backend-patterns' }, tool_use_id: 't1' });
    expect(hook(home, 'status-line', { session_id: sid }).out.trim()).toMatch(/^Synaptome ● \d+ offered · 1 loaded \(nodejs-backend-patterns\) · \+\d+ tok$/);
    hook(home, 'observe', { session_id: sid, hook_event_name: 'SessionEnd', cwd: project, reason: 'other' });

    const list = syn(home, ['--json', 'sessions']);
    expect(list.code, list.err).toBe(0);
    expect(list.json.sessions).toHaveLength(1);
    expect(list.json.sessions[0]).toMatchObject({ id: sid, state: 'ended', prompts: 1, routed: 1, loaded: 1 });
    expect(list.json.sessions[0].offered).toBeGreaterThan(0);
    // Collected: the spool is empty, and the status line still reads the same from the database.
    expect(fs.existsSync(path.join(home, 'spool', 'events.jsonl'))).toBe(false);
    expect(hook(home, 'status-line', { session_id: sid }).out.trim()).toMatch(/1 loaded \(nodejs-backend-patterns\)/);
    const one = syn(home, ['--json', 'sessions', sid]);
    expect(one.json.events.map((e: any) => e.event)).toEqual(['session-end', 'tool', 'prompt', 'session-start']);
    expect(one.json.events.every((e: any) => e.provenance === 'OBSERVED')).toBe(true);
  });

  it('notifications and subagents are recorded by kind and agent type only, never the notification text', () => {
    const { home, project } = setup();
    const sid = 'bb-notify';
    // Payloads as documented for Claude Code's Notification, SubagentStart and SubagentStop hooks.
    hook(home, 'observe', { session_id: sid, hook_event_name: 'Notification', cwd: project, message: 'NOTIFY-TEXT-MARKER needs your permission', title: 'Permission', notification_type: 'permission_prompt' });
    hook(home, 'observe', { session_id: sid, hook_event_name: 'SubagentStart', cwd: project, agent_id: 'agent-1', agent_type: 'Explore' });
    hook(home, 'observe', { session_id: sid, hook_event_name: 'SubagentStop', cwd: project, agent_id: 'agent-1', agent_type: 'Explore', stop_hook_active: false, last_assistant_message: 'SUBAGENT-TEXT-MARKER', agent_transcript_path: 'x.jsonl' });
    expect(read(path.join(home, 'spool', 'events.jsonl'))).not.toMatch(/NOTIFY-TEXT-MARKER|SUBAGENT-TEXT-MARKER/);
    const one = syn(home, ['--json', 'sessions', sid]);
    expect(one.code, one.err).toBe(0);
    expect(one.json.events.map((e: any) => e.event)).toEqual(['subagent-stop', 'subagent-start', 'notification']);
    expect(JSON.stringify(one.json)).not.toMatch(/NOTIFY-TEXT-MARKER|SUBAGENT-TEXT-MARKER/);
    expect(JSON.stringify(one.json)).toContain('permission_prompt');
    expect(JSON.stringify(one.json)).toContain('Explore');
  });

  it('a load the host reports as failed does not count as loaded', () => {
    const { home, project } = setup();
    const sid = 'bb-failed-load';
    hook(home, 'observe', { session_id: sid, hook_event_name: 'PreToolUse', cwd: project, tool_name: 'Skill', tool_input: { skill: 'syn-gone' }, tool_use_id: 't1' });
    hook(home, 'observe', { session_id: sid, hook_event_name: 'PostToolUseFailure', cwd: project, tool_name: 'Skill', tool_input: { skill: 'syn-gone' }, tool_use_id: 't1', error: 'Unknown skill' });
    expect(hook(home, 'status-line', { session_id: sid }).out).not.toMatch(/1 loaded/);
    const list = syn(home, ['--json', 'sessions']);
    expect(list.json.sessions.find((s: any) => s.id === sid).loaded).toBe(0);
  });

  it('never stores tool inputs other than the loaded skill name, nor the prompt', () => {
    const { home, project, claudeRoot } = setup();
    hook(home, 'observe', { session_id: 's2', hook_event_name: 'PreToolUse', cwd: project, tool_name: 'mcp__synaptome__get_capability', tool_input: { capability_id: 'local.terraform-modules', secret_note: 'do-not-store-this' } });
    hook(home, 'user-prompt', { session_id: 's2', hook_event_name: 'UserPromptSubmit', cwd: project, prompt: 'Write reusable Terraform modules for a private bucket with encryption PROMPT-MARKER' }, claudeRoot);
    const spool = read(path.join(home, 'spool', 'events.jsonl'));
    expect(spool).toContain('local.terraform-modules');
    expect(spool).not.toContain('do-not-store-this');
    expect(spool).not.toContain('PROMPT-MARKER');
  });

  it('says so when the data folder is missing, and nothing is offered on a fresh session', () => {
    const missing = path.join(tempDir('parent'), 'none');
    expect(hook(missing, 'status-line', { session_id: 'x' }).out.trim()).toBe('Synaptome × no data folder');
    const { home } = setup();
    expect(hook(home, 'status-line', { session_id: 'fresh' }).out.trim()).toBe('Synaptome ○ connected · nothing offered yet');
  });
});

describe('status line ownership', () => {
  it('wraps an existing status line, keeps it running, and restores it exactly when disconnected', () => {
    const home = tempDir('home');
    const project = tempDir('project');
    const theirs = { type: 'command', command: 'node -e "process.stdout.write(\'theirs\')"', padding: 1 };
    writeJson(path.join(project, '.claude', 'settings.local.json'), { statusLine: theirs, permissions: { allow: ['Bash(ls)'] } });
    expect(syn(home, ['status']).code).toBe(0);
    expect(syn(home, ['bridge', 'init', project, '--status-line']).code).toBe(0);
    const s = readJson(path.join(project, '.claude', 'settings.local.json'));
    expect(s.statusLine.command).toMatch(/hook status-line --wrap \S+$/);
    expect(hook(home, 'status-line', { session_id: 'z' }, undefined, ['--wrap', /--wrap (\S+)$/.exec(s.statusLine.command)![1]]).out.trim()).toBe('theirs │ Synaptome ○ connected · nothing offered yet');
    expect(syn(home, ['bridge', 'remove', project]).code).toBe(0);
    expect(readJson(path.join(project, '.claude', 'settings.local.json'))).toEqual({ statusLine: theirs, permissions: { allow: ['Bash(ls)'] } });
  });

  it('a status line the user changed after connecting is kept on disconnect', () => {
    const home = tempDir('home');
    const project = tempDir('project');
    expect(syn(home, ['status']).code).toBe(0);
    expect(syn(home, ['bridge', 'init', project, '--status-line']).code).toBe(0);
    const f = path.join(project, '.claude', 'settings.local.json');
    const s = readJson(f);
    s.statusLine = { type: 'command', command: 'my-own-status' };
    writeJson(f, s);
    const r = syn(home, ['--json', 'bridge', 'remove', project]);
    expect(r.code, r.err).toBe(0);
    expect(readJson(f).statusLine).toEqual({ type: 'command', command: 'my-own-status' });
    expect(r.json.kept.join(' ')).toMatch(/statusLine/);
  });
});
