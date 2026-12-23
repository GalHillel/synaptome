import fs from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appendSpool, tempSystem } from '@synaptome/core';
import { addEvalCases, recordEval } from '@synaptome/evaluation';
import { createApi } from '@synaptome/service';
import { startRun } from '@synaptome/workflow';
import { seedBenchmark } from '../../../packages/router/src/benchmark/run';

const h = vi.hoisted(() => ({ store: new Map<string, unknown>(), asked: new Map<string, [string, unknown]>() }));
vi.mock('../src/lib', async (importOriginal) => {
  const orig = await importOriginal<any>();
  const app = { rev: 0, events: [], online: true, view: 'audit', params: {}, go() {}, selection: null, open() {}, toast() {}, confirm: async () => false, run: async () => undefined };
  return {
    ...orig,
    useApp: () => app,
    useQuery: (name: string | null, args: unknown = {}) => {
      if (!name) return { loading: false, reload() {} };
      const key = `${name}:${JSON.stringify(args)}`;
      h.asked.set(key, [name, args]);
      return { data: h.store.get(key), loading: !h.store.has(key), reload() {} };
    },
  };
});

const { when } = await import('../src/lib');
const views = await import('../src/views');
const screens = await import('../src/screens');
const home = await import('../src/home');
const hostsView = await import('../src/hosts');
const graph = await import('../src/graph');
const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

let sys: ReturnType<typeof tempSystem>;
let api: ReturnType<typeof createApi>;
let runId: string;
beforeAll(() => {
  sys = tempSystem();
  seedBenchmark(sys);
  const claudeRoot = fs.mkdtempSync(`${sys.home}/claude-`);
  fs.writeFileSync(`${claudeRoot}/settings.json`, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'missing-program-xyz' }] }] } }));
  api = createApi(sys, { origin: 'audit', claudeRoot });
  runId = startRun(sys, { id: 'audit.flow', title: 'Audit flow', steps: [{ id: 'one', kind: 'noop' }, { id: 'two', kind: 'approval', needs: ['one'] }] });
  addEvalCases(sys, 'bench.release-notes', [{ kind: 'behaviour', prompt: 'Write release notes for 2.1', must: ['Added'] }], { split: 'heldout', author: 'person:auditor' });
  for (const [ev, extra] of [['session-start', { reason: 'startup', project: 'C://demo' }], ['prompt', { decision: 1, offered: ['bench.release-notes'], tokens: 80 }], ['tool', { tool: 'Skill', subject: 'release-notes' }]] as const) appendSpool(sys.home, { ts: new Date().toISOString(), sid: 'audit-session', host: 'claude-code', ev, ...extra } as any);
});
afterAll(() => sys.dispose());

async function render(el: ReturnType<typeof createElement>): Promise<string> {
  for (let pass = 0; pass < 4; pass++) {
    h.asked.clear();
    renderToString(el);
    const missing = [...h.asked].filter(([k]) => !h.store.has(k));
    if (!missing.length) break;
    for (const [k, [name, args]] of missing) h.store.set(k, await api.call(name, args).catch(() => null));
  }
  return renderToString(el);
}

