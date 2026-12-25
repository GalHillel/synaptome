#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { type AnswerRule, startMockModel } from './mock-model.ts';
import { type Container, runTasks } from './run.ts';
import { type ToolCase, cases, skills } from './tool-cases.ts';

interface Tool { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface Request { messages: { role: string; content: string }[]; tools: Tool[]; [setting: string]: unknown }
interface Call { function: { name: string; arguments: string } }
export interface Choice { id: string; arm: string; repeat: number; right: boolean; why?: string; called: string | null; arguments?: string; input: number | null; output: number | null }

export const ARMS = ['whole', 'short'] as const;
const REPEATS = 3;
const SEARCHES: AnswerRule[] = [
  { when: 'Search now', times: 4, tools: [{ name: 'glob', arguments: { pattern: '**/*.txt', path: '/work' } }, { name: 'grep', arguments: { pattern: 'needle', path: '/work' } }] },
];
const LISTED = 200;
const NAMED = ['helper-0007', 'helper-0042'];
const STUB = `import fs from 'node:fs';
const words = process.argv.slice(2);
let text = '';
for await (const part of process.stdin) text += part;
fs.appendFileSync('/work/asked.txt', words.join(' ') + '\\n');
console.log(words.includes('skill-list') ? JSON.stringify({ near: ${JSON.stringify(NAMED)}, whole: [] }) : '{}');
`;

export function wrongWith(c: ToolCase, tools: Tool[], calls: Call[]): string | undefined {
  const call = calls[0];
  if (!call) return 'no tool was called';
  if (call.function.name !== c.tool) return `${call.function.name} was called`;
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(call.function.arguments);
  } catch {
    return 'the arguments are not JSON';
  }
  const { parameters } = tools.find((tool) => tool.function.name === c.tool)!.function;
  const valid = z.fromJSONSchema(parameters as never).safeParse(input);
  if (!valid.success) return `the arguments are not valid: ${valid.error.issues[0].message}`;
  const text = (name: string) => (typeof input[name] === 'object' ? JSON.stringify(input[name]) : String(input[name] ?? ''));
  const missing = Object.entries(c.wants).find(([name, want]) => !new RegExp(want).test(text(name)));
  if (missing) return `${missing[0]} is not as asked`;
  const forbidden = Object.entries(c.never ?? {}).find(([name, never]) => new RegExp(never).test(text(name)));
  return forbidden && `${forbidden[0]} holds what it must not`;
}

