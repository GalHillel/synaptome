import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cases, skills } from '../../../scripts/proof/tool-cases.ts';
import { ARMS, type Choice, type Request, capture, checkCaptured, choose, compare, requestFor, wrongWith } from '../../../scripts/proof/tool-choice.ts';

let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-choice-')); });
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

const text = { type: 'string' };
const tools: Request['tools'] = [
  { type: 'function', function: { name: 'read', description: 'Reads a file. '.repeat(10), parameters: { type: 'object', properties: { filePath: text, offset: { type: 'integer' }, limit: { type: 'integer' } }, required: ['filePath'] } } },
  { type: 'function', function: { name: 'edit', description: 'Edits a file.', parameters: { type: 'object', properties: { filePath: text, oldString: text, newString: text, replaceAll: { type: 'boolean' } }, required: ['filePath', 'oldString', 'newString'] } } },
];
const one = (id: string) => cases.find((c) => c.id === id)!;
const call = (name: string, input: unknown) => [{ function: { name, arguments: typeof input === 'string' ? input : JSON.stringify(input) } }];

describe('the requests that show which tool the model chooses', () => {
  it('are at least a hundred, each with a name of its own and expectations that can be read', () => {
    expect(cases.length).toBeGreaterThanOrEqual(100);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    expect(new Set(cases.map((c) => c.request)).size).toBe(cases.length);
    for (const c of cases) for (const want of [...Object.values(c.wants), ...Object.values(c.never ?? {})]) expect(() => new RegExp(want), c.id).not.toThrow();
    for (const [name, file] of Object.entries(skills)) expect(file).toContain(`name: ${name}\n`);
  });

  it('count only the right tool with valid arguments that say what was asked', () => {
    const part = one('read-3');
    const good = { filePath: '/work/src/server.ts', offset: 200, limit: 61 };
    expect(wrongWith(part, tools, call('read', good))).toBeUndefined();
    expect(wrongWith(part, tools, [])).toBe('no tool was called');
    expect(wrongWith(part, tools, call('edit', good))).toBe('edit was called');
    expect(wrongWith(part, tools, call('read', '{"filePath":'))).toBe('the arguments are not JSON');
    expect(wrongWith(part, tools, call('read', { ...good, offset: '200' }))).toMatch(/^the arguments are not valid/);
    expect(wrongWith(part, tools, call('read', { ...good, offset: 1 }))).toBe('offset is not as asked');
  });

  it('count an edit that takes the line numbers for text as wrong', () => {
    const fix = one('edit-1');
    const good = { filePath: '/work/src/limit.js', oldString: 'export const limit = 20;', newString: 'export const limit = 50;' };
    expect(wrongWith(fix, tools, call('edit', good))).toBeUndefined();
    expect(wrongWith(fix, tools, call('edit', { ...good, oldString: '1: export const limit = 20;' }))).toBe('oldString holds what it must not');
  });

  it('take the instructions and the tools of the agent, and put the earlier steps before the choice', () => {
    const captured: Request = { model: 'm', stream: true, stream_options: {}, tools, messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'other' }] };
    const r = requestFor(captured, one('edit-1'), 3);
    expect(r).toMatchObject({ model: 'm', stream: false, seed: 3, tools });
    expect(r.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(r.messages[3].content).toContain('1: export const limit = 20;');
    expect(JSON.stringify(r)).not.toContain('other');
  });
});

describe('the recorded sessions', () => {
  const list = (names: string[]) => `Skills: ${names.join(' ')}`;
  const save = (change: Partial<Record<'whole' | 'short' | 'names' | 'whole-last', Partial<Request>>> = {}) => {
    const base = { messages: [{ role: 'system', content: 'S' }], tools };
    const short = tools.map((t) => ({ ...t, function: { ...t.function, description: 'Short.' } }));
    const files = {
      whole: base, short: { ...base, tools: short }, names: { messages: [{ role: 'system', content: list(['helper-0007', 'helper-0042']) }], tools: short },
      'whole-last': { ...base, messages: ['/work/found.txt', 'found.txt: needle'].map((content) => ({ role: 'tool', content })) },
    };
    fs.mkdirSync(path.join(folder, 'captured'), { recursive: true });
    for (const [name, r] of Object.entries(files)) fs.writeFileSync(path.join(folder, 'captured', `${name}.json`), JSON.stringify({ ...r, ...change[name as keyof typeof files] }));
    return checkCaptured(folder).problems;
  };

  it('are accepted only when the search works and nothing but the texts differs', () => {
    expect(save()).toEqual([]);
    expect(save({ 'whole-last': { messages: [{ role: 'tool', content: 'execution failed' }] } })).toEqual(['the search of the agent does not work: execution failed']);
    expect(save({ short: { tools: tools.map((t) => ({ ...t, function: { ...t.function, name: `${t.function.name}2`, description: 'Short.' } })) } })).toEqual(['the names or the parameters of the tools differ']);
    expect(save({ short: { messages: [{ role: 'system', content: 'T' }] } })).toEqual(['the instructions differ between the arms']);
    expect(save({ short: { tools } })).toEqual(['the descriptions are not a fifth shorter']);
    expect(save({ names: { messages: [{ role: 'system', content: list(['helper-0007', 'helper-0042', 'helper-0100']) }] } })).toEqual(['the list of skills was not shortened']);
  });

  it('come from the agent with Synaptome connected, once with the whole texts and once with the short ones', async () => {
    const agent = `const {options}=JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).provider.local;
      const tools=${JSON.stringify(tools)};if(process.env.SYNAPTOME_TOOL_TEXT!=='whole')tools[0].function.description='Short.';
      const send=(body)=>fetch(options.baseURL+'/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'m',...body})}).then((r)=>r.json());
      send({messages:[{role:'user',content:'a title'}]}).then(()=>send({messages:[{role:'system',content:'S'},{role:'user',content:process.argv.at(-1)}],tools}));`;
    const program = path.resolve('apps/cli/bin/synaptome.mjs');
    await capture({ program, folder, model: 'm', command: [process.execPath, '-e', agent] });
    const [whole, short] = ARMS.map((arm) => JSON.parse(fs.readFileSync(path.join(folder, 'captured', `${arm}.json`), 'utf8')) as Request);
    expect([whole, short].map((r) => r.tools[0].function.description)).toEqual([tools[0].function.description, 'Short.']);
    expect(whole.messages[1].content).toBe('Search now');
    expect(fs.existsSync(path.join(folder, 'capture-whole', 'account', '.config', 'opencode', 'skills', 'trip-report', 'SKILL.md'))).toBe(true);
    expect(fs.readdirSync(path.join(folder, 'capture-names', 'account', '.config', 'opencode', 'skills'))).toHaveLength(200);
    fs.rmSync(path.join(folder, 'capture-whole'), { recursive: true });
    await expect(capture({ program, folder, model: 'm', command: [process.execPath, '-e', ''] })).rejects.toThrow('no request with tools in the session whole');
  }, 90_000);
});

