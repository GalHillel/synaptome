import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setSetting, tempSystem } from '@synaptome/core';
import { HOOK_ENTRY, runHookWith } from './fixtures/run-hook';

const LONG = 'Users report that failed uploads are not tried again. Make src/retry.js do what README.md says, and keep its options as they are.';
let sys: ReturnType<typeof tempSystem>;
let project: string;
const children: ChildProcess[] = [];
beforeEach(() => {
  sys = tempSystem();
  project = path.join(sys.home, 'project');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'retry.js'), 'export const tries = 3;\n');
  setSetting(sys.db, 'code.whole', true);
  setSetting(sys.db, 'code.inSearch', true);
});
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
  sys.dispose();
});

const request = (prompt: string, session: string) => ({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: project, prompt });
const search = (session: string) => ({ hook_event_name: 'PostToolUse', from_plugin: true, session_id: session, cwd: project, tool_name: 'grep', tool_input: { pattern: 'tries' }, tool_response: 'found' });

async function staying(entry = HOOK_ENTRY) {
  const child = spawn(process.execPath, [entry, '--home', sys.home, 'hook', 'stay', '--host', 'opencode'], { env: { ...process.env, CLAUDE_PROJECT_DIR: '' }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  children.push(child);
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value!);
  const send = (...messages: [string, object][]) => messages.forEach(([event, input], id) => child.stdin!.write(`${JSON.stringify({ id, event, input })}\n`));
  expect(await next()).toEqual({ ready: true });
  return { child, ended, next, send };
}

it('answers each message in turn with what a new process says, and reads the settings anew', async () => {
  const kept = await staying();
  kept.send(['user-prompt', request(LONG, 'a')], ['after-tool', search('a')], ['user-prompt', request('thanks', 'a')]);
  const answers = [await kept.next(), await kept.next(), await kept.next()];
  expect(answers.map(({ id }) => id)).toEqual([0, 1, 2]);
  const once = (event: string, input: object) => runHookWith(sys.home, [event, '--host', 'opencode'], input).out.trim();
  expect(answers.map(({ output }) => output ?? '')).toEqual([once('user-prompt', request(LONG, 'b')), once('after-tool', search('b')), once('user-prompt', request('thanks', 'b'))]);
  expect(answers[0].output).toContain('export const tries = 3;');
  setSetting(sys.db, 'code.whole', false);
  kept.send(['user-prompt', request(LONG, 'c')]);
  expect((await kept.next()).output).not.toContain('export const tries = 3;');
});

it('ends with the agent, also in the middle of a message', async () => {
  const idle = await staying();
  idle.child.stdin!.end();
  expect(await idle.ended).toBe(0);
  const busy = await staying();
  busy.send(['user-prompt', request(LONG, 'a')]);
  busy.child.stdin!.end();
  expect((await busy.next()).output).toContain('export const tries = 3;');
  expect(await busy.ended).toBe(0);
});

it('leaves the message to a new process when the program was replaced', async () => {
  const entry = path.join(path.dirname(HOOK_ENTRY), `copy-${process.pid}.mjs`);
  fs.copyFileSync(HOOK_ENTRY, entry);
  try {
    const kept = await staying(entry);
    fs.appendFileSync(entry, '\n');
    kept.send(['user-prompt', request(LONG, 'a')]);
    expect(await kept.ended).toBe(0);
  } finally {
    fs.rmSync(entry);
  }
});

it('ends when the agent is killed', async () => {
  const command = JSON.stringify([HOOK_ENTRY, '--home', sys.home, 'hook', 'stay', '--host', 'opencode']);
  const agent = spawn(process.execPath, ['-e', `const child = require('node:child_process').spawn(process.execPath, ${command}, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); child.stdout.once('data', () => console.log(child.pid));`], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  children.push(agent);
  const pid = Number((await createInterface({ input: agent.stdout! })[Symbol.asyncIterator]().next()).value);
  expect(() => process.kill(pid, 0)).not.toThrow();
  agent.kill('SIGKILL');
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5000, interval: 100 });
});
