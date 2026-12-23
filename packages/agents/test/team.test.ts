import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ModelProvider, setSetting, tempSystem } from '@synaptome/core';
import { buildProviders } from '@synaptome/providers';
import { defaultRunners, findWorkflow, getRun, modelRunner, runWorkflow, startRun } from '@synaptome/workflow';
import { agentRunner, parseContract, trace } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
let repo: string;
const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
beforeEach(() => {
  sys = tempSystem();
  setSetting(sys.db, 'workflow.approvalRequiredFor', []);
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-team-'));
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'app.js'), 'start\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(repo, { recursive: true, force: true });
});

const block = (verdict: unknown) => `Done.\n\`\`\`json\n${JSON.stringify({ summary: 's', verdict, notes: {} })}\n\`\`\``;
function team(answers: { reviewer?: string[]; tester?: string[] }) {
  const roles: string[] = [];
  const calls: { role: string; args: string[]; prompt: string }[] = [];
  const left = { reviewer: [...(answers.reviewer ?? [])], tester: [...(answers.tester ?? [])] };
  const provider: ModelProvider = {
    id: 'claude-code-headless', title: 'fake', availability: async () => ({ available: true, authenticated: true, detail: '' }),
    async complete(req) {
      const role = /research specialist/.test(req.system!) ? 'researcher' : /architect/.test(req.system!) ? 'architect' : /implementer/.test(req.system!) ? 'implementer' : /reviewer/.test(req.system!) ? 'reviewer' : 'tester';
      roles.push(role);
      calls.push({ role, args: req.extraArgs ?? [], prompt: req.prompt });
      if (role === 'implementer') fs.writeFileSync(path.join(repo, `feature-${roles.filter((r) => r === role).length}.js`), 'x\n');
      const text = role === 'reviewer' || role === 'tester' ? (left[role].shift() ?? block('pass')) : block('n/a');
      return { ok: true, text, ms: 1, usage: { inputTokens: 100, outputTokens: 10 } };
    },
  };
  return { roles, calls, provider };
}
const runTeam = async (t: ReturnType<typeof team>, before: (id: string) => void = () => undefined) => {
  const def = structuredClone(findWorkflow(sys, 'team.build')!.def);
  for (const s of def.steps) if (s.retry) s.retry.backoffMs = 1;
  const id = startRun(sys, def, { task: 'x', workdir: repo });
  before(id);
  const r = await runWorkflow(sys, id, { runners: defaultRunners({ agent: agentRunner({ providers: buildProviders(sys, { env: {}, claude: t.provider }) }) }) });
  const steps = getRun(sys, id)!.steps;
  return { id, status: r.status, step: (n: string) => steps.find((s) => s.id === n)!, report: steps.find((s) => s.id === 'report')!.output as any };
};

describe('a team run succeeds only when the last review and the last tests pass', () => {
  it('failing tests start a repair although the review passed; both are repeated after it', async () => {
    const t = team({ tester: [block('changes'), block('pass')] });
    const r = await runTeam(t);
    expect(r.status).toBe('succeeded');
    expect(t.roles.filter((x) => x === 'implementer')).toHaveLength(2);
    expect(t.roles.filter((x) => x === 'reviewer')).toHaveLength(2);
    expect(t.roles.filter((x) => x === 'tester')).toHaveLength(2);
  });

  it('a run whose final tests fail is a failed run', async () => {
    const r = await runTeam(team({ reviewer: [block('changes')], tester: [block('pass'), block('changes')] }));
    expect(r.status).toBe('failed');
    expect(r.report).toMatchObject({ finalTests: 'changes', finalReview: 'pass' });
  });

  it('a run whose second review still asks for changes is a failed run', async () => {
    expect((await runTeam(team({ reviewer: [block('changes'), block('changes')] }))).status).toBe('failed');
  });

  it.each([
    ['prose without a verdict', 'This must be changed: it deletes the wrong file.'],
    ['a verdict nobody defined', block('fail')],
    ['no opinion', block('n/a')],
  ])('%s from the reviewer is asked for once more and never counts as agreement', async (_name, answer) => {
    const t = team({ reviewer: [answer, answer] });
    const r = await runTeam(t);
    expect(r.status).toBe('failed');
    expect(t.roles.filter((x) => x === 'reviewer')).toHaveLength(2);
    expect(r.step('review').error).toMatch(/verdict/);
    expect((await runTeam(team({ reviewer: [answer] }), () => git('stash', '-u', '-q'))).status).toBe('succeeded');
  });

  it('the report lists the files of the repair too', async () => {
    const r = await runTeam(team({ reviewer: [block('changes')] }));
    expect(r.report.changes.status).toEqual(['?? feature-1.js', '?? feature-2.js']);
  });
});

