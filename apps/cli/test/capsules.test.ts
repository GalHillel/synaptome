import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finish, folderOf, jobsOf } from '@synaptome/capsules';
import { collectHostEvents, purgeHistory, setSetting, tempSystem } from '@synaptome/core';
import { besideTool, withProject } from '../src/hook-code';
import { buildProgram } from '../src/main';
import { runHookWith } from './fixtures/run-hook';

const PROGRAM = `export default ({ values, read }) => {
  const total = read('sales/' + values.week + '.csv').trim().split('\\n').slice(1).reduce((sum, line) => sum + Number(line.split(',')[1]), 0);
  return { write: { ['totals/' + values.week + '.txt']: 'total ' + total + '\\n' }, answer: 'The total is ' + total + '.' };
};
`;
const requestFor = (week: string) => `Add up the sales of week ${week} from the export, write the total into the totals folder and tell me what it is.`;
const host = { id: 'opencode', event: 'UserPromptSubmit', plain: false };

let sys: ReturnType<typeof tempSystem>;
let project: string;
let out: string;
let err: string;
let from: string;
beforeEach(() => {
  sys = tempSystem();
  project = path.join(sys.home, 'work');
  fs.mkdirSync(path.join(project, 'sales', 'deep'), { recursive: true });
  setSetting(sys.db, 'capsules.enabled', true);
  from = process.cwd();
  process.chdir(project);
  out = err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => ((out += text), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => ((err += text), true));
});
afterEach(() => {
  process.chdir(from);
  vi.restoreAllMocks();
  process.exitCode = undefined;
  sys.dispose();
});

const put = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  fs.writeFileSync(path.join(project, name), text);
};
const ask = (session: string, week: string, text = requestFor(week)) => {
  put(`sales/${week}.csv`, `day,amount\n1,${Number(week.slice(-2))}\n2,1\n`);
  return withProject(sys.home, null, { text, session, project, host });
};
const contextOf = (said: string | null) => said && JSON.parse(said).hookSpecificOutput.additionalContext;
const totalOf = (week: string) => `total ${Number(week.slice(-2)) + 1}\n`;
async function byHand(session: string, week: string) {
  const said = await ask(session, week);
  put(`totals/${week}.txt`, totalOf(week));
  finish(sys.home, { session, project });
  return said;
}
async function capsules(...args: string[]) {
  out = err = '';
  process.exitCode = undefined;
  await buildProgram().parseAsync(['node', 'synaptome', '--home', sys.home, ...args]);
  return out;
}
async function taught() {
  await byHand('s1', '2026-W12');
  const id = /capsules learn (\S+)/.exec(contextOf(await ask('s2', '2026-W13')))![1];
  put('synaptome-job.mjs', `export const values = { week: '2026-W13' };\nexport const earlier = { week: '2026-W12' };\n${PROGRAM}`);
  const said = await capsules('capsules', 'learn', id);
  await byHand('s3', '2026-W14');
  return { id, said };
}

describe('a job that repeats, in an agent', () => {
  it('is learned with the command the agent is given, and then is done before its first turn', async () => {
    const { said } = await taught();
    expect(said).toBe('Written: totals/2026-W13.txt. The earlier request gives its earlier result too. Answer the person now.\n');
    const done = contextOf(await ask('s4', '2026-W15'));
    expect(done).toContain('Synaptome did this job already');
    expect(done).toContain('Written: totals/2026-W15.txt. Use no tools. Answer in one sentence: The total is 16.');
    expect(fs.readFileSync(path.join(project, 'totals/2026-W15.txt'), 'utf8')).toBe(totalOf('2026-W15'));
    collectHostEvents(sys);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM host_events WHERE event = 'code' AND json_extract(detail, '$.reason') = 'for a job that repeats'")!.n).toBe(2);
  });

  it('is not watched when it is off, and keeps nothing', async () => {
    setSetting(sys.db, 'capsules.enabled', false);
    expect(await byHand('s1', '2026-W12')).toBeNull();
    expect(await ask('s2', '2026-W13')).toBeNull();
    expect(fs.existsSync(path.join(sys.home, 'capsules'))).toBe(false);
    const at = { session: 's2', project, host };
    expect(await besideTool(sys.home, at, { ended: true, from_plugin: true })).toBe('{"off":true}');
    expect(await besideTool(sys.home, at, { ended: true })).toBeNull();
  });

  it('is compared when the agent says that it stops', async () => {
    await ask('s1', '2026-W12');
    put('totals/2026-W12.txt', totalOf('2026-W12'));
    expect(runHookWith(sys.home, ['observe'], { hook_event_name: 'Stop', session_id: 's1', cwd: project })).toEqual({ code: 0, out: '', err: '' });
    expect(contextOf(await ask('s2', '2026-W13'))).toContain('capsules learn');
  });
});

