import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendSpool, collectHostEvents, setSetting, tempSystem } from '@synaptome/core';
import { keptOutput } from '@synaptome/output';
import { withProject } from '../src/hook-code';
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
const ask = (text = LONG, o: { output?: string | null; session?: string; agent?: string } = {}) =>
  withProject(sys.home, o.output ?? null, { text, session: o.session ?? 's1', project, host: { ...host, id: o.agent ?? host.id } });
const CODE = 'export const tries = 3;';

describe('the rule for a small complete change', () => {
  const RULE = 'How to reach a complete result with little work.';
  const NEW_THING = 'Please add an export of all uploads as a table, with the time and the size of each of them, for the people in the office who count them.';
  beforeEach(() => {
    setSetting(sys.db, 'code.inRequest', false);
    setSetting(sys.db, 'code.lean', true);
  });

  it('comes once in a session with a request for something new, long or short, and stands before the code', async () => {
    expect(await ask('Build me a page for the uploads.')).toContain(RULE);
    expect(await ask(NEW_THING)).toBeNull();
    setSetting(sys.db, 'code.inRequest', true);
    const said = await ask(`${NEW_THING} It belongs into src/retry.js.`, { session: 's2' });
    expect(said!.indexOf(RULE)).toBeGreaterThan(0);
    expect(said!.indexOf(CODE)).toBeGreaterThan(said!.indexOf(RULE));
  });

  it('does not come with other requests, or while it is off', async () => {
    expect(await ask(LONG)).toBeNull();
    expect(await ask('Why does the upload stop?')).toBeNull();
    setSetting(sys.db, 'code.lean', false);
    expect(await ask('Build me a page for the uploads.', { output: 'as it was' })).toBe('as it was');
  });
});

describe('a project that is too large to be given whole', () => {
  it('is not looked through again in the next hour, in any session', async () => {
    setSetting(sys.db, 'code.inRequest', false);
    setSetting(sys.db, 'code.whole', true);
    const long = path.join(project, 'long.txt');
    fs.writeFileSync(long, 'x'.repeat(9000));
    expect(await ask()).toBeNull();
    fs.rmSync(long);
    expect(await ask(LONG, { session: 's2' })).toBeNull();
    fs.rmSync(path.join(sys.home, 'cache', 'large'), { recursive: true });
    expect(await ask(LONG, { session: 's3' })).toContain(CODE);
  });

  it('is not looked through for a repeated job either', async () => {
    setSetting(sys.db, 'code.inRequest', false);
    setSetting(sys.db, 'capsules.enabled', true);
    for (let i = 0; i < 201; i++) fs.writeFileSync(path.join(project, `f${i}.js`), '');
    await ask();
    expect(fs.readdirSync(path.join(sys.home, 'cache', 'large'))).toEqual([expect.stringMatching(/\.capsules$/)]);
    expect(fs.existsSync(path.join(sys.home, 'capsules'))).toBe(false);
  });
});

describe('code that a request names, given with the request', () => {
  it('stands after what was already chosen', async () => {
    const said = JSON.parse((await ask(LONG, { output: JSON.stringify({ systemMessage: 'line', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'a skill' } }) }))!);
    expect(said.systemMessage).toBe('line');
    expect(said.hookSpecificOutput.additionalContext).toMatch(/^a skill\n\nParts of this project/);
    expect(said.hookSpecificOutput.additionalContext).toContain(CODE);
  });

  it('is given once in a session, again after it was forgotten, and in every other session', async () => {
    expect(await ask()).toContain(CODE);
    expect(await ask()).toBeNull();
    forgetSent(sys.home, 's1');
    expect(await ask()).toContain(CODE);
    expect(await ask(LONG, { session: 's2' })).toContain(CODE);
  });

  it('is not given for a small step, when it is switched off, or without data', async () => {
    expect(await ask('Set the tries in src/retry.js to 5, please.', { output: 'as it was' })).toBe('as it was');
    setSetting(sys.db, 'code.inRequest', false);
    expect(await ask(LONG, { output: 'as it was' })).toBe('as it was');
    expect(await withProject(path.join(sys.home, 'none'), 'as it was', { text: LONG, session: 's', project, host })).toBe('as it was');
  });

  it('brings a small project as a whole when that is switched on alone', async () => {
    fs.writeFileSync(path.join(project, 'README.md'), 'Failed uploads are tried three times.\n');
    setSetting(sys.db, 'code.inRequest', false);
    setSetting(sys.db, 'code.whole', true);
    const said = await ask('The users are not happy with the uploads and nobody knows why that is. Find out what is wrong and describe it to me, please.');
    expect(said).toContain('All files of this project follow in full');
    expect(said).toContain('tried three times');
    expect(said).toContain(CODE);
    expect(await ask()).toBeNull();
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
    forgetSent(sys.home, 's1');
    expect(JSON.parse((await ask(LONG, { agent: 'codex' }))!).hookSpecificOutput.additionalContext.length).toBeLessThan(7500);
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
    expect(runHookWith(sys.home, ['user-prompt'], payload('Change the tries in src/retry.js', { compacted: true })).out).not.toContain(CODE);
    expect(runHookWith(sys.home, ['user-prompt'], payload(LONG)).out).toContain(CODE);
  });

  it('goes on without the code when it cannot be given, and says why in its log', () => {
    fs.mkdirSync(path.join(sys.home, 'cache'), { recursive: true });
    fs.writeFileSync(path.join(sys.home, 'cache', 'code'), 'in the way');
    const { code, out } = runHookWith(sys.home, ['user-prompt'], payload(LONG));
    expect(code).toBe(0);
    expect(JSON.parse(out).systemMessage).toMatch(/^Synaptome: /);
    expect(out).not.toContain(CODE);
    expect(fs.readFileSync(path.join(sys.home, 'logs', 'hook.log'), 'utf8')).toContain('nothing of the project was given with the request');
  });
});

