import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listNotifications, setSetting, tempSystem } from '@synaptome/core';
import { type ApiLike, type Runners, apiCallRunner, approvalRunner, approveStep, cancelRun, defaultRunners, findWorkflow, getRun, noopRunner, resetStepEffect, runWorkflow, shellRunner, startRun } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

const wf = (steps: any[], extra: Record<string, unknown> = {}) => ({ id: 'test.flow', title: 'Test flow', steps, ...extra });
const step = (runId: string, id: string) => getRun(sys, runId)!.steps.find((s) => s.id === id)! as any;
const statuses = (runId: string) => Object.fromEntries(getRun(sys, runId)!.steps.map((s) => [s.id, s.status]));

describe('after an interrupted side effect was checked', () => {
  it('the steps that were skipped because of it run too', async () => {
    const calls: string[] = [];
    const api: ApiLike = { commands: { 'updates.check': { kind: 'action', title: '' }, look: { kind: 'query', title: '' } }, call: async (name) => (calls.push(name), { name }) };
    const id = startRun(sys, wf([
      { id: 'act', kind: 'api-call', permissions: ['network'], with: { command: 'updates.check' } },
      { id: 'verify', kind: 'api-call', needs: ['act'], with: { command: 'look' } },
      { id: 'other', kind: 'noop', with: { value: 1 } },
      { id: 'summary', kind: 'noop', needs: ['verify', 'other'], ifNeedsSkipped: 'run', with: { value: '${steps.verify.status}' } },
      { id: 'finish', kind: 'noop', needs: ['summary', 'verify'], with: { value: 'done' } },
    ], { permissions: ['network'] }));
    const runners = defaultRunners({ api });
    sys.db.run("INSERT INTO step_effects (key, run_id, step_id, state, attempt, started_at) VALUES (?,?,'act','started',1,?)", `${id}:act`, id, new Date().toISOString());
    expect((await runWorkflow(sys, id, { runners })).status).toBe('failed');
    expect(statuses(id)).toEqual({ act: 'failed', verify: 'skipped', other: 'succeeded', summary: 'succeeded', finish: 'skipped' });
    expect(resetStepEffect(sys, id, 'act')).toBe(true);
    expect((await runWorkflow(sys, id, { runners })).status).toBe('succeeded');
    expect(statuses(id)).toEqual({ act: 'succeeded', verify: 'succeeded', other: 'succeeded', summary: 'succeeded', finish: 'succeeded' });
    expect(step(id, 'summary').output).toBe('succeeded');
    expect(step(id, 'other').attempts).toBe(1);
    expect(calls).toEqual(['updates.check', 'look']);
  });
});

describe('finding and staging a capability', () => {
  const acquire = async (over: Record<string, (a: any) => unknown>) => {
    const handlers: Record<string, (a: any) => unknown> = {
      'scan.run': () => ({ reports: [{ candidateIds: ['c-1'] }] }),
      'candidates.evaluate': () => ({ capabilityId: 'acme.notes', state: 'registered', tier: 'A', gate: { decision: 'auto-promote' } }),
      'capabilities.install': () => ({ id: 'i-1', verifyDetail: 'ok' }),
      'capabilities.get': () => ({ capability: { status: 'approved' } }),
      ...over,
    };
    const calls: string[] = [];
    const api: ApiLike = { commands: Object.fromEntries(Object.keys(handlers).map((k) => [k, { kind: k === 'capabilities.get' ? 'query' : 'action', title: k }])), call: async (n, a) => (calls.push(n), handlers[n](a)) };
    const id = startRun(sys, findWorkflow(sys, 'capability.acquire')!.def, { need: 'release notes' });
    const r = await runWorkflow(sys, id, { runners: defaultRunners({ api }) });
    return { id, status: r.status, calls, steps: getRun(sys, id)!.steps };
  };

  it('a failed installation ends the run as failed, and the report is still there', async () => {
    const r = await acquire({ 'capabilities.install': () => { throw Object.assign(new Error('hash mismatch'), { status: 409 }); } });
    expect(r.status).toBe('failed');
    expect(r.steps.find((s) => s.id === 'report')!.output).toMatchObject({ stage: 'failed' });
    expect(r.steps.at(-1)!.error).toMatch(/hash mismatch/);
  });

  it('an empty search says that nothing was found for the need', async () => {
    const r = await acquire({ 'scan.run': () => ({ reports: [{ candidateIds: [] }] }) });
    expect(r.status).toBe('failed');
    expect(r.calls).toEqual(['scan.run']);
    expect(r.steps.filter((s) => s.status === 'failed').map((s) => s.error)).toEqual([expect.stringMatching(/nothing was found for "release notes"/)]);
  });
});

