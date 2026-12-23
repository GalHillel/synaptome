import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProgram } from '../src/main';

const ran = vi.hoisted(() => ({ tasks: [] as { name: string; arguments: string }[], removable: true, jobs: [] as { job: string; status: string; detail: string }[], calls: [] as { program: string; args: string[] }[], status: 0, events: [] as unknown[] }));
vi.mock('@synaptome/discovery', async (original) => ({ ...(await original<object>()), runDueJobs: async () => ({ at: '2026-01-01T00:00:00.000Z', ran: ran.jobs }), runWatch: async (_s: unknown, _r: unknown, o: { onEvent(e: unknown): void }) => ran.events.forEach((e) => o.onEvent(e)) }));
vi.mock('node:child_process', async (original) => ({
  ...(await original<object>()),
  execFile: (_program: string, args: string[], _options: unknown, done: (e: Error | null, stdout: string, stderr: string) => void) => {
    const command = args.at(-1)!;
    if (command.startsWith('Unregister')) {
      if (!ran.removable) return done(new Error('failed'), '', 'Access is denied.');
      ran.tasks = ran.tasks.filter((t) => !command.includes(`'${t.name}'`));
      return done(null, '', '');
    }
    done(null, Buffer.from(JSON.stringify(ran.tasks)).toString('base64'), '');
  },
  spawnSync: (program: string, args: string[]) => {
    ran.calls.push({ program, args });
    return { status: ran.status, stdout: '', stderr: ran.status ? 'Access is denied.' : '' };
  },
}));

let home: string;
let printed = '';
const run = async (...args: string[]) => {
  printed = '';
  process.exitCode = undefined;
  await buildProgram().parseAsync(['node', 'synaptome', '--home', home, '--json', ...args]);
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  return { code, json: JSON.parse(printed) };
};

beforeEach(() => {
  home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-schedule-')), 'a home');
  ran.calls = [];
  ran.status = 0;
  ran.tasks = [];
  ran.removable = true;
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => ((printed += text), true));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(path.dirname(home), { recursive: true, force: true });
});

it('a pass with a failed job exits 1, a clean pass exits 0', async () => {
  ran.jobs = [{ job: 'scan a', status: 'completed', detail: '' }, { job: 'scan b', status: 'failed', detail: 'no answer' }];
  expect(await run('scheduler', 'run', '--once')).toMatchObject({ code: 1, json: { ok: false, ran: ran.jobs } });
  ran.jobs = [{ job: 'scan a', status: 'completed', detail: '' }];
  expect(await run('scheduler', 'run', '--once')).toMatchObject({ code: 0, json: { ok: true } });
});

it('a service whose web files cannot be loaded does not leave the watch claimed', async () => {
  vi.doMock('@synaptome/command-center/build', () => {
    throw new Error('no web files');
  });
  const { code } = await run('service', 'run').catch(() => ({ code: 1 }));
  vi.doUnmock('@synaptome/command-center/build');
  expect(code).not.toBe(0);
  expect((await run('service', 'status')).json.state).toBe('never-run');
});

it('what a source answered reaches the terminal without control characters', async () => {
  ran.jobs = [{ job: 'scan a', status: 'failed', detail: 'no\x1b[2J answer' }];
  printed = '';
  await buildProgram().parseAsync(['node', 'synaptome', '--home', home, 'scheduler', 'run', '--once']);
  process.exitCode = undefined;
  expect(printed).toContain('scan a: failed  no');
  expect(printed).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
});

it('the task runs this copy of the program on this home', async () => {
  const { json } = await run('schedule');
  expect(json.registered).toBe(false);
  for (const text of [json.plan[0].windows.create, json.plan[0].cron]) {
    expect(text).toContain(home);
    expect(text).toContain(process.execPath);
    expect(text).toContain('scheduler run --once');
  }
  expect(ran.calls).toEqual([]);
});

it.runIf(process.platform === 'win32')('a task Windows refuses to register is a failure', async () => {
  ran.status = 1;
  expect(await run('schedule', '--install', '--yes')).toMatchObject({ code: 1, json: { ok: false, results: [{ ok: false, output: 'Access is denied.' }] } });
  ran.status = 0;
  expect(await run('schedule', '--remove', '--yes')).toMatchObject({ code: 0, json: { ok: true } });
  const tasks = ran.calls.filter((c) => path.isAbsolute(c.program) && path.basename(c.program) === 'powershell.exe').map((c) => c.args.at(-1));
  expect(tasks).toEqual([expect.stringMatching(/^Register-ScheduledTask/), expect.stringMatching(/^Unregister-ScheduledTask/)]);
});

it('one pass of the watcher in which something failed exits 1', async () => {
  const job = (status: string) => ({ type: 'job', sourceId: 'a', mode: 'broad', report: { status, added: 0, updated: 0 } });
  for (const [events, code] of [[[job('completed')], 0], [[job('completed'), job('failed')], 1], [[{ type: 'problem', what: 'a scan', detail: 'no answer' }], 1], [[{ type: 'periodic', id: 'loop-b', ok: true, detail: '' }], 0], [[{ type: 'periodic', id: 'loop-b', ok: false, detail: 'failed: no answer' }], 1]] as const) {
    ran.events = [...events];
    expect((await run('discover', 'watch', '--once')).code).toBe(code);
  }
});

describe.runIf(process.platform === 'win32')('tasks that Windows starts on this home', () => {
  const task = (name: string, on: string) => ({ name, arguments: `"C:\\x\\synaptome.mjs" --home "${on}" scheduler run --once` });

  it('shows whether the task is registered, and for which home', async () => {
    ran.tasks = [task('Synaptome Scheduler', path.join(home, '..', 'another home'))];
    expect((await run('schedule')).json.registered).toBe(false);
    ran.tasks = [task('Synaptome Scheduler', home)];
    expect((await run('schedule')).json.registered).toBe(true);
  });

  it('are removed with everything else, and those of another home stay', async () => {
    const other = task('Synaptome Scheduler of another home', path.join(home, '..', 'another home'));
    ran.tasks = [task('Synaptome Scheduler', home), task('Synaptome Service', home), other];
    expect((await run('uninstall', '--everything')).json.plan.tasks).toEqual(['Synaptome Scheduler', 'Synaptome Service']);
    expect(ran.tasks).toHaveLength(3);
    const done = await run('uninstall', '--everything', '--yes');
    expect(done).toMatchObject({ code: 0, json: { ok: true, tasks: [{ name: 'Synaptome Scheduler', result: 'removed' }, { name: 'Synaptome Service', result: 'removed' }] } });
    expect(ran.tasks).toEqual([other]);
  });

  it('that cannot be removed keep the data, which they would only create again', async () => {
    ran.tasks = [task('Synaptome Scheduler', home)];
    ran.removable = false;
    const kept = await run('uninstall', '--everything', '--yes', '--delete-data');
    expect(kept.code).toBe(3);
    expect(kept.json.error.message).toMatch(/Synaptome Scheduler: kept: Access is denied/);
    expect(fs.existsSync(home)).toBe(true);
  });
});