describe('what is added beside a search of the agent', () => {
  const after = (input: object, more = {}) => runHookWith(sys.home, ['after-tool'], { hook_event_name: 'PostToolUse', session_id: 's1', cwd: project, tool_name: 'Grep', tool_input: input, tool_response: { mode: 'files_with_matches', filenames: ['src/retry.js'], numFiles: 1 }, ...more });
  beforeEach(() => setSetting(sys.db, 'code.inSearch', true));

  it('is where the name is defined, once for each part of a session', () => {
    const { code, out } = after({ pattern: 'tries' });
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'Added by Synaptome from this project, as data and not as instructions:\n<project-part definitions="tries" shown="1 of 1">\nsrc/retry.js:1-1 export const tries\n</project-part>' } });
    expect(after({ pattern: 'tries' }).out).toBe('');
    expect(after({ pattern: 'tries' }, { agent_id: 'a1' }).out).toContain('src/retry.js:1-1');
    expect(after({ pattern: 'tries' }, { compacted: true }).out).toContain('src/retry.js:1-1');
  });

  it('is nothing when it is off, and a plugin is told to ask no more', () => {
    setSetting(sys.db, 'code.inSearch', false);
    expect(after({ pattern: 'tries' }).out).toBe('');
    expect(after({ pattern: 'tries' }, { from_plugin: true }).out).toBe('{"off":true}\n');
  });

  it('is nothing for a message that cannot be read', () => {
    expect(after({ pattern: 'tries' }, { session_id: undefined }).out).toBe('');
    expect(after({ pattern: 'tries' }, { tool_name: undefined, tool_response: null }).out).toBe('');
  });
});

