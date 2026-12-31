import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proven, readSessions } from '../../../scripts/v2-gate/sessions.mjs';
import { sessionFolder } from '../../../scripts/proof/folders';
import { aboutRun } from '../../../scripts/proof/run';

interface Turn { status?: number; use?: { input: number; output: number } | null; counted?: { input: number; output: number } }
interface Asked { task: string; type?: string; environment?: string; synaptome?: boolean; round?: number; solved?: boolean; seconds?: number; turns?: Turn[]; said?: object }
const SETTINGS = { agent: 'agent@1', runtime: 'r1', model: 'm1', context: 65536, minutes: 120, crowd: 'c1' };
const ABOUT = { ...SETTINGS, package: 'p1' };
let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'session-gate-')); });
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

function keep(job: string, asked: Asked[], about: { round?: number } & Record<string, unknown> = {}) {
  const lines = asked.map(({ turns = [{ use: { input: 90, output: 10 } }], said = {}, ...a }) => {
    const requests = path.join(folder, job, sessionFolder(a.task, job, about.round), 'requests');
    fs.mkdirSync(requests, { recursive: true });
    fs.writeFileSync(path.join(requests, 'turns.jsonl'), turns.map((t, i) => JSON.stringify({ n: i + 1, protocol: 'chat', status: t.status ?? 200, use: t.use ?? null })).join('\n'));
    fs.writeFileSync(path.join(requests, 'counted.json'), JSON.stringify(Object.fromEntries(turns.flatMap((t, i) => (t.counted ? [[i + 1, t.counted]] : [])))));
    const used = turns.map((t) => t.use ?? t.counted).filter((u) => !!u);
    return { type: 'fix', environment: 'clean', synaptome: false, round: 1, solved: true, seconds: 5, turns: used.length, total: used.reduce((n, u) => n + u.input + u.output, 0), ...a, ...said };
  });
  fs.writeFileSync(path.join(folder, job, 'about.json'), JSON.stringify({ ...ABOUT, arm: job, ...about }));
  fs.writeFileSync(path.join(folder, job, 'sessions.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
}
const problems = () => readSessions(folder, 'p1', SETTINGS).problems;

describe('the raw evidence of the sessions', () => {
  it('is read from every job, and its tokens are added up again from the requests', () => {
    keep('one', [{ task: 'a' }, { task: 'b', turns: [{ use: { input: 5, output: 1 } }, { counted: { input: 7, output: 2 } }, { status: 400 }] }]);
    keep('two', [{ task: 'a', synaptome: true, environment: 'crowded' }]);
    const { sessions, problems: found } = readSessions(folder, 'p1', SETTINGS);
    expect(found).toEqual([]);
    expect(sessions.map((s: { task: string; total: number }) => [s.task, s.total])).toEqual([['a', 100], ['b', 15], ['a', 100]]);
  });

  it.each([
    ['a total that was typed', { said: { total: 40 } }, 'one, a: the requests add up to 100 tokens in 1 turns, not to 40 in 1'],
    ['fewer turns than were sent', { said: { turns: 0 } }, 'one, a: the requests add up to 100 tokens in 1 turns, not to 100 in 0'],
    ['a request that nobody counted', { turns: [{ use: { input: 90, output: 10 } }, {}] }, 'one, a: the requests add up to 100 tokens in 1 turns, not to 100 in 1'],
  ])('refuses %s', (_, change, problem) => {
    keep('one', [{ task: 'a', ...change }]);
    expect(problems()).toEqual([problem]);
  });

  it('refuses another package, other settings and other skills, but not a session without Synaptome from before', () => {
    keep('old', [{ task: 'a' }], { package: 'p0' });
    expect(problems()).toEqual([]);
    keep('old', [{ task: 'a', synaptome: true }], { package: 'p0' });
    keep('model', [{ task: 'a' }], { model: 'm2', minutes: 60 });
    keep('skills', [{ task: 'a', environment: 'crowded' }], { crowd: null });
    keep('layer', [{ task: 'a' }], { changed: ['code.whole=true'] });
    expect(problems()).toEqual(['layer: it tried single settings and is no proof: code.whole=true', 'model: other settings than the frozen ones: model, minutes', 'old, a: another package', 'skills, a: other skills than the chosen ones']);
  });

  it('finds the requests of a later round, and of a version that is repeated in it', () => {
    keep('second', [{ task: 'a', round: 2 }, { task: 'copy-4', type: 'copy', round: 5 }], { round: 2 });
    keep('third', [{ task: 'a', round: 3 }], { round: 3 });
    keep('first', [{ task: 'copy-4', type: 'copy', round: 5 }], { round: 1 });
    expect(problems()).toEqual([]);
    fs.renameSync(path.join(folder, 'third', 'a-third-3'), path.join(folder, 'third', 'a-third'));
    expect(problems()).toEqual(['third, a: its requests are missing']);
  });

  it('refuses missing evidence', () => {
    expect(problems()).toEqual(['no session was recorded']);
    keep('one', [{ task: 'a' }, { task: 'b', synaptome: true, said: { total: 0, turns: 0 } }]);
    for (const task of ['a', 'b']) fs.rmSync(path.join(folder, 'one', `${task}-one`), { recursive: true });
    fs.mkdirSync(path.join(folder, 'two'));
    expect(problems()).toEqual(['one, a: its requests are missing', 'two: it does not say what ran, or has no sessions']);
  });

  it('says what ran, with the signatures of the package and of the list of skills', () => {
    const file = path.join(folder, 'x');
    fs.writeFileSync(file, 'content');
    const sha = createHash('sha256').update('content').digest('hex');
    const env = { AGENT: 'agent@1', RUNTIME_SHA256: 'r1', MODEL_SHA256: 'm1' };
    expect(aboutRun({ arm: 'clean', context: 1, minutes: 2 }, { package: file, skills: file }, env)).toEqual({ arm: 'clean', round: 1, context: 1, minutes: 2, agent: 'agent@1', runtime: 'r1', model: 'm1', package: sha, crowd: sha });
    expect(aboutRun({ arm: 'clean', context: 1, minutes: 2, round: 3 }, {}, {})).toMatchObject({ round: 3, agent: null, package: null, crowd: null });
    expect(aboutRun({ arm: 'clean', context: 1, minutes: 2, changed: ['without ranking'] }, {}, {})).toHaveProperty('changed', ['without ranking']);
  });
});

describe('the gates for savings and quality', () => {
  const TYPES = ['fix', 'build'];
  const mixed = Array.from({ length: 36 }, (_, i) => ({ task: `t${i}`, type: TYPES[i % 2] }));
  const plan = { allowedLoss: 0.05, mixed, simple: ['hello'], routine: ['clean', 'crowded'].map((environment) => ({ environment, families: ['sales'], versions: 4, sampled: 3 })) };
  const both = ['clean', 'crowded'].flatMap((environment) => [false, true].map((synaptome) => ({ environment, synaptome })));
  const session = (s: object, i: number) => ({ round: 1, solved: true, turns: 5, seconds: 5, total: 1000 + i, ...s });
  const all = (change: (s: any, i: number) => void = () => {}) => {
    const sessions = [
      ...both.flatMap((arm) => mixed.map((t, i) => session({ ...t, ...arm, solved: arm.synaptome || i % 3 === 0, total: arm.synaptome ? 200 + i : 1000 + i, turns: arm.synaptome ? 3 : 5 }, i))),
      ...both.flatMap((arm) => Array.from({ length: arm.synaptome ? 4 : 3 }, (_, i) => session({ task: `sales-${i}`, type: 'sales', ...arm, round: i + 1, total: arm.synaptome ? 10 : 1000 + i }, i))),
      ...both.map((arm) => session({ task: 'hello', type: 'simple', ...arm }, 0)),
    ];
    sessions.forEach(change);
    return { sessions, problems: [] };
  };

  it('pass together and show each kind of work by itself', () => {
    const { G1, G2 } = proven(all(), plan, []);
    expect([G1.ok, G2.ok]).toEqual([true, true]);
    expect(G1.detail.split('\n').map((l: string) => l.replace(/[\d.]+% \(.*\)/, 'N'))).toEqual(['mixed, clean: N, measured after round 1', 'mixed, crowded: N, measured after round 1', 'routine, clean: N, computed', 'routine, crowded: N, computed']);
    expect(G2.detail).toContain('mixed, clean: solved 33.3% to 100.0%');
    expect(G2.detail.match(/, proven better/g)).toHaveLength(2);
  });

  it('passes work that is proven not worse, and does not call it better', () => {
    const { G2 } = proven(all((s, i) => { s.solved = s.type === 'sales' || i % 3 > 0; }), plan, []);
    expect(G2.ok).toBe(true);
    expect(G2.detail).toContain('at most 5.0% fewer may be solved');
    expect(G2.detail).not.toContain('proven better');
  });

  it('refuses a loss that may be larger than the allowed one, more turns, and an allowed loss that nobody set', () => {
    const uncertain = () => all((s, i) => { if (s.type !== 'sales') s.solved = (i + (s.synaptome ? 1 : 0)) % 2 > 0; });
    expect(proven(uncertain(), plan, []).G2.ok).toBe(false);
    expect(proven(uncertain(), { ...plan, allowedLoss: 0.99 }, []).G2.detail).not.toContain('proven better');
    expect(proven(all((s) => { if (s.synaptome) s.turns = 6; }), plan, []).G2.ok).toBe(false);
    for (const allowedLoss of [null, undefined, -0.1, 1, '0.05']) {
      const { G1, G2 } = proven(all(), { ...plan, allowedLoss }, []);
      expect([G1.ok, G2.ok]).toEqual([true, false]);
      expect(G2.detail).toContain('the largest loss of quality that is allowed was not set before the proof');
    }
  });

  it('fail apart: tokens in one environment, or quality of the same sessions', () => {
    const more = proven(all((s) => { if (s.environment === 'crowded' && s.synaptome && s.type !== 'sales') s.total *= 4; }), plan, []);
    expect([more.G1.ok, more.G2.ok]).toEqual([false, true]);
    const worse = proven(all((s) => { if (s.synaptome && s.type === 'build') s.solved = false; }), plan, []);
    expect([worse.G1.ok, worse.G2.ok]).toEqual([true, false]);
    expect(worse.G2.detail).toContain('harmed: build');
  });

  it('refuse work that changed after it was frozen, problems in the evidence and missing sessions', () => {
    for (const [evidence, changed, detail] of [
      [all(), ['analyse.ts'], 'changed after it was frozen: analyse.ts'],
      [{ ...all(), problems: ['one, a: another package'] }, [], '1 problems in the evidence:\none, a: another package'],
      [{ ...all(), sessions: all().sessions.slice(1) }, [], '1 sessions are missing or cannot be used:\nt0, clean, without Synaptome, round 1: 0 sessions'],
      [{ sessions: [], problems: [] }, [], 'round 0 is not one of 1 to 3'],
      [all((s, i) => { if (!i) s.round = 4; }), [], 'round 4 is not one of 1 to 3'],
    ] as const) expect(proven(evidence, plan, changed)).toEqual({ G1: { ok: false, detail }, G2: { ok: false, detail } });
  });
});
