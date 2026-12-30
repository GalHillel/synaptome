import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempSystem } from '@synaptome/core';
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

const ANSWERS = `let input = '';
for await (const part of process.stdin) input += part;
const { prompt, session_id, cwd, skills, compacted, tool_name, tool_input, tool_response, exit, ended, known } = JSON.parse(input);
if (process.argv.includes('after-tool')) {
  if (ended) {
    const { appendFileSync, existsSync } = await import('node:fs');
    appendFileSync(cwd + '/ended.txt', session_id + '\\n');
    if (existsSync(cwd + '/off')) console.log('{"off":true}');
    process.exit(0);
  }
  const asked = tool_input.pattern ?? tool_input.command;
  if (asked === 'crash') process.exit(3);
  if (asked === 'off') console.log('{"off":true}');
  else if (asked === 'known') console.log(JSON.stringify({ hookSpecificOutput: { additionalContext: known.join() } }));
  else if (asked === 'long') console.log(JSON.stringify({ hookSpecificOutput: { updatedToolOutput: 'short, exit ' + exit } }));
  else if (asked === 'long rg') console.log(JSON.stringify({ hookSpecificOutput: { updatedToolOutput: 'short', additionalContext: 'more' } }));
  else if (asked !== 'silent') console.log(JSON.stringify({ hookSpecificOutput: { additionalContext: [tool_name, asked, tool_response, session_id, cwd, compacted ?? ''].join('|') } }));
  process.exit(0);
}
if (process.argv.includes('skill-list')) {
  if (prompt === 'crash') process.exit(3);
  if (prompt !== 'silent') console.log(JSON.stringify({ near: prompt === 'thanks' ? [] : prompt === 'every' ? skills.filter((name) => name !== 'theirs') : ['s7', 's3'], whole: skills.filter((name) => name === 'theirs') }));
  process.exit(0);
}
if (prompt === 'crash') { console.error('first\\nthe disk is full'); process.exit(3); }
if (prompt === 'garbage') { console.log('{"systemMessage":'); process.exit(0); }
if (prompt === 'silent') process.exit(0);
if (prompt === 'hang') await new Promise((r) => setTimeout(r, 60000));
const said = { systemMessage: 'line for ' + prompt };
if (prompt !== 'thanks') said.hookSpecificOutput = { additionalContext: [prompt, session_id, cwd, process.argv.at(-1), ...(compacted ? ['compacted'] : [])].join('|') };
console.log(JSON.stringify(said));
`;

function connected(host: string) {
  const program = path.join(sys.home, 'program', 'synaptome.mjs');
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, ANSWERS);
  vi.stubEnv('SYNAPTOME_LAUNCHER', program);
  const plan = connectHost(sys, { host, project });
  return { plan, program, folder: path.join(sys.home, 'plugins', host) };
}
const load = async (folder: string, file: string) => (await import(/* @vite-ignore */ pathToFileURL(path.join(folder, file)).href)).default;

async function firstVersion(folder: string, asCommand = false) {
  const toasts: string[] = [];
  const client = { tui: { showToast: ({ body }: any) => (toasts.push(body.message), Promise.reject(new Error('no screen'))) } };
  const hooks = await (await load(folder, 'server.js')).server({ client, directory: project });
  const errors: string[] = [];
  const send = async (parts: any[]) => {
    const argv = process.argv;
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((s) => (errors.push(String(s)), true));
    process.argv = asCommand ? ['bun', 'opencode', 'run', 'x'] : ['bun', 'worker.js'];
    try {
      await hooks['chat.message']({ sessionID: 'ses_1' }, { message: { id: 'msg_1' }, parts });
    } finally {
      process.argv = argv;
      spy.mockRestore();
    }
    return parts;
  };
  const systemFor = async (sessionID: string | undefined, ...system: string[]) => {
    await hooks['experimental.chat.system.transform']({ sessionID, model: {} }, { system });
    return system;
  };
  const compact = () => hooks['experimental.session.compacting']({ sessionID: 'ses_1' }, { context: [] });
  const after = async (tool: string, args: object, output: unknown = 'found', metadata = {}) => {
    const result = { title: '', output, metadata };
    await hooks['tool.execute.after']({ tool, sessionID: 'ses_1', callID: 'c', args }, result);
    return result.output;
  };
  return { send, toasts, errors, systemFor, compact, after };
}
const said = (text: string) => ({ id: 'prt_1', type: 'text', text });