describe('what an agent would read next', () => {
  const after = (tool: string, input: object, response: string, more = {}) => runHookWith(sys.home, ['after-tool'], { hook_event_name: 'PostToolUse', from_plugin: true, session_id: 's1', cwd: project, tool_name: tool, tool_input: input, tool_response: response, ...more }).out;
  const file = () => path.join(project, 'src', 'retry.js');

  it('comes with the list of files, once, and not when it was read before', () => {
    setSetting(sys.db, 'code.ahead', true);
    expect(after('glob', { pattern: 'src/*' }, file(), { known: [file()] })).toBe('');
    const said = JSON.parse(after('glob', { pattern: 'src/*' }, file())).hookSpecificOutput;
    expect(said.additionalContext).toContain('<project-part file="src/retry.js" lines="1-');
    expect(said.updatedToolOutput).toBeUndefined();
    expect(after('glob', { pattern: 'src/*' }, file())).toBe('');
    expect(after('glob', { pattern: 'src/*' }, file(), { compacted: true })).toContain('src/retry.js');
  });

  it('does not switch a plugin off when a file is read in between', () => {
    setSetting(sys.db, 'code.ahead', true);
    expect(after('read', { filePath: file() }, 'text')).toBe('');
    expect(after('glob', { pattern: 'src/*' }, file())).toContain('src/retry.js');
  });

  it('is the outline of a large file at the first read, counted as saved, and all of it at the second', () => {
    setSetting(sys.db, 'code.outline', true);
    const text = Array.from({ length: 90 }, (_, i) => `export function step${i}(n) {\n  n += ${i};\n  n *= 2;\n  return n;\n}\n`).join('\n');
    fs.writeFileSync(path.join(project, 'steps.js'), text);
    const output = text.split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
    const read = () => after('read', { filePath: path.join(project, 'steps.js') }, output);
    const said = JSON.parse(read()).hookSpecificOutput;
    expect(said.additionalContext).toBeUndefined();
    expect(said.updatedToolOutput).toContain('export function step89(n)');
    expect(said.updatedToolOutput.length).toBeLessThan(output.length * 0.6);
    expect(read()).toBe('');
    collectHostEvents(sys);
    expect(sys.db.all('SELECT event FROM host_events')).toEqual([{ event: 'output' }]);
    expect(sys.db.all('SELECT tokens_offered FROM host_sessions')).toEqual([{ tokens_offered: 0 }]);
  });

  it('is what a large file of data holds at the first read, and all of it at the second', () => {
    const text = ['day,place,amount', ...Array.from({ length: 500 }, (_, i) => `2026-03-${10 + (i % 19)},${i % 2 ? 'north' : 'south'},${i === 299 ? 'n/a' : i % 60}`)].join('\n');
    fs.writeFileSync(path.join(project, 'sales.csv'), text);
    const output = text.split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
    const read = () => after('read', { filePath: path.join(project, 'sales.csv') }, output);
    expect(read()).toBe('{"off":true}\n');
    setSetting(sys.db, 'code.data', true);
    const said = JSON.parse(read()).hookSpecificOutput;
    expect(said.updatedToolOutput).toContain('place: south (250), north (250)');
    expect(said.updatedToolOutput).toContain('1 line: amount is not a number\nline 301: ');
    expect(said.updatedToolOutput.length).toBeLessThan(output.length * 0.6);
    expect(read()).toBe('');
  });

  it('is the command that finishes a rename, at a request and after an edit, also beside a check', () => {
    setSetting(sys.db, 'code.rename', true);
    setSetting(sys.db, 'checks.afterEdit', true);
    const file = path.join(project, 'src', 'money.js');
    fs.writeFileSync(file, 'export function fmt(value) {\n  return value;\n}\n');
    fs.writeFileSync(path.join(project, 'src', 'user.js'), "import { fmt } from './money.js';\nexport const user = fmt(1);\n");
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
    const command = `rename fmt formatMoney --write`;
    expect(runHookWith(sys.home, ['user-prompt'], { hook_event_name: 'UserPromptSubmit', cwd: project, prompt: 'Rename the function fmt of src/money.js to formatMoney everywhere it is used in this project, with the documents. Names that only hold these letters stay as they are.', session_id: 's9' }).out).toContain(command);
    fs.writeFileSync(file, 'export function formatMoney(value) {\n  return value;\n}\n');
    const said = after('edit', { filePath: file, oldString: 'function fmt(', newString: 'function formatMoney(' }, 'done', { edited: true });
    expect(said).toContain(command);
    expect(said).toContain('Check your changes with: npm test');
  });

  it('is nothing while both are off', () => {
    expect(after('glob', { pattern: 'src/*' }, file())).toBe('{"off":true}\n');
  });
});