describe('what an approval shows and covers', () => {
  const def = wf([
    { id: 'pick', kind: 'noop', with: { value: { file: 'C:/notes.txt' } } },
    { id: 'clean', title: 'Clean up', kind: 'shell', needs: ['pick'], permissions: ['shell'], with: { program: 'node', args: ['-e', 'console.log(process.argv[1])', '${steps.pick.output.file}'] } },
  ], { permissions: ['shell'] });

  it('the waiting step and its notification say exactly what would run', async () => {
    const id = startRun(sys, def);
    await runWorkflow(sys, id, { runners: defaultRunners() });
    expect(step(id, 'clean')).toMatchObject({ status: 'waiting', input: { program: 'node', args: ['-e', 'console.log(process.argv[1])', 'C:/notes.txt'] } });
    expect(step(id, 'clean').asks).toContain('C:/notes.txt');
    expect(listNotifications(sys, { unreadOnly: true })[0].body).toContain('C:/notes.txt');
  });

  it('what was approved is what runs, also when an earlier result changed in between', async () => {
    setSetting(sys.db, 'workflow.shell', { enabled: true, allow: ['node'] });
    const id = startRun(sys, def);
    await runWorkflow(sys, id, { runners: defaultRunners() });
    approveStep(sys, id, 'clean', { by: 'tester', approve: true });
    sys.db.run("UPDATE step_runs SET output = ? WHERE run_id = ? AND step_id = 'pick'", JSON.stringify({ file: 'C:/other.txt' }), id);
    await runWorkflow(sys, id, { runners: defaultRunners() });
    expect(step(id, 'clean').output.stdout.trim()).toBe('C:/notes.txt');
  });

  it('hidden characters in what would run are made visible', async () => {
    const id = startRun(sys, wf([{ id: 'a', kind: 'noop', permissions: ['delete'], with: { value: 'safe\u202Etxt.exe' } }], { permissions: ['delete'] }));
    await runWorkflow(sys, id, { runners: defaultRunners() });
    expect(step(id, 'a').asks).toContain('safe\\u{202e}txt.exe');
  });
});

describe('actions that outlive their step', () => {
  it('says that an action is still running after the time limit, and passes the stop signal on', async () => {
    let signal: AbortSignal | undefined;
    const api: ApiLike = { commands: { 'updates.check': { kind: 'action', title: '' } }, call: (_n, _a, from?: any) => ((signal = from?.signal), new Promise((r) => setTimeout(() => r({}), 6000).unref())) };
    const id = startRun(sys, wf([{ id: 'a', kind: 'api-call', timeoutMs: 100, permissions: ['network'], with: { command: 'updates.check' } }], { permissions: ['network'] }));
    expect((await runWorkflow(sys, id, { runners: { 'api-call': apiCallRunner(api) } })).status).toBe('failed');
    expect(step(id, 'a').error).toMatch(/timed out after 100 ms.*still running/);
    expect(signal?.aborted).toBe(true);
  });

  it('refuses an action whose permissions are not listed', async () => {
    const api: ApiLike = { commands: { 'brand.new': { kind: 'action', title: '' } }, call: async () => ({}) };
    const id = startRun(sys, wf([{ id: 'a', kind: 'api-call', permissions: ['write'], with: { command: 'brand.new' } }], { permissions: ['write'] }));
    await runWorkflow(sys, id, { runners: { 'api-call': apiCallRunner(api) } });
    expect(step(id, 'a')).toMatchObject({ status: 'failed', error: expect.stringMatching(/not available to workflows/) });
  });
});