async function secondVersion(folder: string) {
  const hooks: Record<string, (event: any) => unknown> = {};
  await (await load(folder, 'server.js')).setup({ location: { directory: project }, session: { hook: async (name: string, fn: any) => { hooks[name] = fn; } } });
  return hooks;
}

describe('the plugin of an agent that takes only plugins', () => {
  it.each([['opencode', 'opencode.json'], ['kilo-code', 'kilo.json']])('is one entry in the settings of %s, and leaves with it', (host, settings) => {
    const file = path.join(project, settings);
    fs.writeFileSync(file, '{\n  "plugin": ["other"]\n}\n');
    const { plan, folder } = connected(host);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).plugin).toEqual(['other', pathToFileURL(folder).href]);
    expect(fs.readdirSync(project)).toEqual([settings]);
    expect(fs.readdirSync(folder).sort()).toEqual(['ask.js', 'history.js', 'instructions.js', 'package.json', 'results.js', 'searches.js', 'server.js', 'skills.js', 'tools.js', 'tui.js']);
    disconnectHost(sys, plan.id);
    expect(fs.readFileSync(file, 'utf8')).toBe('{\n  "plugin": ["other"]\n}\n');
  });

  it('says once that the conversation was made shorter, so that what it lost is given again', async () => {
    const { folder } = connected('opencode');
    const { send, compact } = await firstVersion(folder);
    const context = async () => (await send([{ id: 'p', type: 'text', text: 'hello' }])).at(-1).text;
    const before = await context();
    await compact();
    expect(await context()).toBe(`${before}|compacted`);
    expect(await context()).toBe(before);
  });

  it('adds what belongs to a search to its result, and leaves other results alone', async () => {
    const { after, compact } = await firstVersion(connected('opencode').folder);
    expect(await after('grep', { pattern: 'plan' })).toBe(`found\n\ngrep|plan|found|ses_1|${project}|`);
    expect(await after('glob', { pattern: 'silent' })).toBe('found');
    expect(await after('bash', { command: 'cd src && rg plan' })).toContain('\n\nbash|cd src && rg plan|');
    expect(await after('bash', { command: 'npm install' })).toBe('found');
    expect(await after('read', { filePath: 'grep' })).toBe('found');
    await compact();
    expect(await after('grep', { pattern: 'plan' })).toMatch(/\|true$/);
    expect(await after('grep', { pattern: 'plan' })).toMatch(/\|$/);
  });

  it('tells which files the agent has read or changed since its context was shortened', async () => {
    const { after, compact } = await firstVersion(connected('opencode').folder);
    await after('read', { filePath: 'a.js' });
    await after('edit', { filePath: 'b.js', pattern: 'silent' });
    await after('read', { filePath: 'a.js' });
    expect(await after('grep', { pattern: 'known' })).toBe('found\n\na.js,b.js');
    await compact();
    expect(await after('grep', { pattern: 'known' })).toBe('found');
  });

  it('asks about a long file that was read, and not about a short one', async () => {
    const { after } = await firstVersion(connected('opencode').folder);
    expect(await after('read', { filePath: 'a.js', pattern: 'long' }, 'x'.repeat(8001))).toBe('short, exit undefined');
    expect(await after('read', { filePath: 'a.js', pattern: 'long' }, 'x'.repeat(8000))).toBe('x'.repeat(8000));
  });

  it('puts a shorter result in the place of a long one', async () => {
    const { after } = await firstVersion(connected('opencode').folder);
    const long = 'x'.repeat(700);
    expect(await after('bash', { command: 'long' }, long, { exit: 1 })).toBe('short, exit 1');
    expect(await after('bash', { command: 'long rg' }, long)).toBe('short\n\nmore');
    expect(await after('bash', { command: 'silent' }, long)).toBe(long);
    expect(await after('bash', { command: 'long' })).toBe('found');
    expect(await after('read', { filePath: 'long' }, long)).toBe(long);
  });

  it('cuts old results in the copy for the model only when that is on', async () => {
    const hooks = await (await load(connected('opencode').folder, 'server.js')).server({ client: {}, directory: project });
    const cutTo = async () => {
      const output = 'x'.repeat(9000);
      const messages = [{ role: 'assistant', parts: [{ type: 'tool', tool: 'bash', callID: 'c1', state: { status: 'completed', input: {}, output } }] }, ...Array.from({ length: 2 }, () => ({ role: 'assistant', parts: [] }))].map(({ role, parts }) => ({ info: { role, sessionID: 'ses_1' }, parts }));
      await hooks['experimental.chat.messages.transform']({}, { messages });
      return (messages[0]!.parts[0] as any).state.output.length;
    };
    expect(await cutTo()).toBe(9000);
    vi.stubEnv('SYNAPTOME_HISTORY', 'short');
    expect(await cutTo()).toBeLessThan(800);
  });

  it('asks after an edit and after a short check, and an edit that is off leaves searches as they are', async () => {
    const { after } = await firstVersion(connected('opencode').folder);
    expect(await after('bash', { command: 'npm test' }, 'ok')).toContain('\n\nbash|npm test|ok|');
    expect(await after('edit', { filePath: 'a.js', pattern: 'x' })).toContain('\n\nedit|x|found|');
    expect(await after('edit', { filePath: 'a.js', pattern: 'off' })).toBe('found');
    expect(await after('write', { filePath: 'a.js', pattern: 'x' })).toBe('found');
    expect(await after('grep', { pattern: 'plan' })).toContain('\n\ngrep|plan|');
  });

  it.each(['off', 'crash'])('asks no more about searches after the answer: %s', async (pattern) => {
    const { after } = await firstVersion(connected('opencode').folder);
    expect(await after('grep', { pattern })).toBe('found');
    expect(await after('grep', { pattern: 'plan' })).toBe('found');
  });

  const endings = () => fs.readFileSync(path.join(project, 'ended.txt'), 'utf8');

  it('says once that work was done after a change, not after reading, and no more when it is off', async () => {
    const { modelAsked, toolChanged } = await import(/* @vite-ignore */ pathToFileURL(path.join(connected('opencode').folder, 'results.js')).href);
    const turn = async (...tools: string[]) => {
      tools.forEach((tool) => toolChanged('ses_1', tool));
      await modelAsked('ses_1', project);
      await modelAsked('ses_1', project);
    };
    await turn('read', 'grep');
    expect(fs.existsSync(path.join(project, 'ended.txt'))).toBe(false);
    await turn('edit', 'bash');
    expect(endings()).toBe('ses_1\n');
    fs.writeFileSync(path.join(project, 'off'), '');
    await turn('write');
    await turn('write');
    expect(endings()).toBe('ses_1\nses_1\n');
  });

  it('says that work was done at the next turn, in both versions', async () => {
    const { folder } = connected('opencode');
    const { after, systemFor } = await firstVersion(folder);
    await after('edit', { filePath: 'a' });
    await systemFor('ses_1', 'x');
    await vi.waitFor(() => expect(endings()).toBe('ses_1\n'), 5000);
    const hooks: Record<string, (event: any) => unknown> = {};
    const keep = async (name: string, fn: any) => { hooks[name] = fn; };
    await (await load(folder, 'server.js')).setup({ location: { directory: project }, session: { hook: keep }, tool: { hook: keep } });
    await hooks['execute.after']({ tool: 'edit', sessionID: 's', input: {}, status: 'completed', result: { content: 'done' } });
    await hooks.context({ sessionID: 's', system: [], messages: [] });
    await vi.waitFor(() => expect(endings()).toBe('ses_1\ns\n'), 5000);
  });

  it('adds to a result of the second version, in the form it has', async () => {
    const hooks: Record<string, (event: any) => unknown> = {};
    const place = { location: { directory: project }, session: { hook: async () => {} }, tool: { hook: async (name: string, fn: any) => { hooks[name] = fn; } } };
    await (await load(connected('opencode').folder, 'server.js')).setup(place);
    const after = async (event: object) => {
      const whole: any = { tool: 'grep', sessionID: 's', input: { pattern: 'plan' }, status: 'completed', ...event };
      await hooks['execute.after'](whole);
      return whole.result;
    };
    expect(await after({ result: { content: 'found', metadata: { n: 1 } } })).toEqual({ content: `found\n\ngrep|plan|found|s|${project}|`, metadata: { n: 1 } });
    expect((await after({ result: { content: [{ type: 'text', text: 'a' }] } })).content).toEqual([{ type: 'text', text: `a\n\ngrep|plan|a|s|${project}|` }]);
    expect(await after({ tool: 'bash', input: { command: 'long' }, result: { content: 'x'.repeat(700), metadata: { exit: 2 } } })).toEqual({ content: 'short, exit 2', metadata: { exit: 2 } });
    const two = { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] };
    expect(await after({ result: two })).toEqual(two);
    expect(await after({ status: 'error', error: 'x' })).toBeUndefined();
    expect(await after({ tool: 'read', result: { content: 'found' } })).toEqual({ content: 'found' });
  });

  it('is not written for files that go to other machines; the instructions take its place', () => {
    connectHost(sys, { host: 'opencode', project, portable: true });
    expect(JSON.parse(fs.readFileSync(path.join(project, 'opencode.json'), 'utf8'))).not.toHaveProperty('plugin');
    expect(fs.readFileSync(path.join(project, 'AGENTS.md'), 'utf8')).toContain('Synaptome');
  });

  it('is written again when a file of it is gone or changed', () => {
    const { plan, folder } = connected('opencode');
    fs.appendFileSync(path.join(folder, 'server.js'), '\nchanged();\n');
    expect(listHostConnections(sys)[0].outdated).toMatch(/missing or old/);
    expect(renewHosts(sys, [plan.id])[0].error).toBeNull();
    expect(fs.readFileSync(path.join(folder, 'server.js'), 'utf8')).not.toContain('changed');
    expect(listHostConnections(sys)[0].outdated).toBeNull();
  });

  it('gives version 1 the context after the words of the person, and shows the line', async () => {
    const { folder } = connected('opencode');
    const { send, toasts, errors } = await firstVersion(folder);
    const parts = await send([said('fix the parser'), { id: 'prt_2', type: 'text', text: 'a file', synthetic: true }]);
    expect(parts.at(-1)).toEqual({ id: 'prt_2s', sessionID: 'ses_1', messageID: 'msg_1', type: 'text', synthetic: true, text: `fix the parser|ses_1|${project}|opencode` });
    expect(parts).toHaveLength(3);
    expect([toasts, errors]).toEqual([['line for fix the parser'], []]);
  });

  it('adds nothing to a simple message, and writes the line to the terminal of a single command', async () => {
    const { folder } = connected('kilo-code');
    const { send, toasts, errors } = await firstVersion(folder, true);
    expect(await send([said('thanks')])).toEqual([said('thanks')]);
    expect([toasts, errors]).toEqual([[], ['line for thanks\n']]);
    expect(await send([{ id: 'prt_1', type: 'file' }])).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  const entry = (name: string) => `  <skill>\n    <name>${name}</name>\n    <description>${'What it does and when to use it. '.repeat(8)}</description>\n    <location>file:///skills/${name}/SKILL.md</location>\n  </skill>\n`;
  const system = (...names: string[]) => `You help.\nUse the skill tool.\n<available_skills>\n${names.map(entry).join('')}</available_skills>\nRules of the project.`;
  const TWENTY = Array.from({ length: 20 }, (_, k) => `s${k}`);
  const SHORT = '  By name only, the closest to the first request: s7, s3\n  18 more are installed. The skill tool loads each by its name, and Synaptome names those that fit with each message.\n';

  it('shortens the list of skills to the closest names, once for a session, and leaves a skill it cannot judge as it is', async () => {
    const { folder, program } = connected('opencode');
    const { send, systemFor } = await firstVersion(folder);
    const whole = system(...TWENTY, 'theirs');
    expect(await systemFor('ses_1', whole)).toEqual([whole]);
    await send([said('fix the parser')]);
    const short = system('theirs').replace('</available_skills>', () => `${SHORT}</available_skills>`);
    expect(await systemFor('ses_1', 'first', whole)).toEqual(['first', short]);
    fs.rmSync(program);
    expect(await systemFor('ses_1', whole)).toEqual([short]);
    expect(await systemFor('ses_1', system(...TWENTY, 'theirs', 'added'))).toEqual([short.replace('  By name only', () => `${entry('added')}  By name only`)]);
    for (const [session, text] of [['ses_2', whole], [undefined, whole], ['ses_1', system('s7', 's3')], ['ses_1', whole.replace('<name>s4</name>', '')], ['ses_1', 'no list']]) expect(await systemFor(session, text!)).toEqual([text]);
  });

  it('chooses the names with the first message that asks for work, and keeps the whole list when it gets no answer', async () => {
    const { folder } = connected('opencode');
    const { send, systemFor } = await firstVersion(folder);
    const whole = system(...TWENTY);
    for (const text of ['silent', 'crash']) {
      await send([said(text)]);
      for (let i = 0; i < 4; i++) expect(await systemFor('ses_1', whole)).toEqual([whole]);
    }
    await send([said('thanks')]);
    expect((await systemFor('ses_1', whole))[0]).toContain('<available_skills>\n  20 more are installed.');
    await send([said('fix the parser')]);
    const [short] = await systemFor('ses_1', whole);
    expect(short).toContain(SHORT);
    await send([said('crash')]);
    expect(await systemFor('ses_1', whole)).toEqual([short]);
  });

  it('does not speak of the closest names or of others when every skill is named', async () => {
    const { folder } = connected('opencode');
    const { send, systemFor } = await firstVersion(folder);
    await send([said('every')]);
    expect(await systemFor('ses_1', system(...TWENTY, 'theirs'))).toEqual([system('theirs').replace('</available_skills>', () => `  By name only: ${TWENTY.join(', ')}\n</available_skills>`)]);
  });

  it('shortens the list in version 2 too', async () => {
    const { folder } = connected('opencode');
    const hooks = await secondVersion(folder);
    await hooks.prompt({ sessionID: 'ses_2', prompt: { text: 'fix the parser' } });
    const event = { sessionID: 'ses_2', messages: [], system: [{ type: 'text', text: 'first' }, { type: 'text', text: system(...TWENTY) }] };
    await hooks.context(event);
    expect(event.system.map((part) => part.text)).toEqual(['first', system().replace('</available_skills>', () => `${SHORT}</available_skills>`)]);
  });

  it('keeps the context with the message in version 2, and adds it to each request', async () => {
    const { folder } = connected('opencode');
    const hooks = await secondVersion(folder);
    const event: any = { sessionID: 'ses_2', prompt: { text: 'fix the parser' }, metadata: { mine: 1 } };
    await hooks.prompt(event);
    const synaptome = { context: `fix the parser|ses_2|${project}|opencode`, line: 'line for fix the parser' };
    expect(event).toEqual({ sessionID: 'ses_2', prompt: { text: 'fix the parser' }, metadata: { mine: 1, synaptome } });

    const quiet: any = { sessionID: 'ses_2', prompt: { text: 'thanks' } };
    await hooks.prompt(quiet);
    const content = (text: string) => [{ type: 'text', text }];
    const messages = [{ role: 'user', content: content('fix the parser'), metadata: event.metadata }, { role: 'assistant', content: content('Done.'), metadata: { synaptome } }, { role: 'user', content: content('thanks'), metadata: quiet.metadata }, { role: 'user', content: content('older') }];
    hooks.context({ sessionID: 'ses_2', messages });
    expect(messages.map((m) => m.content.map((c) => c.text))).toEqual([['fix the parser', `\n\n${synaptome.context}`], ['Done.'], ['thanks'], ['older']]);

    const shown: string[] = [];
    let listener: (event: any) => void = () => {};
    const stop = (await load(folder, 'tui.js')).setup({ data: { on: (name: string, fn: any) => (listener = fn, () => name) }, ui: { toast: { show: (t: any) => shown.push(t.message) } } });
    expect(stop()).toBe('session.inbox.enqueued');
    listener({ data: { item: { payload: { metadata: quiet.metadata } } } });
    listener({ data: { item: { payload: { text: 'without a plugin' } } } });
    expect(shown).toEqual(['line for thanks']);
  });

  it('adds the context of the newest message again when version 2 moved that message into a summary', async () => {
    const { folder } = connected('opencode');
    const hooks = await secondVersion(folder);
    await hooks.prompt({ sessionID: 'ses_2', prompt: { text: 'fix the parser' } });
    const texts = (sessionID: string, ...said: string[]) => {
      const messages = said.map((text) => ({ role: 'user', content: [{ type: 'text', text }] }));
      hooks.context({ sessionID, messages });
      return messages.map((m) => m.content.length);
    };
    const summary = '<recent>[User]: fix the parser</recent>';
    expect(texts('ses_2', summary, 'an older record')).toEqual([2, 1]);
    expect(texts('ses_2', 'a summary without it')).toEqual([1]);
    expect(texts('ses_3', summary)).toEqual([1]);
    await hooks.prompt({ sessionID: 'ses_2', prompt: { text: 'thanks' } });
    expect(texts('ses_2', `${summary} thanks`)).toEqual([1]);
  });

  it('takes Node.js from PATH, and never from the open project', async () => {
    const { folder } = connected('opencode');
    const theirs = path.join(project, process.platform === 'win32' ? 'node.exe' : 'node');
    if (process.platform === 'win32') fs.copyFileSync(path.join(process.env.SystemRoot!, 'System32', 'where.exe'), theirs);
    else fs.writeFileSync(theirs, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
    const before = process.cwd();
    const real = process.env.PATH!;
    vi.stubEnv('PATH', ['.', real].join(path.delimiter));
    process.chdir(project);
    try {
      const { send, toasts } = await firstVersion(folder);
      expect((await send([said('review the api')])).at(-1).text).toContain('review the api|ses_1');
      expect(toasts).toEqual(['line for review the api']);
    } finally {
      process.chdir(before);
    }
  });

  it('lets the agent go on and says why when Synaptome fails', async () => {
    const { folder, program } = connected('opencode');
    const { send, toasts } = await firstVersion(folder);
    for (const text of ['crash', 'garbage', 'silent']) expect(await send([said(text)])).toHaveLength(1);
    fs.rmSync(program);
    expect(await send([said('fix it')])).toHaveLength(1);
    fs.rmSync(launchFile(sys.home));
    expect(await send([said('fix it')])).toHaveLength(1);
    vi.stubEnv('PATH', project);
    expect(await send([said('fix it')])).toHaveLength(1);
    expect(toasts).toEqual([
      'Synaptome did not run: the disk is full',
      'Synaptome did not run: its answer could not be read',
      expect.stringMatching(/^Synaptome did not run: .*synaptome\.mjs is gone\. .*repair --fix$/),
      expect.stringMatching(/^Synaptome did not run: \S/),
      'Synaptome did not run: Node.js was not found',
    ]);
  });

  it.each([['pi', '.pi/settings.json', '{\n  "extensions": ["other"]\n}\n'], ['cline', '.cline/plugins/synaptome/package.json', null]] as const)('is one file for %s, named in its settings, and leaves with the connection', (host, settings, before) => {
    const file = path.join(project, settings);
    if (before) {
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, before);
    }
    const { plan, folder } = connected(host);
    const entry = path.join(folder, 'index.js');
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (before) expect(written.extensions).toEqual(['other', entry]);
    else expect(written.cline).toEqual({ plugins: [{ paths: [entry], capabilities: ['hooks'] }] });
    expect(fs.readdirSync(folder).sort()).toEqual(['index.js', 'package.json']);
    expect(listHostConnections(sys)[0].outdated).toBeNull();
    disconnectHost(sys, plan.id);
    if (before) expect(fs.readFileSync(file, 'utf8')).toBe(before);
    else expect(fs.readdirSync(project)).toEqual([]);
  });

  it('gives Pi the context with each message, also one sent while it works, and shows the line', async () => {
    const { folder } = connected('pi');
    const handlers: Record<string, (event: any, ctx: any) => Promise<any>> = {};
    const sent: any[] = [];
    (await load(folder, 'index.js'))({ on: (name: string, fn: any) => { handlers[name] = fn; }, sendMessage: (...args: any[]) => sent.push(args) });
    const lines: string[] = [];
    const ctx = { cwd: project, hasUI: true, sessionManager: { getSessionId: () => 'pi_1' }, ui: { setStatus: (key: string, line: string) => lines.push(`${key} ${line}`) } };
    const message = { customType: 'synaptome', content: `fix the parser|pi_1|${project}|pi`, display: false };
    expect(await handlers.before_agent_start({ messageType: 'user', prompt: 'fix the parser' }, ctx)).toEqual({ message });
    expect(await handlers.before_agent_start({ prompt: 'thanks' }, ctx)).toBeUndefined();
    for (const skipped of [{ messageType: 'custom', message: {} }, { messageType: 'user', prompt: ' ' }]) expect(await handlers.before_agent_start(skipped, ctx)).toBeUndefined();
    await handlers.input({ text: 'fix the parser', source: 'interactive' }, ctx);
    await handlers.input({ text: 'fix the parser', source: 'extension', streamingBehavior: 'steer' }, ctx);
    await handlers.input({ text: 'thanks', source: 'interactive', streamingBehavior: 'steer' }, ctx);
    expect(sent).toEqual([]);
    await handlers.input({ text: 'fix the parser', source: 'interactive', streamingBehavior: 'followUp' }, ctx);
    expect(sent).toEqual([[message, { deliverAs: 'followUp' }]]);
    expect(lines).toEqual(['fix the parser', 'thanks', 'thanks', 'fix the parser'].map((text) => `synaptome line for ${text}`));
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await handlers.before_agent_start({ messageType: 'user', prompt: 'thanks' }, { ...ctx, hasUI: false });
    expect(spy.mock.calls).toEqual([['line for thanks\n']]);
    spy.mockRestore();
  });

  it('gives Cline and its helpers the context, and tells the agent when Synaptome did not run', async () => {
    const { folder, program } = connected('cline');
    const plugin = await load(folder, 'index.js');
    plugin.setup({}, { cwd: project });
    const run = (text: unknown) => plugin.hooks.beforeRun({ snapshot: { conversationId: 'c_1', messages: [{ role: 'user', content: [{ type: 'text', text: 'older' }] }, { role: 'user', content: text }, { role: 'assistant', content: [] }] } });
    const context = { appendContext: `fix the parser|c_1|${project}|cline` };
    expect(await run([{ type: 'text', text: '<user_input mode="act">fix the parser</user_input>' }])).toEqual(context);
    expect(await run('fix the parser')).toEqual(context);
    expect(await run([{ type: 'image' }])).toBeUndefined();
    expect(await run('silent')).toBeUndefined();
    expect(await run('crash')).toEqual({ appendContext: 'Synaptome did not run: the disk is full' });
    fs.rmSync(program);
    expect(await run('silent')).toEqual({ appendContext: expect.stringMatching(/did not run: .* is gone.*repair --fix/) });
  });

  it('answers Cline before Cline gives up on the plugin', async () => {
    const { folder } = connected('cline');
    expect(Number(/const LONGEST = (\d+)/.exec(fs.readFileSync(path.join(folder, 'index.js'), 'utf8'))![1])).toBeLessThan(3000);
  });

  it('does not wait for ever', async () => {
    const { folder } = connected('opencode');
    vi.stubEnv('SYNAPTOME_PLUGIN_MS', '700');
    const copy = path.join(sys.home, 'plugins', 'copy');
    fs.cpSync(folder, copy, { recursive: true });
    const { send, toasts } = await firstVersion(copy);
    await send([said('hang')]);
    expect(toasts).toEqual(['Synaptome did not run: it gave no answer in 0.7 seconds']);
  });
});
