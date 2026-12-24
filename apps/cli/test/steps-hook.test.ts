import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadHosts } from '@synaptome/hosts';
import { openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { isNewMessage, keepLine } from '../src/hook-state';
import { KEEPS_LINE } from '../src/hook-text';

vi.setConfig({ testTimeout: 90_000 });

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'synaptome.mjs');
const STATUS = 'Write a 3P status update for the leadership team about the billing migration';
let home: string;
let conversation: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-steps-'));
  conversation = `ec33ebf9-${path.basename(home)}`;
  const sys = openSystem(home)!;
  const description = 'Write internal communications such as status reports, leadership updates and 3P updates';
  const files = [{ path: 'SKILL.md', content: `---\nname: internal-comms\ndescription: ${description}\n---\n# Internal comms`, size: 1 }];
  upsertCapability(sys, { id: 'acme.internal-comms', name: 'internal-comms', description, kind: 'skill', domain: 'docs', tags: ['status', 'leadership', '3p'], entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(sys, 'acme.internal-comms', files), body: files[0].content });
  sys.close();
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function hook(payload: unknown, at = home, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [BIN, '--home', at, 'hook', 'user-prompt', '--host', 'antigravity', '--steps'], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, ...env } });
  expect(r.status).toBe(0);
  return JSON.parse(r.stdout);
}
const call = (invocationNum: number, initialNumSteps: number, lastUserInput = STATUS, conversationId = conversation) => ({
  invocationNum, initialNumSteps, hookEventName: 'PreInvocation', cwd: home, conversationId, workspacePaths: [home], transcriptPath: '~/x.jsonl', artifactDirectoryPath: '~/x', modelName: 'gemini-3.6-flash-medium', lastUserInput,
});
const injected = (answer: any): string | undefined => answer.injectSteps?.[0].systemMessage.systemMessage;

describe('a hook that an agent runs before every call to its model', () => {
  it('gives the skill once for each message, in the documented form', () => {
    const first = hook(call(0, 1));
    expect(first).toEqual({ injectSteps: [{ systemMessage: { systemMessage: expect.stringContaining('acme.internal-comms') } }] });
    expect(hook(call(1, 4))).toEqual({});
    expect(hook(call(2, 6))).toEqual({});
    expect(injected(hook(call(0, 9)))).toContain('acme.internal-comms');
  });

  it('asks again for a subagent and for a new message, and stays out of simple ones', () => {
    expect(injected(hook(call(0, 1)))).toBeTruthy();
    expect(injected(hook(call(0, 1, STATUS, `${conversation}-child`)))).toBeTruthy();
    expect(hook(call(3, 9, 'thanks'))).toEqual({});
    expect(injected(hook(call(4, 12, `${STATUS} and the new office`)))).toBeTruthy();
    expect(hook({ ...call(0, 0), lastUserInput: undefined, conversationId: `${conversation}-empty` })).toEqual({});
  });

  it('tells the agent once why nothing was chosen, and always answers with valid JSON', () => {
    const none = path.join(home, 'not-there');
    expect(injected(hook(call(0, 1), none))).toMatch(/chooses no skills in this session.*missing/);
    expect(hook(call(0, 5, `${STATUS} again`), none)).toEqual({});
    expect(hook(call(0, 1), home, { SYNAPTOME_INTERNAL_CALL: '1' })).toEqual({});
    expect(fs.existsSync(none)).toBe(false);
  });
});

describe('which call starts a new message', () => {
  const next = (message: string, at: number, steps: number) => isNewMessage(home, { conversation, message, call: at, steps });

  it('is told by the text, by a count that starts again, or by steps that others added', () => {
    expect(next('a', 0, 1)).toBe(true);
    expect(next('a', 0, 2)).toBe(false);
    expect(next('a', 1, 5)).toBe(false);
    expect(next('b', 2, 8)).toBe(true);
    expect(next('b', 0, 11)).toBe(true);
    expect(next('b', 0, 14)).toBe(true);
  });
});

describe('a message that arrives in parts', () => {
  it('is read as one text', () => {
    const ask = (prompt: unknown) => spawnSync(process.execPath, [BIN, '--home', home, 'hook', 'user-prompt', '--host', 'kimi-code'], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: conversation, cwd: home, prompt }), encoding: 'utf8' }).stdout;
    const half = STATUS.indexOf('for the');
    expect(JSON.parse(ask([{ type: 'text', text: STATUS.slice(0, half) }, { type: 'image' }, { type: 'text', text: STATUS.slice(half) }])).hookSpecificOutput.additionalContext).toContain('acme.internal-comms');
    for (const nothing of [[], [{ type: 'image' }], [null], undefined]) expect(ask(nothing)).toBe('');
  });
});