export function requestFor(captured: Request, c: ToolCase, seed: number): Request {
  const before = (c.before ?? []).flatMap((step, i) => [
    { role: 'assistant', content: '', tool_calls: [{ id: `before-${i}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.input) } }] },
    { role: 'tool', tool_call_id: `before-${i}`, content: step.output },
  ]);
  return { ...captured, stream: false, stream_options: undefined, seed, messages: [...captured.messages.filter((m) => m.role === 'system'), { role: 'user', content: c.request }, ...before] };
}

function withTools(folder: string): Request[] {
  return fs.readdirSync(folder).filter((f) => f.endsWith('.body')).sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
    .map((f) => JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8')) as Request).filter((r) => r.tools?.length);
}

export async function capture(o: { program: string; folder: string; model: string; container?: Container; command?: string[] }): Promise<void> {
  const own = path.join(o.folder, 'skills');
  for (const [name, text] of Object.entries(skills)) {
    fs.mkdirSync(path.join(own, name), { recursive: true });
    fs.writeFileSync(path.join(own, name, 'SKILL.md'), text);
  }
  const mock = await startMockModel({ model: o.model, answers: SEARCHES });
  const files = { 'found.txt': 'needle\n', 'stub.mjs': STUB };
  const session = (arm: string, prompt: string, more: object) => runTasks({
    tasks: [{ id: 'capture', files, prompt, check: '' }], folder: o.folder, server: `http://127.0.0.1:${mock.port}`, model: o.model,
    context: 65536, minutes: 5, arm, crowd: 0, container: o.container, command: o.command, synaptome: { program: o.program }, ...more,
  });
  try {
    await session('whole', 'Search now', { skills: own, env: { SYNAPTOME_TOOL_TEXT: 'whole' } });
    await session('short', 'Search now', { skills: own });
    const start = `cp /work/stub.mjs /synaptome/launch.mjs && exec opencode run --format json --auto -m local/${o.model} "$0"`;
    await session('names', 'Compare the garden plans of two offices', { crowd: LISTED, command: o.command ?? ['sh', '-c', start] });
  } finally {
    await mock.close();
  }
  const kept = path.join(o.folder, 'captured');
  fs.mkdirSync(kept, { recursive: true });
  for (const arm of [...ARMS, 'names']) {
    const requests = withTools(path.join(o.folder, `capture-${arm}`, 'requests'));
    if (!requests.length) throw new Error(`the agent sent no request with tools in the session ${arm}`);
    fs.writeFileSync(path.join(kept, `${arm}.json`), JSON.stringify(requests[0]));
    fs.writeFileSync(path.join(kept, `${arm}-last.json`), JSON.stringify(requests.at(-1)));
  }
}

const system = (r: Request) => r.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
const descriptions = (r: Request) => r.tools.reduce((n, tool) => n + tool.function.description.length, 0);
const contract = (r: Request) => JSON.stringify(r.tools.map((tool) => [tool.function.name, tool.function.parameters]));

export function checkCaptured(folder: string) {
  const load = (name: string) => JSON.parse(fs.readFileSync(path.join(folder, 'captured', `${name}.json`), 'utf8')) as Request;
  const [whole, short, names] = ['whole', 'short', 'names'].map(load);
  const results = load('whole-last').messages.filter((m) => m.role === 'tool').map((m) => m.content);
  const problems = [
    ...(results.length === 2 && results.every((text) => text.includes('found.txt')) ? [] : [`the search of the agent does not work: ${results.join(' | ').slice(0, 300) || 'no result'}`]),
    ...(contract(whole) === contract(short) ? [] : ['the names or the parameters of the tools differ']),
    ...(system(whole) === system(short) ? [] : ['the instructions differ between the arms']),
    ...(descriptions(short) < descriptions(whole) * 0.8 ? [] : ['the descriptions are not a fifth shorter']),
    ...(NAMED.every((name) => system(names).includes(name)) && !system(names).includes('helper-0100') ? [] : ['the list of skills was not shortened']),
  ];
  return { characters: { whole: descriptions(whole), short: descriptions(short) }, list: { installed: LISTED, characters: system(names).length - system(short).length }, problems };
}

const UNREADABLE = /model produced output that does not match/i;

function answerTo(server: string, request: Request): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const sent = http.request(`${server}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' } }, (reply) => {
      let text = '';
      reply.setEncoding('utf8').on('data', (part) => { text += part; }).on('error', reject).on('end', () => resolve({ status: reply.statusCode!, text }));
    });
    sent.on('error', reject).end(JSON.stringify(request));
  });
}

export async function choose(o: { server: string; folder: string; part: number; parts: number }): Promise<Choice[]> {
  const log = path.join(o.folder, 'choices.jsonl');
  const done: Choice[] = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  const mine = cases.filter((_, i) => i % o.parts === o.part);
  for (const arm of o.part % 2 ? [...ARMS].reverse() : ARMS) {
    const captured = JSON.parse(fs.readFileSync(path.join(o.folder, 'captured', `${arm}.json`), 'utf8')) as Request;
    for (let repeat = 1; repeat <= REPEATS; repeat++) for (const c of mine) {
      if (done.some((x) => x.id === c.id && x.arm === arm && x.repeat === repeat)) continue;
      const { status, text } = await answerTo(o.server, requestFor(captured, c, repeat));
      const unreadable = status === 500 && UNREADABLE.test(text);
      if (status !== 200 && !unreadable) throw new Error(`the model server answered ${status}: ${text.slice(0, 300)}`);
      const { choices, usage } = (unreadable ? { choices: [{ message: {} }] } : JSON.parse(text)) as { choices: { message: { tool_calls?: Call[] } }[]; usage?: { prompt_tokens: number; completion_tokens: number } };
      const calls = choices[0].message.tool_calls ?? [];
      const why = unreadable ? 'the answer of the model could not be read' : wrongWith(c, captured.tools, calls);
      const choice: Choice = { id: c.id, arm, repeat, right: !why, why, called: calls[0]?.function.name ?? null, arguments: calls[0]?.function.arguments, input: usage?.prompt_tokens ?? null, output: usage?.completion_tokens ?? null };
      done.push(choice);
      fs.appendFileSync(log, `${JSON.stringify(choice)}\n`);
      process.stdout.write(`${arm} ${repeat} ${c.id}: ${why ?? 'right'}\n`);
    }
  }
  return done;
}

export function compare(choices: Choice[]) {
  const key = (x: Choice) => `${x.id} ${x.repeat}`;
  const [whole, short] = ARMS.map((arm) => new Map(choices.filter((x) => x.arm === arm).map((x) => [key(x), x])));
  const missing = cases.flatMap((c) => Array.from({ length: REPEATS }, (_, i) => `${c.id} ${i + 1}`)).filter((k) => !whole.has(k) || !short.has(k));
  if (missing.length) throw new Error(`${missing.length} choices are missing, the first is ${missing[0]}`);
  const share = (arm: Map<string, Choice>) => ([...arm.values()].filter((x) => x.right).length / arm.size) * 100;
  const byCase = cases.map((c) => [whole, short].map((arm) => [...arm.values()].filter((x) => x.id === c.id && x.right).length / REPEATS)).map(([a, b]) => b - a);
  const mean = byCase.reduce((n, x) => n + x, 0) / byCase.length;
  const error = Math.sqrt(byCase.reduce((n, x) => n + (x - mean) ** 2, 0) / (byCase.length - 1) / byCase.length);
  const byTool = Object.fromEntries([...new Set(cases.map((c) => c.tool))].map((tool) => [tool, [whole, short].map((arm) => `${[...arm.values()].filter((x) => x.right && x.id.startsWith(`${tool}-`)).length}/${[...arm.keys()].filter((k) => k.startsWith(`${tool}-`)).length}`)]));
  const points = share(short) - share(whole);
  return { requests: cases.length, repeats: REPEATS, whole: share(whole), short: share(short), points, interval: [mean - 1.96 * error, mean + 1.96 * error].map((x) => x * 100), byTool, pass: points >= -1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const option = (name: string, other?: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? other : process.argv[i + 1]; };
  const [step, folder] = [process.argv[2], option('folder')];
  if (!folder || !['capture', 'choose', 'compare'].includes(step)) throw new Error('usage: node scripts/proof/tool-choice.ts capture|choose|compare --folder <folder> [--program <synaptome.mjs> --image <image> --network <network> --address <address>] [--server <address> --part 0 --parts 10]');
  if (step === 'capture') {
    if (process.env.GITHUB_ACTIONS !== 'true' && process.env.PROOF_CONTAINER !== 'true') throw new Error('this starts an agent, so it runs only on a throw-away machine: a CI job, or a container started with PROOF_CONTAINER=true');
    const [program, image, network, address] = ['program', 'image', 'network', 'address'].map((name) => option(name));
    if (!program || !image || !network || !address) throw new Error('capture needs --program, --image, --network and --address');
    await capture({ program: path.resolve(program), folder: path.resolve(folder), model: option('model', 'gpt-oss-20b')!, container: { image, network, address } });
    const found = checkCaptured(folder);
    process.stdout.write(`${JSON.stringify(found, null, 2)}\n`);
    process.exitCode = found.problems.length ? 1 : 0;
  } else if (step === 'choose') {
    await choose({ server: option('server', 'http://127.0.0.1:8080')!, folder, part: Number(option('part', '0')), parts: Number(option('parts', '1')) });
  } else {
    const choices = fs.readdirSync(folder, { recursive: true }).map(String).filter((f) => path.basename(f) === 'choices.jsonl').flatMap((f) => fs.readFileSync(path.join(folder, f), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Choice));
    process.stdout.write(`${JSON.stringify(compare(choices), null, 2)}\n`);
  }
}
