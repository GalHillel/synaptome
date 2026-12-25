import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectHostEvents, setSetting, tempSystem } from '@synaptome/core';
import { withNamedCode } from '../src/hook-code';
import { withContext } from '../src/hook-line';
import { forgetSent } from '../src/hook-state';
import { runHookWith } from './fixtures/run-hook';

const LONG = 'Users report that failed uploads are not tried again. Make src/retry.js do what README.md says, and keep its options as they are.';
let sys: ReturnType<typeof tempSystem>;
let project: string;
beforeEach(() => {
  sys = tempSystem();
  project = path.join(sys.home, 'work');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'retry.js'), 'export const tries = 3;\n');
  setSetting(sys.db, 'code.inRequest', true);
});
afterEach(() => sys.dispose());

const host = { id: 'opencode', event: 'UserPromptSubmit', plain: false };
const ask = (text = LONG, o: { output?: string | null; compacted?: boolean; session?: string } = {}) =>
  withNamedCode(sys.home, o.output ?? null, { text, session: o.session ?? 's1', project, host, compacted: o.compacted ?? false });
const CODE = 'export const tries = 3;';

describe('code that a request names, given with the request', () => {
  it('stands after what was already chosen', async () => {
    const said = JSON.parse((await ask(LONG, { output: JSON.stringify({ systemMessage: 'line', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'a skill' } }) }))!);
    expect(said.systemMessage).toBe('line');
    expect(said.hookSpecificOutput.additionalContext).toMatch(/^a skill\n\nParts of this project/);
    expect(said.hookSpecificOutput.additionalContext).toContain(CODE);
  });

  it('is given once in a session, again after a compaction, and in every other session', async () => {
    expect(await ask()).toContain(CODE);
    expect(await ask()).toBeNull();
    expect(await ask(LONG, { compacted: true })).toContain(CODE);
    expect(await ask()).toBeNull();
    forgetSent(sys.home, 's1');
    expect(await ask()).toContain(CODE);
    expect(await ask(LONG, { session: 's2' })).toContain(CODE);
  });

  it('is not given for a small step, when it is switched off, or without data', async () => {
    expect(await ask('Set the tries in src/retry.js to 5, please.', { output: 'as it was' })).toBe('as it was');
    setSetting(sys.db, 'code.inRequest', false);
    expect(await ask(LONG, { output: 'as it was' })).toBe('as it was');
    expect(await withNamedCode(path.join(sys.home, 'none'), 'as it was', { text: LONG, session: 's', project, host, compacted: false })).toBe('as it was');
  });

  it('is counted with the tokens that the session was given', async () => {
    await ask();
    collectHostEvents(sys);
    expect(sys.db.get<{ n: number }>('SELECT tokens_offered n FROM host_sessions')!.n).toBeGreaterThan(20);
    expect(sys.db.get('SELECT event FROM host_events')).toEqual({ event: 'code' });
  });

  it('never makes the whole context longer than an agent takes', async () => {
    fs.writeFileSync(path.join(project, 'README.md'), 'x'.repeat(5900));
    const output = JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'y'.repeat(5000) } });
    const said = JSON.parse((await ask(LONG, { output }))!).hookSpecificOutput.additionalContext;
    expect(said).toContain(CODE);
    expect(said.length).toBeLessThan(10_000);
  });

  it('is joined in the form that each kind of agent reads', () => {
    expect(withContext({ ...host, plain: true }, 'first', 'code')).toBe('first\n\ncode');
    expect(withContext({ ...host, plain: true }, null, 'code')).toBe('code');
    expect(JSON.parse(withContext({ ...host, steps: true }, null, 'code'))).toEqual({ injectSteps: [{ systemMessage: { systemMessage: 'code' } }] });
    expect(JSON.parse(withContext(host, null, 'code'))).toEqual({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'code' } });
  });
});

describe('the prompt hook of an agent', () => {
  const payload = (prompt: string, more = {}) => ({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: project, prompt, ...more });

  it('gives the code named in the request, and forgets it when the conversation was compacted', () => {
    expect(runHookWith(sys.home, ['user-prompt'], payload(LONG)).out).toContain(CODE);
    expect(runHookWith(sys.home, ['user-prompt'], payload(LONG)).out).not.toContain(CODE);
    runHookWith(sys.home, ['observe'], { hook_event_name: 'SessionStart', session_id: 's1', cwd: project, source: 'compact' });
    expect(runHookWith(sys.home, ['user-prompt'], payload(LONG)).out).toContain(CODE);
    expect(runHookWith(sys.home, ['user-prompt'], payload('Change the tries in src/retry.js')).out).not.toContain(CODE);
  });

  it('goes on without the code when it cannot be given, and says why in its log', () => {
    fs.mkdirSync(path.join(sys.home, 'cache'), { recursive: true });
    fs.writeFileSync(path.join(sys.home, 'cache', 'code'), 'in the way');
    const { code, out } = runHookWith(sys.home, ['user-prompt'], payload(LONG));
    expect(code).toBe(0);
    expect(JSON.parse(out).systemMessage).toMatch(/^Synaptome: /);
    expect(out).not.toContain(CODE);
    expect(fs.readFileSync(path.join(sys.home, 'logs', 'hook.log'), 'utf8')).toContain('the code that the request names was not given');
  });
});
