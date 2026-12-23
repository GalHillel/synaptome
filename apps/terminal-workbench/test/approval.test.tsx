import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { createApi } from '@synaptome/service';
import { getRun, runWorkflow, startRun } from '@synaptome/workflow';
import { renderRun } from '../../cli/src/commands/workflow';
import { Workbench } from '../src/index';
import { VIEWS } from '../src/model';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

const waiting = async (args: string[]) => {
  const id = startRun(sys, { id: 'x.clean', title: 'Clean', permissions: ['shell'], steps: ['one', 'two'].map((s) => ({ id: s, title: `Clean ${s}`, kind: 'shell', permissions: ['shell'], with: { program: 'node', args: [s, ...args] } })) });
  await runWorkflow(sys, id, { runners: {} });
  return id;
};
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

describe('a step that waits for approval', () => {
  it('is named in the workbench with what it would run, and each step is decided on its own', async () => {
    const id = await waiting(['C:/secret.txt']);
    const api = createApi(sys, { origin: 'tui' });
    const v = VIEWS.find((x) => x.id === 'workflows')!;
    const item = (await v.load(api, id)).find((r) => r.id === id)!;
    const actions = v.actions(item, []).filter((a) => /^Approve/.test(a.label));
    expect(actions.map((a) => a.label)).toEqual(['Approve "Clean one"', 'Approve "Clean two"']);
    expect((actions[1].confirm as string[]).join('\n')).toContain('args: ["two","C:/secret.txt"]');
    expect((await v.inspect(api, item)).map((l) => l.map((s) => s.t).join('')).join('\n')).toContain('C:/secret.txt');
    await actions[1].run(api, '');
    expect(getRun(sys, id)!.steps.map((s) => !!s.approval)).toEqual([false, true]);
  });

  it('is shown in full on the command line', async () => {
    const id = await waiting(['C:/secret.txt', 'x'.repeat(2000), 'the-end']);
    expect(renderRun(getRun(sys, id)!)).toMatch(/args: \["one","C:\/secret\.txt","x{2000}","the-end"\]/);
  });

  it('accepts the confirmation only after everything it would run was shown', async () => {
    const id = await waiting(Array.from({ length: 60 }, (_, i) => `argument-number-${i}-of-many`));
    const r = render(<Workbench api={createApi(sys, { origin: 'tui' })} size={{ columns: 80, rows: 24 }} pollMs={0} theme="dark" initialView="workflows" />);
    await settle();
    r.stdin.write('a');
    await settle();
    r.stdin.write('\r');
    await settle();
    expect(r.lastFrame()).toMatch(/more line\(s\)/);
    expect(r.lastFrame()).not.toContain('y confirm');
    r.stdin.write('y');
    await settle();
    expect(getRun(sys, id)!.steps.some((s) => s.approval)).toBe(false);
    for (let i = 0; i < 12; i++) (r.stdin.write('\x1b[6~'), await settle(60));
    expect(r.lastFrame()).toContain('argument-number-59');
    expect(r.lastFrame()).toContain('y confirm');
    r.stdin.write('y');
    await settle(600);
    expect(getRun(sys, id)!.steps.filter((s) => s.approval)).toHaveLength(1);
    r.unmount();
  });
});