describe('a hook that runs before an agent starts a helper', () => {
  const start = (host: string, prompt: unknown, more: object = {}) => {
    const input = { hook_event_name: 'PreToolUse', session_id: conversation, cwd: home, permission_mode: 'default', tool_name: 'agent', tool_input: { description: 'helper', subagent_type: 'general-purpose', prompt }, ...more };
    const out = spawnSync(process.execPath, [BIN, '--home', home, 'hook', 'user-prompt', '--host', host], { input: JSON.stringify(input), encoding: 'utf8' }).stdout;
    return out ? JSON.parse(out) : null;
  };

  it('adds the skill to the task of the helper, keeps its other fields, and decides nothing about permission', () => {
    for (const [host, line] of [['claude-code', true], ['droid', true], ['qwen-code', false]] as const) {
      const answer = start(host, STATUS);
      expect('systemMessage' in answer).toBe(line);
      expect(Object.keys(answer.hookSpecificOutput)).toEqual(['hookEventName', 'updatedInput']);
      const { prompt, ...rest } = answer.hookSpecificOutput.updatedInput;
      expect(rest).toEqual({ description: 'helper', subagent_type: 'general-purpose' });
      expect(prompt.startsWith(`${STATUS}\n\n`)).toBe(true);
      expect(prompt).toContain('acme.internal-comms');
    }
  });

  it('gives Gemini CLI the whole call, because it refuses one with only the changed field', () => {
    const answer = start('gemini-cli', STATUS, { hook_event_name: 'BeforeTool', tool_name: 'invoke_agent', tool_input: { agent_name: 'codebase_investigator', prompt: STATUS } });
    expect(answer.systemMessage).toContain('internal-comms');
    expect(answer.hookSpecificOutput).toEqual({ hookEventName: 'BeforeTool', tool_input: { agent_name: 'codebase_investigator', prompt: expect.stringMatching(/^Write a 3P[\s\S]*acme\.internal-comms/) } });
  });

  it('adds the skill to the template from which Kimi Code starts many helpers', () => {
    const tool_input = { prompt_template: STATUS, items: ['a', 'b'] };
    const { updatedInput } = start('kimi-code', '', { tool_input }).hookSpecificOutput;
    expect(updatedInput).toEqual({ ...tool_input, prompt_template: expect.stringMatching(/^Write a 3P[\s\S]*acme\.internal-comms/) });
  });

  it('leaves the call as it is when no skill is needed, no task was given, or the agent would refuse a changed call', () => {
    expect(start('claude-code', 'thanks')).toEqual({ systemMessage: 'Synaptome: no skill needed' });
    expect(start('qwen-code', 'thanks')).toBeNull();
    for (const prompt of [undefined, '', 7, { a: 1 }]) expect(start('claude-code', prompt)).toBeNull();
    for (const tool_input of [null, 'text', [], undefined]) expect(start('droid', '', { tool_input })).toBeNull();
    expect(start('claude-code', STATUS, { permission_mode: 'auto' })).toBeNull();
    expect(start('qwen-code', STATUS, { permission_mode: 'auto' }).hookSpecificOutput.updatedInput.prompt).toContain('acme.internal-comms');
  });
});

describe('a hook whose line goes to a status line', () => {
  const lines = () => path.join(home, 'cache', 'lines');
  const ask = (prompt: string, session_id: string | undefined = conversation) => spawnSync(process.execPath, [BIN, '--home', home, 'hook', 'user-prompt', '--host', 'qwen-code'], { input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, session_id }), encoding: 'utf8' }).stdout;
  const kept = () => fs.readdirSync(lines()).map((f) => fs.readFileSync(path.join(lines(), f), 'utf8'));

  it('keeps the line for the session and prints only the context', () => {
    expect(Object.keys(JSON.parse(ask(STATUS)))).toEqual(['hookSpecificOutput']);
    expect(kept()).toEqual(['Synaptome: chosen skill: internal-comms']);
    expect(ask('thanks')).toBe('');
    expect(kept()).toEqual(['Synaptome: no skill needed']);
    ask('thanks', 'another');
    expect(kept()).toHaveLength(2);
  });

  it('forgets the lines of old sessions, and never makes a home folder', () => {
    keepLine(home, 'old', 'x');
    const [old] = fs.readdirSync(lines());
    fs.utimesSync(path.join(lines(), old), 0, 0);
    keepLine(home, 'new', 'y');
    expect(kept()).toEqual(['y']);
    keepLine(path.join(home, 'not-there'), 'new', 'y');
    expect(fs.existsSync(path.join(home, 'not-there'))).toBe(false);
  });

  it('is used for exactly the agents whose manifest says so', () => {
    expect(KEEPS_LINE).toEqual(loadHosts().hosts.filter((m) => Object.values(m.hooks ?? {}).some((h) => h?.line === 'status-line')).map((m) => m.id));
  });
});