describe('the choices of the model', () => {
  const PARTS = 40;
  let server: http.Server;
  let asked: Request[];
  beforeEach(async () => {
    asked = [];
    server = http.createServer(async (req, res) => {
      let body = '';
      for await (const part of req) body += part;
      asked.push(JSON.parse(body));
      if (asked.length === 5) return res.writeHead(500).end('out of memory');
      res.end(JSON.stringify({ choices: [{ message: { tool_calls: call('read', { filePath: '/work/README.md' }) } }], usage: { prompt_tokens: 9, completion_tokens: 2 } }));
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    fs.mkdirSync(path.join(folder, 'captured'));
    for (const arm of ARMS) fs.writeFileSync(path.join(folder, 'captured', `${arm}.json`), JSON.stringify({ model: arm, messages: [{ role: 'system', content: 'S' }], tools }));
  });
  afterEach(() => new Promise((resolve) => { server.close(resolve); }));

  it('are asked three times with each text, kept one by one, and go on after an error where they stopped', async () => {
    const ask = () => choose({ server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, folder, part: 0, parts: PARTS });
    await expect(ask()).rejects.toThrow('the model server answered 500: out of memory');
    const mine = cases.filter((_, i) => i % PARTS === 0);
    const done = await ask();
    expect(done).toHaveLength(mine.length * 6);
    expect(asked).toHaveLength(mine.length * 6 + 1);
    expect(done[0]).toEqual({ id: 'read-1', arm: 'whole', repeat: 1, right: true, called: 'read', arguments: '{"filePath":"/work/README.md"}', input: 9, output: 2 });
    expect(new Set(asked.map((r) => r.seed))).toEqual(new Set([1, 2, 3]));
  });

  it('count an answer the model server cannot read as a wrong choice, and go on', async () => {
    const strict = http.createServer((request, reply) => {
      request.resume().on('end', () => reply.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"code":500,"message":"The model produced output that does not match the expected peg-native format"}}'));
    });
    await new Promise<void>((resolve) => { strict.listen(0, '127.0.0.1', resolve); });
    try {
      const done = await choose({ server: `http://127.0.0.1:${(strict.address() as AddressInfo).port}`, folder, part: 0, parts: PARTS });
      expect(done).toHaveLength(cases.filter((_, i) => i % PARTS === 0).length * 6);
      expect(new Set(done.map((x) => `${x.right} ${x.why} ${x.called}`))).toEqual(new Set(['false the answer of the model could not be read null']));
    } finally {
      await new Promise((resolve) => { strict.close(resolve); });
    }
  });

  it('pass when the short texts lose one point at most, and are refused when one is missing', () => {
    const all = (wrong: string[]): Choice[] => ARMS.flatMap((arm) => cases.flatMap((c) => [1, 2, 3].map((repeat) => ({ id: c.id, arm, repeat, right: !(arm === 'short' && wrong.includes(`${c.id} ${repeat}`)), called: c.tool, input: 1, output: 1 }))));
    expect(compare(all([]))).toMatchObject({ requests: cases.length, repeats: 3, whole: 100, short: 100, points: 0, pass: true, byTool: { edit: ['42/42', '42/42'] } });
    expect(compare(all(['edit-1 1', 'edit-1 2', 'read-1 1']))).toMatchObject({ pass: true });
    const lost = compare(all(['edit-1 1', 'edit-1 2', 'read-1 1', 'read-2 1']));
    expect(lost).toMatchObject({ pass: false, byTool: { edit: ['42/42', '40/42'], read: ['48/48', '46/48'] } });
    expect(lost.interval[0]).toBeLessThan(lost.points);
    expect(lost.interval[1]).toBeGreaterThan(lost.points);
    expect(() => compare(all([]).slice(1))).toThrow('1 choices are missing, the first is read-1 1');
  });
});

it('starts no agent on the computer of a person', () => {
  const r = spawnSync(process.execPath, [path.resolve('scripts/proof/tool-choice.ts'), 'capture', '--folder', folder], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', PROOF_CONTAINER: '' } });
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain('throw-away machine');
});