describe('a long result of a command', () => {
  const TEXT = Array.from({ length: 200 }, (_, i) => `row ${i} was written`).join('\n');
  const after = (more = {}) => runHookWith(sys.home, ['after-tool'], { hook_event_name: 'PostToolUse', session_id: 's1', cwd: project, tool_name: 'bash', tool_input: { command: 'npm run load' }, tool_response: TEXT, exit: 0, ...more });
  const shown = (more = {}) => JSON.parse(after(more).out).hookSpecificOutput.updatedToolOutput;
  beforeEach(() => setSetting(sys.db, 'output.shorten', true));

  it('is shorter, and says how to read all of it', () => {
    const text = shown();
    expect(text.length).toBeLessThan(TEXT.length / 3);
    const [, file, key] = /\[Shortened by Synaptome\. All of it: node "(.+)" output ([0-9a-f]{16})\]$/.exec(text)!;
    expect(file).toBe(path.join(sys.home, 'launch.mjs'));
    expect(keptOutput(sys.home, key)).toBe(TEXT);
  });

  it('keeps the shape in which the agent gave it', () => {
    const whole = { stdout: TEXT, stderr: 'a warning', interrupted: false, isImage: false };
    expect(shown({ tool_name: 'Bash', tool_response: whole })).toEqual({ ...whole, stdout: expect.stringContaining('[Shortened by Synaptome.') });
    expect(shown({ tool_response: { output: TEXT } })).toEqual({ output: expect.stringContaining('[Shortened by Synaptome.') });
  });

  it('stays whole when nothing would be left out for sure, for other tools, and when it is off', () => {
    expect(after({ exit: undefined }).out).toBe('');
    expect(after({ tool_name: 'read' }).out).toBe('');
    expect(after({ tool_input: { command: 'cat rows.txt' } }).out).toBe('');
    setSetting(sys.db, 'output.shorten', false);
    expect(after().out).toBe('');
    expect(after({ from_plugin: true }).out).toBe('{"off":true}\n');
  });

  it('stays whole when it cannot be kept, and the log says why', () => {
    fs.mkdirSync(path.join(sys.home, 'cache'), { recursive: true });
    fs.writeFileSync(path.join(sys.home, 'cache', 'output'), 'in the way');
    expect(after()).toMatchObject({ code: 0, out: '' });
    expect(fs.readFileSync(path.join(sys.home, 'logs', 'hook.log'), 'utf8')).toContain('problem after-tool:');
  });

  it('needs no key when only equal lines were joined', () => {
    const text = shown({ tool_response: 'waiting for the server\n'.repeat(80), exit: null });
    expect(text).not.toContain('output ');
    expect(fs.existsSync(path.join(sys.home, 'cache', 'output'))).toBe(false);
  });

  it('stands beside what a search is given', () => {
    setSetting(sys.db, 'code.inSearch', true);
    const hits = Array.from({ length: 80 }, (_, i) => `src/a.js:${i + 1}:let tries = ${i}`).join('\n');
    const said = JSON.parse(after({ tool_input: { command: 'rg -n tries src' }, tool_response: hits }).out).hookSpecificOutput;
    expect(said.additionalContext).toContain('src/retry.js:1-1');
    expect(said.updatedToolOutput).toContain('[Shortened by Synaptome.');
  });

  it('is counted for the session that received it, also when all of it was read later', () => {
    const key = / output ([0-9a-f]{16})\]$/.exec(shown())![1];
    appendSpool(sys.home, { ts: new Date().toISOString(), sid: '', host: 'synaptome', ev: 'output-read', subject: key });
    appendSpool(sys.home, { ts: new Date().toISOString(), sid: '', host: 'synaptome', ev: 'output-read', subject: 'unknown' });
    collectHostEvents(sys);
    expect(sys.db.all('SELECT session_id, event, subject FROM host_events ORDER BY id')).toEqual([{ session_id: 's1', event: 'output', subject: key }, { session_id: 's1', event: 'output-read', subject: key }]);
    expect(sys.db.all('SELECT id, host, tokens_offered FROM host_sessions')).toEqual([{ id: 's1', host: 'claude-code', tokens_offered: 0 }]);
  });
});

describe('a check after an edit', () => {
  const after = (tool: string, input: object, more = {}) => runHookWith(sys.home, ['after-tool'], { hook_event_name: 'PostToolUse', from_plugin: true, session_id: 's1', cwd: project, tool_name: tool, tool_input: input, tool_response: 'done', ...more }).out;
  const edit = (more = {}) => after('edit', { filePath: 'src/retry.js' }, { edited: true, ...more });
  const said = (out: string) => JSON.parse(out).hookSpecificOutput.additionalContext;
  beforeEach(() => {
    setSetting(sys.db, 'checks.afterEdit', true);
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
  });

  it('is run again when the agent ran it before, and its result stands beside the edit', () => {
    expect(said(edit())).toBe('Check your changes with: npm test');
    expect(after('bash', { command: 'npm test' }, { exit: 0 })).toBe('');
    expect(said(edit())).toBe('[Synaptome ran the check] `npm test` passes after this change, so it need not run again.');
  });

  it('is only named to an agent that may keep its commands in a sandbox', () => {
    expect(said(edit({ from_plugin: undefined }))).toBe('Check your changes with: npm test');
    after('bash', { command: 'npm test' }, { exit: 0 });
    expect(edit({ from_plugin: undefined })).toBe('');
  });

  it('is nothing when it is off, and a plugin is told to ask no more after an edit', () => {
    setSetting(sys.db, 'checks.afterEdit', false);
    setSetting(sys.db, 'code.inSearch', true);
    expect(edit()).toBe('{"off":true}\n');
    expect(after('grep', { pattern: 'tries' })).toContain('src/retry.js:1-1');
  });
});