it('reads the contract with a fence inside a text, in any letter case, and the last one of several', () => {
  const inner = JSON.stringify({ summary: 'use ```js\ncode\n``` here', verdict: 'changes', notes: { a: '```json' } });
  expect(parseContract(`text\n\`\`\`json\n${inner}\n\`\`\`\n`)).toMatchObject({ verdict: 'changes', parsed: true });
  expect(parseContract(`\`\`\`JSON\n{"summary":"s","verdict":"Pass"}\n\`\`\``)).toMatchObject({ verdict: 'pass', parsed: true });
  expect(parseContract(`${block('pass')}\nAfter another look:\n${block('changes')}`)).toMatchObject({ verdict: 'changes' });
});

describe('the working copy', () => {
  it('a team does not start on work that is not committed, before any call is paid for', async () => {
    fs.writeFileSync(path.join(repo, 'app.js'), 'my unsaved idea\n');
    const t = team({});
    const r = await runTeam(t);
    expect(r.status).toBe('failed');
    expect(t.roles).toEqual([]);
    expect(r.step('research').error).toMatch(/not committed.*app\.js/);
    expect(fs.readFileSync(path.join(repo, 'app.js'), 'utf8')).toBe('my unsaved idea\n');
  });

  it('a team does not start when git cannot say what is not committed', async () => {
    fs.writeFileSync(path.join(repo, 'app.js'), 'my unsaved idea\n');
    fs.writeFileSync(path.join(repo, '.git', 'index'), 'damaged');
    const t = team({});
    const r = await runTeam(t);
    expect(r.status).toBe('failed');
    expect(t.roles).toEqual([]);
    expect(r.step('research').error).toMatch(/git status failed/);
  });

  it('new files count as not committed, also where git is told to hide them', async () => {
    git('config', 'status.showUntrackedFiles', 'no');
    fs.writeFileSync(path.join(repo, 'draft.js'), 'my new file\n');
    const t = team({});
    expect((await runTeam(t)).step('research').error).toMatch(/not committed.*draft\.js/);
    expect(t.roles).toEqual([]);
  });

  it('agents get git commands only in a form that cannot write a file', async () => {
    const t = team({});
    await runTeam(t);
    for (const c of t.calls) expect(c.args.filter((a) => /git/.test(a) && a.includes('*'))).toEqual([]);
    expect(t.calls.find((c) => c.role === 'reviewer')!.args).toContain('Bash(git diff HEAD)');
  });
});

describe('budgets', () => {
  const model = (complete: ModelProvider['complete']): ModelProvider => ({ id: 'claude-code-headless', title: 'fake', availability: async () => ({ available: true, authenticated: true, detail: '' }), complete });
  const two = (budget: object) => ({ id: 't.model', title: 't', permissions: ['api'], budget, steps: ['a', 'b'].map((id, i) => ({ id, kind: 'model', permissions: ['api'], needs: i ? ['a'] : [], with: { prompt: 'hi' } })) });

  it('hold for plain model steps, which also appear in the trace', async () => {
    setSetting(sys.db, 'workflow.agenticCallTokens', 5000);
    let n = 0;
    const id = startRun(sys, two({ tokens: 9000 }));
    const r = await runWorkflow(sys, id, { runners: { model: modelRunner(model(async () => (n++, { ok: true, text: 'x', ms: 1, usage: { inputTokens: 5000, outputTokens: 10 } }))) } });
    expect(r.status).toBe('failed');
    expect(n).toBe(1);
    expect(getRun(sys, id)!.steps[1].error).toMatch(/budget/);
    expect(trace(sys, id)!.totals).toMatchObject({ calls: 1, tokens: 5010 });
  });

  it('count the time of work and not the time a person took to approve', async () => {
    const r = await runTeam(team({}), (id) => sys.db.run('UPDATE workflow_runs SET created_at = ? WHERE id = ?', new Date(Date.now() - 91 * 60_000).toISOString(), id));
    expect(r.status).toBe('succeeded');
    const slow = startRun(sys, two({ ms: 300 }));
    const res = await runWorkflow(sys, slow, { runners: { model: modelRunner(model(async () => { await new Promise((d) => setTimeout(d, 400)); return { ok: true, text: 'x', ms: 400 }; })) } });
    expect(res.status).toBe('failed');
    expect(getRun(sys, slow)!.steps[1].error).toMatch(/time budget used/);
  });
});
