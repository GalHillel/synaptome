import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { render } from 'ink-testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localTime, notify, tempSystem, upsertCapability } from '@synaptome/core';
import { type Api, createApi } from '@synaptome/service';
import { Workbench, clip, wrapLine } from '../src/index';
import { GLOBAL_ACTIONS, type Action, undoActions } from '../src/kit';
import { VIEWS } from '../src/model';

let sys: ReturnType<typeof tempSystem>;
let api: Api;
let claudeRoot: string;
beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  api = createApi(sys, { claudeRoot, origin: 'tui' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

const settle = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const view = (id: string) => VIEWS.find((v) => v.id === id)!;
const plain = (lines: { t: string }[][]) => lines.map((l) => l.map((s) => s.t).join('')).join('\n');
const answering = (answers: Record<string, (args: any) => unknown>): Api => ({ ...api, call: (async (name: string, args?: unknown) => (answers[name] ? answers[name](args) : api.call(name, args))) as Api['call'] });
const global = (start: string) => GLOBAL_ACTIONS.find((a) => a.label.startsWith(start))!;
const open = (from: Api, initialView: string, columns = 120) => render(<Workbench api={from} size={{ columns, rows: 30 }} pollMs={0} theme="dark" initialView={initialView} />);

function capability(id: string, status: 'registered' | 'blocked', name = id.split('.')[1]) {
  upsertCapability(sys, { id, name, description: 'Write notes', kind: 'skill', domain: 'docs', tags: [], entryFile: 'SKILL.md', license: { spdx: 'MIT', compatible: 'yes', evidence: 'test' }, provenance: { verified: true, method: 'test' }, security: { tier: 'A', findings: 0 } } as any, { status });
}

describe('text from outside', () => {
  const hostile = 'safe\x1b]0;title\x07\x1b[2J\x9b31m\u202egnp.exe';

  it('cannot send a control sequence to the terminal', () => {
    for (const shown of [clip(hostile, 200), plain(wrapLine([{ t: hostile }], 200))]) expect(shown).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/);
    expect(clip(hostile, 200)).toContain('safe\ufffd]0;title');
  });

  it('stays harmless when it is the name of a notification', async () => {
    notify(sys, { level: 'action', kind: 'approval', title: `Approve ${hostile}`, body: hostile });
    const r = open(api, 'notifications');
    await settle(500);
    expect(r.lastFrame()).toContain('Approve safe');
    expect(r.lastFrame()).not.toMatch(/\x1b\]0|\x1b\[2J|\x9b|\u202e/);
    r.unmount();
  });
});

describe('a test run', () => {
  it('cannot reach the network', async () => {
    await expect(fetch('https://api.github.com/')).rejects.toThrow('a test must not use the network: api.github.com');
  });
});

describe('actions', () => {
  it('ask for every required input of a workflow, one after another', async () => {
    const started: unknown[] = [];
    const flow = { id: 'x.two', title: 'Two inputs', steps: [], permissions: [], inputs: { from: { type: 'string', required: true }, count: { type: 'number', required: true } } };
    const own = view('workflows');
    const [start] = own.actions({ id: 'x.two', cells: [], raw: { type: 'workflow', ...flow } } as any, []);
    expect([start.input].flat().map((f) => f!.label)).toEqual([expect.stringMatching(/^from/), expect.stringMatching(/^count/)]);
    await start.run(answering({ 'workflows.start': (a) => (started.push(a.inputs), { runId: 'r1' }) }), 'main', ['main', '3']);
    expect(started).toEqual([{ from: 'main', count: 3 }]);
  });

  it('leave a dialog opened in the meantime as it is when they finish', async () => {
    let finish = (_: unknown) => {};
    const r = open(answering({ 'queue.evaluateNext': () => new Promise((resolve) => (finish = resolve)) }), 'overview');
    await settle();
    r.stdin.write(':');
    await settle();
    r.stdin.write('Evaluate next');
    await settle();
    r.stdin.write('\r');
    await settle();
    r.stdin.write(':');
    await settle();
    r.stdin.write('Scan one GitHub');
    await settle();
    r.stdin.write('\r');
    await settle();
    r.stdin.write('acme/half-typed');
    await settle();
    expect(r.lastFrame()).toContain('acme/half-typed');
    finish([]);
    await settle(400);
    expect(r.lastFrame()).toContain('acme/half-typed');
    r.unmount();
  });

  it('keep the last error, and show all of it with o', async () => {
    const long = `The source could not be read. ${'word '.repeat(60)}the-very-end`;
    const r = open(answering({ 'queue.evaluateNext': () => Promise.reject(new Error(long)) }), 'overview', 100);
    await settle();
    r.stdin.write(':');
    await settle();
    r.stdin.write('Evaluate next');
    await settle();
    r.stdin.write('\r');
    await settle(400);
    expect(r.lastFrame()).toContain('o: all of it');
    expect(r.lastFrame()).not.toContain('the-very-end');
    r.stdin.write('o');
    await settle();
    expect(r.lastFrame()).toContain('the-very-end');
    r.unmount();
  });

  it('report a scan or evaluation that failed as failed', async () => {
    const report = (over: object) => ({ reports: [{ sourceId: 'github', status: 'completed', found: 4, added: 1, notes: [], ...over }] });
    await expect(global('Scan').run(answering({ 'scan.run': () => report({ status: 'failed', found: 0, added: 0, error: 'no network' }) }), '')).rejects.toThrow(/github: failed, 0 found, 0 new \(no network\)/);
    expect(await global('Scan').run(answering({ 'scan.run': () => report({ status: 'partial' }) }), '')).toBe('github: partial, 4 found, 1 new');
    await expect(global('Evaluate next').run(answering({ 'queue.evaluateNext': () => [{ candidateId: 'c-1', error: 'gone' }] }), '')).rejects.toThrow('c-1: failed, gone');
    const [evaluate] = view('discover').actions({ id: 'c-1', cells: [], raw: { id: 'c-1', name: 'notes', state: 'discovered' } } as any, []).filter((a: Action) => /Evaluate/.test(a.label));
    await expect(evaluate.run(answering({ 'candidates.evaluate': () => Promise.reject(new Error('gone')) }), '')).rejects.toThrow('notes: failed, gone');
  });

  it('say that they change a real host directory, for a removal too', () => {
    for (const a of undoActions({ id: 'i1', scope: 'real', status: 'installed', targetPath: '/home/me/.claude/skills/x', previous: null })) expect((a.confirm as string[]).join('\n'), a.label).toContain('REAL host directory');
  });

  it('show the promotion gate as it is when the approval is asked for', async () => {
    capability('acme.notes', 'registered');
    const row = (await view('skills').load(api, 'notes'))[0];
    const approve = view('skills').actions(row, []).find((a) => a.label === 'Approve')!;
    const shown = await (approve.confirm as (api: Api) => Promise<string[]>)(api);
    const { gate } = await api.call('capabilities.get', { id: 'acme.notes' });
    const open = gate ? gate.checks.filter((c: any) => c.result !== 'pass').map((c: any) => `${c.result}: ${c.label}`) : ['unknown: the promotion gate has not been evaluated'];
    expect(open.length).toBeGreaterThan(0);
    expect(shown).toEqual(expect.arrayContaining(open));
  });

  it('connect a host with exactly the change that was shown, every line of it', async () => {
    const connected: any[] = [];
    let n = 0;
    const plan = () => ({ fingerprint: `f${++n}`, notes: [], changes: [{ action: 'add', file: 'config.json', added: Array.from({ length: 20 }, (_, i) => ({ text: `line-${i}` })) }] });
    const from = answering({ 'hosts.plan': plan, 'hosts.connect': (a) => void connected.push(a) });
    const row = (await view('hosts').load(api, '')).find((r) => r.raw?.connections)!;
    const connect = view('hosts').actions({ ...row, raw: { ...row.raw, connections: [] } }, []).find((a) => /^Connect/.test(a.label))!;
    const shown = (await (connect.confirm as (api: Api) => Promise<string[]>)(from)).join('\n');
    for (let i = 0; i < 20; i++) expect(shown).toContain(`+ line-${i}`);
    await connect.run(from, '');
    expect(connected).toEqual([expect.objectContaining({ expect: 'f1' })]);
  });
});

describe('what the views show', () => {
  it('Skills offers to remove what is installed', async () => {
    capability('acme.notes', 'registered');
    const installation = { id: 'i1', capabilityId: 'acme.notes', scope: 'sandbox', status: 'installed', host: 'claude-code', targetPath: 'x', previous: null };
    const from = answering({ 'queue.get': async () => ({ ...(await api.call('queue.get')), installations: [installation] }) });
    const row = (await view('skills').load(from, 'notes'))[0];
    expect(view('skills').actions(row, []).map((a) => a.label)).toEqual(expect.arrayContaining([expect.stringMatching(/^Uninstall/)]));
  });

  it('Security lists the blocked capabilities', async () => {
    capability('acme.bad', 'blocked');
    const row = (await view('security').load(api, '')).find((r) => r.id === 'b:acme.bad')!;
    expect(plain([row.cells as any])).toMatch(/bad.*excluded from routing/);
    expect(plain(await view('security').inspect(api, row))).toContain('acme.bad');
  });

  it('Settings says that only a standing grant widens automatic promotion', async () => {
    const rows = await view('settings').load(api, '');
    expect(rows.map((r) => plain([r.cells as any])).join('\n')).toContain('one of your standing grants covers');
  });

  it('times are local', async () => {
    const id = notify(sys, { level: 'info', kind: 'source', title: 'Noon', body: '' })!;
    sys.db.run("UPDATE notifications SET ts='2026-01-15T12:00:00.000Z' WHERE id=?", id);
    const row = (await view('notifications').load(api, 'noon'))[0];
    expect(plain(await view('notifications').inspect(api, row))).toContain(localTime('2026-01-15T12:00:00.000Z').slice(5, 16));
  });

  it('the day a grant ends and the last scan of a source are local', async () => {
    vi.stubEnv('TZ', 'Asia/Tokyo');
    const at = '2026-01-02T20:30:15.123Z';
    sys.db.run("INSERT INTO sources (id, kind, title, created_at, last_scan_at) VALUES ('fx', 'fixture', 'fx', ?, ?)", at, at);
    sys.db.run("INSERT INTO scan_runs (source_id, mode, status, started_at, finished_at) VALUES ('fx', 'broad', 'completed', ?, ?)", at, at);
    const [grant] = await view('grants').load(answering({ 'policy.grants': () => [{ id: 'g1', preset: 'read', publishers: [], expiresAt: at, usedToday: 0, dailyBudget: 1, state: 'active' }] }), '');
    expect(plain([grant.cells as any])).toContain('2026-01-03');
    const row = (await view('overview').load(api, '')).find((r) => r.id === 'src-fx')!;
    expect(plain(row.raw.lines)).toMatch(/2026-01-03 05:30:15[^]*2026-01-03 05:30:15/);
  });

  it('the theme follows a change made elsewhere', async () => {
    const r = open(api, 'overview');
    await settle(300);
    await api.call('settings.set', { key: 'ui.theme', value: 'light' });
    r.stdin.write('r');
    await settle(400);
    r.stdin.write('t');
    await settle(300);
    expect(r.lastFrame()).not.toContain('theme light');
    expect(r.lastFrame()).toMatch(/theme \w+/);
    r.unmount();
  });
});
