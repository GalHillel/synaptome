import fs from 'node:fs';
import path from 'node:path';
import { sessionFolder } from './folders.ts';
import { startMockModel } from './mock-model.ts';
import type { RunOptions, runTasks } from './run.ts';

const FOUND = 'seven copper lamps';
const REQUEST = 'Use each of your tools once.';
const NOTES = '/work/notes/first.txt';

const LOOK = [
  { name: 'read', arguments: { filePath: NOTES }, shows: FOUND },
  { name: 'glob', arguments: { pattern: '**/*.txt' }, shows: 'first.txt' },
  { name: 'grep', arguments: { pattern: 'copper' }, shows: 'first.txt' },
  { name: 'bash', arguments: { command: 'cat notes/first.txt && node -p 6*7 && python3 -c "print(6*9)"' }, shows: '42\n54' },
  { name: 'skill', arguments: { name: 'helper-0000' }, shows: 'helper-0000' },
];
const STAYS = { name: 'bash', arguments: { command: "cat /proc/[0-9]*/cmdline | tr '\\0' ' ' | grep -o 'hook sta[y]'" }, shows: 'hook stay' };
const CHANGE = [
  { name: 'edit', arguments: { filePath: NOTES, oldString: 'copper', newString: 'silver' }, shows: '' },
  { name: 'write', arguments: { filePath: '/work/notes/second.txt', content: 'written' }, shows: '' },
];
const task = {
  id: 'tools',
  files: { 'notes/first.txt': `${FOUND}\n` },
  prompt: REQUEST,
  check: "const r=(f)=>require('fs').readFileSync('notes/'+f+'.txt','utf8').trim();if(r('first')!=='seven silver lamps'||r('second')!=='written')throw new Error('the files are not as the tools should leave them')",
};

export function toolProblems(log: string, look = LOOK): string[] {
  const used = log.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line).part).filter((part) => part?.type === 'tool');
  return [...look, ...CHANGE].flatMap(({ name, shows }) => {
    const states = used.filter((part) => part.tool === name).map((part) => part.state);
    if (states.some((s) => s.status === 'completed' && String(s.output).includes(shows))) return [];
    return [`${name}: ${states.length ? states.map((s) => s.error ?? `unexpected answer: ${String(s.output).slice(0, 200)}`).join('; ') : 'was not used'}`];
  });
}

const HELPERS = ['task', 'todowrite'];

export function sentAnyway(folder: string): string[] {
  const requests = fs.readdirSync(folder).filter((file) => file.endsWith('.body')).map((file) => JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8')).tools ?? []);
  const sent = new Set(requests.flat().map((tool: { function: { name: string } }) => tool.function.name));
  return sent.size ? HELPERS.filter((name) => sent.has(name)).map((name) => `${name}: was sent to the model`) : ['no request with tools was kept, so nothing shows which tools were sent'];
}

export async function checkTools(o: Omit<RunOptions, 'tasks' | 'server' | 'crowd'>, run: typeof runTasks): Promise<void> {
  const settings = o.synaptome?.settings ?? [];
  const look = settings.includes('SYNAPTOME_PLUGIN_STAYS=on') ? [...LOOK, STAYS] : LOOK;
  const folder = path.join(o.folder, 'tools-check');
  let learned: string | undefined;
  for (const round of o.synaptome ? [1, 2] : [1]) {
    const mock = await startMockModel({ answers: [{ when: REQUEST, times: 2, tools: look }, { when: FOUND, tools: CHANGE }] });
    try {
      const synaptome = o.synaptome && { ...o.synaptome, seed: learned ?? o.synaptome.seed };
      const [result] = await run({ ...o, synaptome, folder, tasks: [task], server: `http://127.0.0.1:${mock.port}`, minutes: 5, crowd: 1, skills: undefined, round });
      const session = path.join(folder, sessionFolder(task.id, o.arm, round));
      const problems = toolProblems(fs.readFileSync(path.join(session, 'agent.log'), 'utf8'), look);
      if (settings.includes('SYNAPTOME_TOOLS=used')) problems.push(...sentAnyway(path.join(session, 'requests')));
      if (!result.solved) problems.push(`${result.ended}: ${result.problem}`);
      if (problems.length) throw new Error(`the tools of the agent do not work here, so nothing was measured:\n${problems.join('\n')}`);
      learned = path.join(session, 'synaptome');
    } finally {
      await mock.close();
    }
  }
}
