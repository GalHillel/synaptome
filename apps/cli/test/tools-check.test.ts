import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { sessionFolder } from '../../../scripts/proof/folders';
import { runTasks } from '../../../scripts/proof/run';
import { checkTools, sentAnyway, toolProblems } from '../../../scripts/proof/tools-check';

const AGENT = `
const fs = require('fs');
const [broken, prompt] = process.argv.slice(-2);
const { provider } = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const messages = [{ role: 'user', content: prompt }];
const ask = (list) => fetch(provider.local.options.baseURL + '/chat/completions', { method: 'POST', body: JSON.stringify({ messages: list }) }).then((r) => r.json()).then((r) => r.choices[0].message);
const own = (file) => file.replace('/work/', '');
const tools = {
  read: (a) => fs.readFileSync(own(a.filePath), 'utf8'),
  glob: () => 'notes/first.txt',
  grep: () => 'notes/first.txt:1',
  bash: () => 'seven copper lamps\\n42\\n54\\n',
  skill: (a) => 'the text of ' + a.name,
  edit: (a) => { fs.writeFileSync(own(a.filePath), fs.readFileSync(own(a.filePath), 'utf8').replace(a.oldString, a.newString)); return 'done'; },
  write: (a) => { fs.writeFileSync(own(a.filePath), a.content); return 'done'; },
};
(async () => {
  await ask([{ role: 'system', content: 'Write a title.' }, ...messages]);
  for (let said = await ask(messages); said.tool_calls; said = await ask(messages)) {
    messages.push(said);
    for (const call of said.tool_calls) {
      const { name } = call.function;
      const state = name === broken ? { status: 'error', error: 'ripgrep execution failed' } : { status: 'completed', output: tools[name](JSON.parse(call.function.arguments)) };
      console.log(JSON.stringify({ type: 'tool_use', part: { type: 'tool', tool: name, state } }));
      messages.push({ role: 'tool', tool_call_id: call.id, content: state.output ?? state.error });
    }
  }
})();`;

let folder = '';
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-check-')); });
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));
const check = (broken: string) => checkTools({ folder, model: 'm', context: 65536, minutes: 1, arm: 'plain', command: [process.execPath, '-e', AGENT, broken] }, runTasks);

describe('the check of the agent tools before a measurement', () => {
  it('passes when every tool gives its answer, and keeps its session out of the results', async () => {
    await check('none');
    expect(fs.readdirSync(folder)).toEqual(['tools-check']);
  });

  it('stops the measurement and names each tool that fails', async () => {
    await expect(check('grep')).rejects.toThrow(/nothing was measured:\ngrep: ripgrep execution failed$/);
  });

  it('stops when a tool says it worked and the files are not as it should leave them', async () => {
    await expect(check('edit')).rejects.toThrow(/edit: ripgrep execution failed\nfinished: Error: the files are not as the tools should leave them/);
  });

  it('is done by the command that starts a measurement, which ends with the reason', () => {
    const kept = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'));
    const r = spawnSync(process.execPath, [path.resolve('scripts/proof/run.ts'), '--folder', path.join(folder, 'results'), '--model', 'm'], { encoding: 'utf8', env: { ...kept, PATH: folder, GITHUB_ACTIONS: 'true' } });
    expect(r.stderr.replaceAll('\r\n', '\n')).toMatch(/nothing was measured:\nread: was not used\n[^]*spawn opencode ENOENT/);
    expect(r.status).toBe(1);
  });

  it('finds helper tools that were sent although the arm leaves them out', () => {
    const request = (name: string, ...tools: string[]) => fs.writeFileSync(path.join(folder, name), JSON.stringify({ tools: tools.map((tool) => ({ function: { name: tool } })) }));
    request('001.body');
    expect(sentAnyway(folder)).toEqual(['no request with tools was kept, so nothing shows which tools were sent']);
    request('002.body', 'bash', 'skill');
    expect(sentAnyway(folder)).toEqual([]);
    request('003.body', 'bash', 'todowrite', 'task');
    expect(sentAnyway(folder)).toEqual(['task: was sent to the model', 'todowrite: was sent to the model']);
  });

  it('stops a measurement without helper tools when the agent sends them', async () => {
    const synaptome = { program: 'none', settings: ['SYNAPTOME_TOOLS=used'] };
    const run = async (o: any) => {
      const at = path.join(o.folder, 'tools-plain');
      fs.mkdirSync(path.join(at, 'requests'), { recursive: true });
      fs.writeFileSync(path.join(at, 'agent.log'), '');
      fs.writeFileSync(path.join(at, 'requests', '001.body'), JSON.stringify({ tools: [{ function: { name: 'task' } }] }));
      return [{ solved: true }] as any;
    };
    const options = { folder, model: 'm', context: 65536, minutes: 1, arm: 'plain' };
    await expect(checkTools({ ...options, synaptome }, run)).rejects.toThrow(/task: was sent to the model/);
    await expect(checkTools(options, run)).rejects.not.toThrow(/was sent to the model/);
  });

  const logged = (o: any, bash: string) => {
    const at = path.join(o.folder, sessionFolder('tools', o.arm, o.round));
    const outputs = { read: 'seven copper lamps', glob: 'first.txt', grep: 'first.txt', bash, skill: 'helper-0000', edit: '', write: '' };
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'agent.log'), Object.entries(outputs).map(([tool, output]) => JSON.stringify({ part: { type: 'tool', tool, state: { status: 'completed', output } } })).join('\n'));
    return [{ solved: true }] as any;
  };
  const withSynaptome = (settings: string[]) => ({ folder, model: 'm', context: 65536, minutes: 1, arm: 'tools', synaptome: { program: 'none', settings } });

  it('works a second time in a new project with what Synaptome learned in the first', async () => {
    const seeds: unknown[] = [];
    await checkTools(withSynaptome([]), async (o: any) => { seeds.push(o.synaptome.seed); return logged(o, '42\n54'); });
    expect(seeds).toEqual([undefined, path.join(folder, 'tools-check', 'tools-tools', 'synaptome')]);
  });

  it('stops when the process that should stay with the agent is not running there', async () => {
    const stays = withSynaptome(['SYNAPTOME_PLUGIN_STAYS=on']);
    await expect(checkTools(stays, async (o) => logged(o, '42\n54'))).rejects.toThrow(/bash: unexpected answer/);
    await checkTools(stays, async (o) => logged(o, '42\n54\nhook stay'));
  });

  it('names a tool that was not used and one that answered something else', () => {
    const line = (tool: string, output: string) => JSON.stringify({ part: { type: 'tool', tool, state: { status: 'completed', output } } });
    const problems = toolProblems(['a warning', line('read', 'empty'), line('glob', 'first.txt'), line('edit', '')].join('\n'));
    expect(problems.map((p) => p.split(':')[0])).toEqual(['read', 'grep', 'bash', 'skill', 'write']);
    expect(problems[0]).toBe('read: unexpected answer: empty');
    expect(problems[1]).toBe('grep: was not used');
  });
});
