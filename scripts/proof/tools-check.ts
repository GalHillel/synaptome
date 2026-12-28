import fs from 'node:fs';
import path from 'node:path';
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

export function toolProblems(log: string): string[] {
  const used = log.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line).part).filter((part) => part?.type === 'tool');
  return [...LOOK, ...CHANGE].flatMap(({ name, shows }) => {
    const states = used.filter((part) => part.tool === name).map((part) => part.state);
    if (states.some((s) => s.status === 'completed' && String(s.output).includes(shows))) return [];
    return [`${name}: ${states.length ? states.map((s) => s.error ?? `unexpected answer: ${String(s.output).slice(0, 200)}`).join('; ') : 'was not used'}`];
  });
}

export async function checkTools(o: Omit<RunOptions, 'tasks' | 'server' | 'crowd'>, run: typeof runTasks): Promise<void> {
  const mock = await startMockModel({ answers: [{ when: REQUEST, times: 2, tools: LOOK }, { when: FOUND, tools: CHANGE }] });
  const folder = path.join(o.folder, 'tools-check');
  try {
    const [result] = await run({ ...o, folder, tasks: [task], server: `http://127.0.0.1:${mock.port}`, minutes: 5, crowd: 1, skills: undefined, round: 1 });
    const problems = toolProblems(fs.readFileSync(path.join(folder, `${task.id}-${o.arm}`, 'agent.log'), 'utf8'));
    if (!result.solved) problems.push(`${result.ended}: ${result.problem}`);
    if (problems.length) throw new Error(`the tools of the agent do not work here, so nothing was measured:\n${problems.join('\n')}`);
  } finally {
    await mock.close();
  }
}