describe('shell steps', () => {
  const shell = async (program: string, args: string[], timeoutMs = 15_000) => {
    setSetting(sys.db, 'workflow.shell', { enabled: true, allow: ['node', 'npm', 'tool'] });
    setSetting(sys.db, 'workflow.approvalRequiredFor', []);
    const id = startRun(sys, wf([{ id: 'cmd', kind: 'shell', timeoutMs, permissions: ['shell'], with: { program, args } }], { permissions: ['shell'] }));
    await runWorkflow(sys, id, { runners: { shell: shellRunner } });
    return step(id, 'cmd');
  };

  it('start npm, which is a script and not a program on Windows', async () => {
    expect(await shell('npm', ['--version'])).toMatchObject({ status: 'succeeded', output: { stdout: expect.stringMatching(/^\d+\./) } });
  }, 30_000);

  it.runIf(process.platform === 'win32')('pass arguments to a script exactly, and refuse the ones that cannot be passed safely', async () => {
    const dir = path.join(sys.home, 'a b');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'show.cjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');
    fs.writeFileSync(path.join(dir, 'tool.cmd'), `@"${process.execPath}" "%~dp0show.cjs" %*\r\n`);
    const tool = path.join(dir, 'tool.cmd');
    expect(JSON.parse((await shell(tool, ['x y', 'a&b', 'c|d'])).output.stdout)).toEqual(['x y', 'a&b', 'c|d']);
    expect((await shell(tool, ['%PATH%'])).error).toMatch(/cannot be passed safely/);
  });

  it('do not wait for input nobody will type', async () => {
    expect(await shell('node', ['-e', "process.stdin.on('end', () => console.log('end')).resume()"], 8000)).toMatchObject({ status: 'succeeded', output: { stdout: expect.stringMatching(/end/) } });
  });

  it('keep a letter whole when the output arrives in two parts', async () => {
    const script = "const b = Buffer.from('שלום'); process.stdout.write(b.subarray(0, 3)); setTimeout(() => process.stdout.write(b.subarray(3)), 300)";
    expect((await shell('node', ['-e', script])).output.stdout).toBe('שלום');
  });
});

describe('the process that runs a workflow', () => {
  it('lives through a database that another process holds during the heartbeat', async () => {
    sys.db.raw.exec('PRAGMA busy_timeout = 50');
    const errors: unknown[] = [];
    const caught = (e: unknown) => errors.push(e);
    const before = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', caught);
    const other = new DatabaseSync(sys.db.file);
    try {
      const id = startRun(sys, wf([{ id: 'a', kind: 'noop', with: { sleepMs: 4200, value: 1 } }]));
      const run = runWorkflow(sys, id, { runners: { noop: noopRunner } });
      await new Promise((r) => setTimeout(r, 500));
      other.exec('BEGIN IMMEDIATE');
      await new Promise((r) => setTimeout(r, 2800));
      other.exec('ROLLBACK');
      expect((await run).status).toBe('succeeded');
      expect(errors).toEqual([]);
    } finally {
      other.close();
      process.off('uncaughtException', caught);
      for (const l of before) process.on('uncaughtException', l);
    }
  });

  it('a run left behind long ago can be cancelled although its process number is in use again', () => {
    const id = startRun(sys, wf([{ id: 'a', kind: 'noop' }]));
    sys.db.run("UPDATE workflow_runs SET status='running', owner_pid=?, heartbeat_at=? WHERE id=?", process.ppid, new Date(Date.now() - 2 * 86_400_000).toISOString(), id);
    expect(cancelRun(sys, id, 'tester').status).toBe('cancelled');
  });
});

it('a question asked by an approval step is shown once', async () => {
  const runners: Runners = { approval: approvalRunner };
  const id = startRun(sys, wf([{ id: 'ask', kind: 'approval', with: { question: 'Go ahead?', target: 'site' } }]));
  await runWorkflow(sys, id, { runners });
  expect(step(id, 'ask')).toMatchObject({ error: 'Go ahead?', asks: 'target: "site"' });
});