async function audit(html: string) {
  const dom = new JSDOM(`<!doctype html><html lang="en"><head><title>Synaptome audit</title></head><body><main>${html}</main></body></html>`, { runScripts: 'outside-only' });
  dom.window.eval(axeSource);
  const r = await (dom.window as any).axe.run(dom.window.document, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.map((v: any) => `${v.id} (${v.impact}): ${v.help} — ${v.nodes.slice(0, 2).map((n: any) => n.html.slice(0, 120)).join(' | ')}`);
}

const SCREENS: [string, () => ReturnType<typeof createElement>][] = [
  ['Overview', () => createElement(home.Home)],
  ['Agents and hosts', () => createElement(hostsView.Hosts)],
  ['Library', () => createElement(views.Library)],
  ['Discovery', () => createElement(views.Discovery)],
  ['Queue', () => createElement(views.Queue)],
  ['Security', () => createElement(views.Security)],
  ['Routing', () => createElement(views.Routing)],
  ['Forge', () => createElement(views.Forge)],
  ['Workflows', () => createElement(views.Workflows)],
  ['Run inspector', () => createElement(views.RunInspector, { id: runId })],
  ['Activity', () => createElement(views.Activity)],
  ['Settings', () => createElement(views.Settings, { theme: 'auto', setTheme() {} })],
  ['Capability graph', () => createElement(graph.Graph)],
  ['Get started', () => createElement(screens.GetStarted)],
  ['Sources', () => createElement(screens.Sources)],
  ['Source inspector', () => createElement(screens.SourceInspector, { id: 'github' })],
  ['Notifications', () => createElement(screens.Notifications)],
  ['Integrations', () => createElement(screens.Integrations)],
  ['Agents', () => createElement(screens.Agents)],
  ['Evaluation Lab', () => createElement(screens.EvalLab)],
  ['Eval set inspector', () => createElement(screens.EvalSetInspector, { id: 'bench.release-notes' })],
  ['Sessions', () => createElement(screens.Sessions)],
  ['Host integration', () => createElement(screens.HostIntegration)],
  ['Standing grants', () => createElement(screens.Policy)],
  ['Session inspector', () => createElement(screens.SessionInspector, { id: 'audit-session' })],
];

describe('truthful source state (M3)', () => {
  it('Sources shows what was scanned apart from connectivity', async () => {
    const html = await render(createElement(screens.Sources));
    expect(html).toContain('Connectivity');
    expect(html).toContain('never scanned');
    expect(html).not.toContain('>Health<');
    expect(html).toContain('Continuous discovery has never run. Start it in a terminal: synaptome discover watch');
    for (const screen of [views.Discovery]) {
      const page = await render(createElement(screen));
      expect(page).toContain('Connectivity');
      expect(page).toContain('never scanned');
      expect(page).not.toContain('>Health<');
      expect(page).not.toContain('>Last scan<');
    }
  }, 30_000);

  it('Sessions names a project by its folder, for Windows and POSIX paths alike', async () => {
    appendSpool(sys.home, { ts: new Date().toISOString(), sid: 'win-path-session', host: 'claude-code', project: 'C:\\Users\\someone\\work\\shop-app', ev: 'session-start', reason: 'startup' });
    await api.call('sessions.list');
    h.store.clear();
    const html = await render(createElement(screens.Sessions));
    expect(html).toContain('shop-app');
    expect(html).not.toContain('someone');
  }, 30_000);

  it('Activity shows each event with its evidence class: a host load is OBSERVED, Synaptome actions RECORDED', async () => {
    await api.call('sessions.list');
    const html = await render(createElement(views.Activity));
    expect(html).toContain('Evidence');
    expect(html).toContain('host.capability-loaded');
    expect(html).toMatch(/OBSERVED/);
    expect(html).toMatch(/RECORDED/);
  }, 30_000);
});

describe('source sync fields (M3.3)', () => {
  it('the source inspector shows the last run, where the next scan continues, the rate limit, the next scan and the update rate', async () => {
    h.store.clear();
    const html = await render(createElement(screens.SourceInspector, { id: 'github' }));
    for (const label of ['Last run', 'Continues from', 'Rate limit', 'Next scan', 'Update rate']) expect(html).toContain(label);
    expect(html).toContain('never run');
    expect(await audit(html)).toEqual([]);
  }, 30_000);
});

describe('version panel (M3.4, M9)', () => {
  it('Integrations shows every version in play, flags stale launchers and old sessions, and passes axe', async () => {
    h.store.clear();
    h.store.set('versions.panel:{}', {
      running: { version: '0.3.0', where: 'installed package', path: 'x' },
      schema: { database: 21, code: 21, note: 'up to date' },
      npm: { latest: '0.3.0', next: '0.4.0-beta.1', integrity: {}, tarball: {} },
      service: { state: 'running', version: '0.2.1', since: null },
      projects: [{ dir: 'C:/work/shop', launcher: 'C:/old/synaptome.mjs', launcherVersion: '0.2.1', stale: 'starts version 0.2.1 (C:/old/synaptome.mjs); this copy is 0.3.0' }],
      sessions: [{ id: 's1', project: null, startedAt: null, lastSeenAt: '2026-11-18', state: 'active', note: 'started before the upgrade 0.2.1 -> 0.3.0' }],
      lastUpgrade: { from: '0.2.1', to: '0.3.0', at: '2026-11-18T10:00:00Z', status: 'completed' },
    });
    const html = await render(createElement(screens.Integrations));
    expect(html).toContain('Versions in play');
    expect(html).toContain('0.3.0 (installed package)');
    expect(html).toContain('latest 0.3.0, next 0.4.0-beta.1');
    expect(html).toContain('fix: synaptome self-update launchers --fix');
    expect(html).toContain('1 still run the version from before the last upgrade; restart them');
    expect(await audit(html)).toEqual([]);
    h.store.clear();
  }, 30_000);
});

describe('accessibility (axe-core, WCAG rules except colour contrast)', () => {
  for (const [name, make] of SCREENS) {
    it(`${name} has no violations`, async () => {
      const html = await render(make());
      expect(html.length).toBeGreaterThan(200);
      const violations = await audit(html);
      expect(violations, `\n${violations.join('\n')}`).toEqual([]);
    }, 30_000);
  }
});

describe('what the rows say', () => {
  const local = (year: number, month: number, day: number, hour: number, minute: number) => new Date(year, month - 1, day, hour, minute);

  it('times are those of this computer, and a coming scan has a date', () => {
    expect(when(local(2027, 1, 1, 1, 30).toISOString())).toBe('2027-01-01 01:30');
    expect([when(null), when('x')]).toEqual(['—', '—']);
    const status = { state: 'stopped', since: null, jobs: [{ mode: 'incremental', sourceId: 'github', nextDue: local(2099, 3, 4, 5, 6).toISOString(), due: false }] };
    expect(screens.watchText(status)).toContain('incremental scan of github, due 2099-03-04 05:06.');
  });

  it('a grant shows the local day on which it ends', async () => {
    h.store.set('policy.grants:{}', [{ id: 'g-1', preset: 'static', publishers: ['acme'], expiresAt: local(2099, 1, 1, 1, 30).toISOString(), usedToday: 0, dailyBudget: 5, state: 'expired' }]);
    const html = await render(createElement(screens.Policy));
    h.store.delete('policy.grants:{}');
    expect(html).toContain('>2099-01-01<');
  }, 30_000);

  it('every kind of evaluation run has a result', async () => {
    recordEval(sys, 'bench.release-notes', 'activation', 'router:x', 'completed', [], { positiveRate: 0.75, negativeRate: 0.5 });
    recordEval(sys, 'bench.release-notes', 'functional', 'deterministic', 'completed', [], { passed: 1, total: 1, detail: 'activation-self:pass' });
    h.store.clear();
    for (const screen of [screens.EvalLab, views.Forge]) {
      const html = await render(createElement(screen));
      expect(html).toContain('positives 75%, negatives 50%');
      expect(html).toContain('activation-self:pass');
    }
  }, 30_000);

  it('a connection of a host that is out of date has its own warning', () => {
    const panel = { running: { version: '1', where: 'x' }, schema: { database: 1, code: 1, note: '' }, npm: {}, service: { state: 'stopped' }, lastUpgrade: null, projects: [], sessions: [], hosts: [{ host: 'codex', project: null, stale: 'written by another version' }, { host: 'cursor', project: null, stale: null }] };
    expect(screens.versionRows(panel).filter((r: any) => r.warn)).toEqual([{ k: 'Host codex', v: 'written by another version; fix: synaptome repair --fix', warn: true }]);
  });

  it.each([['5o', undefined], [' ', undefined], ['1.5', undefined], ['-1', undefined], ['', null], ['12', 12]])('a scan limit written as "%s" is saved as %s', async (input, saved) => {
    const run = vi.fn(async () => undefined);
    const toast = vi.fn();
    await screens.setScanLimit({ confirm: async () => ({ input }), run, toast } as any, { id: 'github', title: 'GitHub', gate: { budget: { requestsPerDay: 7 } } });
    if (saved === undefined) {
      expect(run).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(expect.stringMatching(/not saved/i), expect.any(String), true);
    } else expect(run).toHaveBeenCalledWith('sources.setBudget', { id: 'github', scansPerDay: saved, requestsPerDay: 7, maxPerScan: null }, 'Budget saved');
  });
});
