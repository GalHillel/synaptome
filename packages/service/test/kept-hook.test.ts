import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { connectHost } from '../src/hosts';

const PROGRAM = `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const stays = process.argv.includes('stay');
const note = (what) => fs.appendFileSync(process.env.NOTES, what + '\\n');
const answer = ({ prompt }) => JSON.stringify({ systemMessage: (stays ? 'kept ' : 'new ') + prompt });
note(stays ? 'stay ' + process.pid : 'once');
if (stays) {
  if (fs.existsSync(process.env.NOTES + '.broken')) process.exit(1);
  console.log('{"ready":true}');
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, input } = JSON.parse(line);
    if (input.prompt === 'die') process.exit(1);
    if (input.prompt === 'garbage') console.log('{"id":');
    else if (input.prompt === 'nothing') console.log(JSON.stringify({ id, output: null }));
    else if (input.prompt !== 'hang') console.log(JSON.stringify({ id, output: answer(input) }));
  }
  note('ended');
} else {
  let text = '';
  for await (const part of process.stdin) text += part;
  console.log(answer(JSON.parse(text)));
}
`;

let sys: ReturnType<typeof tempSystem>;
let folder: string;
let notes: string;
let copies = 0;
const lines = () => (fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8').trim().split('\n') : []);
const starts = () => lines().filter((line) => line.startsWith('stay'));

beforeEach(() => {
  sys = tempSystem();
  notes = path.join(sys.home, 'notes.txt');
  const program = path.join(sys.home, 'synaptome.mjs');
  fs.writeFileSync(program, PROGRAM);
  vi.stubEnv('NOTES', notes);
  vi.stubEnv('SYNAPTOME_LAUNCHER', program);
  vi.stubEnv('SYNAPTOME_PLUGIN_STAYS', 'on');
  vi.stubEnv('SYNAPTOME_PLUGIN_MS', '4000');
  connectHost(sys, { host: 'opencode', project: sys.home });
  folder = path.join(sys.home, 'plugins', `copy-${copies++}`);
  fs.cpSync(path.join(sys.home, 'plugins', 'opencode'), folder, { recursive: true });
});
afterEach(async () => {
  for (const line of starts()) {
    try {
      process.kill(Number(line.split(' ')[1]));
    } catch {
    }
  }
  await sleep(100);
  vi.unstubAllEnvs();
  sys.dispose();
});

const open = () => import(/* @vite-ignore */ pathToFileURL(path.join(folder, 'ask.js')).href);
const say = async (plugin: any, prompt: string) => (await plugin.ask(prompt, 's', sys.home)).line;

async function ready(plugin: any) {
  plugin.keepOpen();
  for (let i = 0; i < 100 && !(await say(plugin, 'ready?')).startsWith('kept'); i++) await sleep(50);
}

it('answers from one process that stays, and starts none for each message', async () => {
  const plugin = await open();
  await ready(plugin);
  const before = lines().length;
  expect(await Promise.all(['a', 'b', 'c'].map((prompt) => say(plugin, prompt)))).toEqual(['kept a', 'kept b', 'kept c']);
  expect(await say(plugin, 'nothing')).toBe('');
  expect(lines()).toHaveLength(before);
  expect(starts()).toHaveLength(1);
});

it('answers as before while that process is starting, and what is compared at the end never waits in its line', async () => {
  const plugin = await open();
  plugin.keepOpen();
  expect(await say(plugin, 'first')).toBe('new first');
  await ready(plugin);
  expect(await plugin.run('after-tool', { ended: true, prompt: 'end' })).toEqual({ systemMessage: 'new end' });
});

it('gives the same message to a new process when the one that stayed ends, says nonsense or is silent, and tries only twice', async () => {
  const plugin = await open();
  await ready(plugin);
  expect(await Promise.all([say(plugin, 'die'), say(plugin, 'b')])).toEqual(['new die', 'new b']);
  await ready(plugin);
  expect(await say(plugin, 'garbage')).toBe('new garbage');
  expect(await say(plugin, 'later')).toBe('new later');
  await sleep(300);
  expect(await say(plugin, 'later')).toBe('new later');
  expect(starts()).toHaveLength(2);
});

it('waits for a silent process no longer than half of the time that a message has', async () => {
  const plugin = await open();
  await ready(plugin);
  const started = Date.now();
  expect(await say(plugin, 'hang')).toBe('new hang');
  expect(Date.now() - started).toBeGreaterThan(1900);
  const pid = Number(starts()[0].split(' ')[1]);
  await sleep(200);
  expect(() => process.kill(pid, 0)).toThrow();
});

it('goes on without it when it cannot start', async () => {
  fs.writeFileSync(`${notes}.broken`, '');
  const plugin = await open();
  plugin.keepOpen();
  for (let i = 0; i < 6; i++) {
    expect(await say(plugin, 'x')).toBe('new x');
    await sleep(150);
  }
  expect(starts()).toHaveLength(2);
});

it('is started only when the person asked for it', async () => {
  vi.stubEnv('SYNAPTOME_PLUGIN_STAYS', '');
  const plugin = await open();
  plugin.keepOpen();
  expect(await say(plugin, 'x')).toBe('new x');
  expect(starts()).toEqual([]);
});