it('answers with the cheapest that is certain: a known program without the model, then code of the project, then nothing', async () => {
  put('src/fees.ts', 'export function holdFee(nights: number) {\n  return nights * 5;\n}\n');
  await taught();
  setSetting(sys.db, 'capsules.direct', true);
  setSetting(sys.db, 'code.inRequest', true);
  const hook = (week: string, prompt: string, session = `d${week}`) => {
    put(`sales/${week}.csv`, `day,amount\n1,${Number(week.slice(-2))}\n2,1\n`);
    const { code, out: said, err: wrong } = runHookWith(sys.home, ['user-prompt', '--host', 'claude-code'], { hook_event_name: 'UserPromptSubmit', session_id: session, cwd: project, prompt });
    expect([code, wrong]).toEqual([0, '']);
    return JSON.parse(said);
  };

  const known = hook('2026-W15', requestFor('2026-W15'));
  expect(known).toMatchObject({ decision: 'block', reason: expect.stringContaining('The total is 16.') });
  expect(JSON.stringify(known)).not.toContain('holdFee');
  expect(fs.readFileSync(path.join(project, 'totals/2026-W15.txt'), 'utf8')).toBe(totalOf('2026-W15'));

  const more = hook('2026-W16', `${requestFor('2026-W16')} Leave out the first day.`);
  expect(more.decision).toBeUndefined();
  expect(more.hookSpecificOutput.additionalContext).toContain('New in this request: "Leave out the first day." If that changes the job, do not run it');
  expect(fs.existsSync(path.join(project, 'totals/2026-W16.txt'))).toBe(false);

  const another = hook('2026-W18', 'The guests pay too much for a long stay. Please make `holdFee` ask for seven after the third night.', 'another');
  expect(another.hookSpecificOutput.additionalContext).toContain('return nights * 5;');

  expect(hook('2026-W17', 'thanks, that is all', 'other')).toEqual({ systemMessage: expect.stringContaining('no skill needed') });
});

describe('synaptome capsules', () => {
  it('lists what was learned, does a request with it from a folder inside, and takes it back', async () => {
    expect(await capsules('capsules')).toContain('No job of this folder was learned');
    await taught();
    const [{ key }] = jobsOf(folderOf(sys.home, project));
    expect(await capsules('capsules', 'list')).toBe(`${key}  runs by itself, 2 equal results  ${requestFor('2026-W13').slice(0, 100)}\n`);
    expect(JSON.parse(await capsules('--json', 'capsules'))).toEqual([{ key, ready: true, equalResults: 2, corrected: 0, used: null, request: requestFor('2026-W13') }]);

    const offer = contextOf(await ask('s5', '2026-W16', `Good morning. ${requestFor('2026-W16')}`));
    const [, id] = /capsules run (\S+)/.exec(offer)!;
    process.chdir(path.join(project, 'sales', 'deep'));
    expect(await capsules('capsules', 'run', id, key, 'week=2026-W16')).toBe('Written: totals/2026-W16.txt. The total is 17.\n');
    expect(await capsules('capsules', 'undo', id)).toBe('Put back: totals/2026-W16.txt\n');
    expect(fs.existsSync(path.join(project, 'totals/2026-W16.txt'))).toBe(false);
    await expect(capsules('capsules', 'undo', id)).rejects.toThrow('nothing to undo');
  });

  it('ends with an error when nothing was written', async () => {
    await byHand('s1', '2026-W12');
    const id = /capsules learn (\S+)/.exec(contextOf(await ask('s2', '2026-W13')))![1];
    expect(await capsules('capsules', 'learn', id)).toBe('Nothing was written: there is no synaptome-job.mjs in the project. Correct synaptome-job.mjs and run this again.\n');
    expect(process.exitCode).toBe(1);
    expect(await capsules('capsules', 'run', id, 'none')).toContain('this program is not kept any more');
    expect(process.exitCode).toBe(1);
    await expect(capsules('capsules', 'run', id, 'none', 'week')).rejects.toThrow('"week" must look like name=value');
    await expect(capsules('capsules', 'learn', 'other')).rejects.toThrow('No request "other" is kept for this folder');
  });

  it('forgets one program or all of them, and only what it was told to', async () => {
    await taught();
    const folder = folderOf(sys.home, project);
    const [{ key }] = jobsOf(folder);
    await expect(capsules('capsules', 'forget')).rejects.toThrow('Name a program, or use --all');
    await expect(capsules('capsules', 'forget', key, '--all')).rejects.toThrow('Name a program, or use --all');
    await expect(capsules('capsules', 'forget', 'other')).rejects.toThrow('No program "other" in this project');
    expect(await capsules('capsules', 'forget', key)).toBe('Deleted.\n');
    expect([jobsOf(folder), fs.existsSync(folder)]).toEqual([[], true]);
    expect(await capsules('capsules', 'forget', '--all')).toBe('Deleted.\n');
    expect(fs.existsSync(folder)).toBe(false);
    await expect(capsules('capsules', 'forget', '--all')).rejects.toThrow('Nothing is kept for this project');
  });

  it('leaves with the history of the sessions', async () => {
    await byHand('s1', '2026-W12');
    expect(purgeHistory(sys, { kinds: ['sessions'], before: '2020-01-01' }).removed.capsule_files).toBe(0);
    expect(purgeHistory(sys, { kinds: ['sessions'] }).removed.capsule_files).toBeGreaterThan(0);
    expect(fs.readdirSync(path.join(sys.home, 'capsules'), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())).toEqual([]);
  });
});
