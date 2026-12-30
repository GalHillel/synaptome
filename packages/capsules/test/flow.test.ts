import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agreements, begin, finish, folderOf, forgetCapsules, forRequest, isReady, learn, readAhead, runFor, saidOfLearning, saidOfRunning, textFor, undo } from '../src/index';
import { JOB_FILE, forgetOldFiles, readSamples, samplesOf, saveSample } from '../src/samples';
import { PROGRAM, RULES, asJob, idOf, payments, requestFor } from './payments';

const KEY = `token = ${['sk', 'a1b2c3d4e5f6g7h8'].join('-')}\n`;
let work: ReturnType<typeof payments>;
beforeEach(() => { work = payments(); });
afterEach(() => work.dispose());

describe('a job that repeats', () => {
  it('asks for a program at the second time, and runs it alone only after two equal results without it', () => {
    expect(work.byHand('2026-W12')).toBeNull();
    const second = work.taught();
    expect(second.begun?.kind).toBe('learn');
    expect(second.learned).toEqual({ files: ['reports/2026-W13.txt'], answer: 'The report is ready.', differs: null });
    expect(work.read('reports/2026-W13.txt')).toBe(work.report('2026-W13', 20));
    expect(work.read(JOB_FILE)).toBeNull();
    expect(isReady(work.jobs()[0])).toBe(false);
    expect(work.byHand('2026-W14', 30)).toBeNull();
    expect([agreements(work.jobs()[0]), isReady(work.jobs()[0])]).toEqual([2, true]);

    const { begun } = work.ask('2026-W15', { amount: 40 });
    expect(begun).toMatchObject({ kind: 'done', done: { files: ['reports/2026-W15.txt'], answer: 'The report is ready.' } });
    expect(work.read('reports/2026-W15.txt')).toBe(work.report('2026-W15', 40));
  });

  it('is not learned from a request of the same session, or from one that changed nothing', () => {
    const first = work.ask('2026-W12');
    first.end();
    expect(work.ask('2026-W13').begun).toBeNull();
    const again = work.ask('2026-W14');
    work.put('reports/2026-W14.txt', work.report('2026-W14', 10));
    again.end();
    expect(work.ask('2026-W15').begun?.kind).toBe('learn');
  });

  it('stops for a request that says something the program does not know', () => {
    work.ready();
    const { begun } = work.ask('2026-W15', { request: `${requestFor('2026-W15')} Leave out every payment below 20.` });
    expect(begun?.kind).toBe('offer');
    const said = runFor(work.home, work.project, idOf(begun), work.jobs()[0].key, { week: '2026-W15' });
    expect(said).toEqual({ problem: 'the request says "20", which the program does not know' });
    expect(work.read('reports/2026-W15.txt')).toBeNull();
  });

  it.each([
    ['a new column in the input', (w: typeof work) => w.ask('2026-W15', { input: 'name,amount,kind\nBen,5,paid\nAnna,9,returned\n' })],
    ['a value of another kind in the input', (w: typeof work) => w.ask('2026-W15', { input: 'name,amount\nBen,5 EUR\nAnna,9\n' })],
    ['no rows in the input', (w: typeof work) => w.ask('2026-W15', { input: 'name,amount\n' })],
    ['another rule', (w: typeof work) => { w.put('README.md', RULES.replace('by name', 'by amount')); return w.ask('2026-W15'); }],
    ['another rule with the same form, in a file with a number in its name', (w: typeof work) => { w.put('policy-2026.md', 'Payments below 30 do not count.\n'); return w.ask('2026-W15'); }],
    ['a file less', (w: typeof work) => { fs.rmSync(path.join(w.project, 'policy-2026.md')); return w.ask('2026-W15'); }],
    ['a change in a file that is not kept', (w: typeof work) => { w.put('closed.txt', `${KEY}Leave out Ben.\n`); return w.ask('2026-W15'); }],
    ['quotes in the input', (w: typeof work) => w.ask('2026-W15', { input: 'name,amount\nBen,5\n"Anna",9\n' })],
    ['a new file', (w: typeof work) => { w.put('exceptions.md', 'Payments of Ben do not count.\n'); return w.ask('2026-W15'); }],
  ])('writes nothing when there is %s, and gives the program to be corrected', (_, change) => {
    work.put('policy-2026.md', 'Payments below 3 do not count.\n');
    work.put('closed.txt', KEY);
    work.ready();
    const { begun } = change(work);
    expect(begun?.kind).toBe('changed');
    expect(work.read('reports/2026-W15.txt')).toBeNull();
    expect(work.read(JOB_FILE)).toContain('payments/');
    expect(textFor(begun!, 'synaptome')).toContain(`synaptome capsules learn ${idOf(begun)}`);
  });

  it('knows a changed rule after it was corrected for it, and still gives the earlier results', () => {
    work.ready();
    const key = work.jobs()[0].key;
    const { begun, end } = work.ask('2026-W15', { input: 'name,amount\nBen,5 EUR\nAnna,9\n' });
    work.put(JOB_FILE, asJob('2026-W15', '2026-W14', PROGRAM.replaceAll('Number(amount)', 'parseFloat(amount)')));
    expect(learn(work.home, work.project, idOf(begun))).toMatchObject({ files: ['reports/2026-W15.txt'], differs: null });
    end();
    expect(work.read('reports/2026-W15.txt')).toBe(work.report('2026-W15', 9));
    expect(work.jobs()).toHaveLength(1);
    expect(work.jobs()[0].key).not.toBe(key);
    expect(work.ask('2026-W16', { input: 'name,amount\nBen,5 EUR\nAnna,7\n' }).begun?.kind).toBe('done');
    expect(work.read('reports/2026-W16.txt')).toBe(work.report('2026-W16', 7));
  });

  it('keeps the program it had when the corrected one gives another result for an earlier request', () => {
    work.ready();
    const [{ key }] = work.jobs();
    const { begun } = work.ask('2026-W15', { input: 'name,amount\nBen,5 EUR\nAnna,9\n' });
    work.put(JOB_FILE, asJob('2026-W15', '2026-W14', PROGRAM.replaceAll('Number(amount)', '2 * parseFloat(amount)')));
    const learned = learn(work.home, work.project, idOf(begun));
    expect(learned).toMatchObject({ differs: { difference: { file: 'reports/2026-W12.txt', line: 1, before: 'Anna: 10', now: 'Anna: 20' } } });
    expect(saidOfLearning(learned)).toContain('Decide by the rules of the project which one is right');
    expect(work.jobs().map((job) => job.key)).toEqual([key]);
  });
});

describe('a program that is wrong', () => {
  it('does not count as right for the earlier request, and is shown the first line that differs', () => {
    work.byHand('2026-W12');
    const { begun } = work.ask('2026-W13');
    work.put(JOB_FILE, asJob('2026-W13', '2026-W12', PROGRAM.replace("'total: '", "'sum: '")));
    expect(learn(work.home, work.project, idOf(begun))).toMatchObject({ differs: { difference: { line: 3, before: 'total: 15', now: 'sum: 15' } } });
    expect(work.jobs()[0].examples.map((e) => e.agrees)).toEqual([false, null]);
    work.put(JOB_FILE, asJob('2026-W13', '2026-W12'));
    expect(learn(work.home, work.project, idOf(begun))).toMatchObject({ differs: null });
    expect(work.jobs()).toHaveLength(1);
    expect(work.jobs()[0].examples.map((e) => e.agrees)).toEqual([null, null]);
    expect(work.read('reports/2026-W13.txt')).toBe(work.report('2026-W13', 10));
  });

  it('needs two new equal results after a person or an agent got another one', () => {
    work.taught();
    const other = work.ask('2026-W14', { amount: 30 });
    work.put('reports/2026-W14.txt', 'Anna: 30\nBen: 5\n');
    other.end();
    expect(agreements(work.jobs()[0])).toBe(0);
    work.byHand('2026-W15');
    expect(isReady(work.jobs()[0])).toBe(false);
    work.byHand('2026-W16');
    expect(isReady(work.jobs()[0])).toBe(true);
  });

  it('is not in dispute because something else was written in the same turn', () => {
    work.ready();
    const { end } = work.ask('2026-W15');
    work.put('notes.md', 'a note\n');
    end();
    expect([work.jobs()[0].disputes, isReady(work.jobs()[0])]).toEqual([0, true]);
  });

  it('stays in dispute when the corrected result is put back', () => {
    work.ready();
    const { end } = work.ask('2026-W15');
    work.put('reports/2026-W15.txt', 'corrected by hand\n');
    end();
    work.put('reports/2026-W15.txt', work.report('2026-W15', 10));
    end();
    expect([work.jobs()[0].disputes, isReady(work.jobs()[0])]).toEqual([1, false]);
  });

  it('counts a corrected result once, and is not used any more after the second', () => {
    work.ready();
    const correct = (week: string) => {
      const { begun, session } = work.ask(week);
      expect(begun?.kind).toBe('done');
      work.put(`reports/${week}.txt`, 'corrected by hand\n');
      for (let i = 0; i < 3; i++) finish(work.home, { session, project: work.project });
    };
    correct('2026-W15');
    expect(work.jobs()[0].disputes).toBe(1);
    expect(work.ask('2026-W16').begun).toBeNull();
    work.byHand('2026-W17');
    work.byHand('2026-W18');
    correct('2026-W19');
    expect(work.jobs()[0].disputes).toBe(2);
    expect(work.ask('2026-W20').begun?.kind).toBe('learn');
  });

  it.each([
    ['a value it does not use', "export const values = { week: '2026-W13', name: 'Anna' };\nexport const earlier = { week: '2026-W12', name: 'Anna' };\n", /does not use the value name/],
    ['the week of another request', "export const values = { week: '2026-W12' };\nexport const earlier = { week: '2026-W12' };\n", /"2026-W13" from the request is not one of the values/],
    ['other names for the earlier request', "export const values = { week: '2026-W13' };\nexport const earlier = { weeks: '2026-W12' };\n", /with the earlier values/],
  ])('is refused with %s, and writes nothing', (_, head, problem) => {
    work.byHand('2026-W12');
    const { begun } = work.ask('2026-W13');
    work.put(JOB_FILE, head + PROGRAM);
    const learned = learn(work.home, work.project, idOf(begun));
    expect(learned).toMatchObject({ problem: expect.stringMatching(problem) });
    expect(saidOfLearning(learned)).toMatch(/^Nothing was written/);
    expect(work.read('reports/2026-W13.txt')).toBeNull();
    expect(work.jobs()).toEqual([]);
  });
});

it('refuses a program that says nothing about what changes with the request', () => {
  work.byHand('2026-W12');
  const { begun } = work.ask('2026-W13');
  work.put(JOB_FILE, `export const values = {};\nexport const earlier = {};\n${PROGRAM.replaceAll('values.week', "'2026-W13'")}`);
  expect(learn(work.home, work.project, idOf(begun))).toEqual({ problem: 'the program has no values that change with the request' });
});

describe('a job that is done without the model', () => {
  const claude = { id: 'claude-code' };
  const directly = (week: string, more = {}) => {
    work.put(`payments/${week}.csv`, 'name,amount\nBen,5\nAnna,10\n');
    return forRequest(work.home, { session: 'direct', project: work.project, text: requestFor(week), host: claude, ...more }, true);
  };
  const next = (text: string) => forRequest(work.home, { session: 'direct', project: work.project, text, host: claude, isSmall: true }, true);

  it('answers the person in the agents that can show an answer, and is told to the model once with the next request', () => {
    work.ready();
    const said = JSON.parse(directly('2026-W15')!);
    expect(said).toEqual({ decision: 'block', reason: expect.stringContaining('Written: reports/2026-W15.txt. The report is ready.') });
    expect(said.reason).toContain(`capsules undo ${samplesOf(folderOf(work.home, work.project)).at(-1)!.id}`);
    expect(work.read('reports/2026-W15.txt')).toBe(work.report('2026-W15', 10));
    const told = next('thanks');
    expect(told).toContain('did a request without you');
    expect(told).toContain('Written: reports/2026-W15.txt. It is done.');
    expect(next('thanks')).toBeNull();
  });

  it('is left to the model in another agent, and when a person did not ask for it', () => {
    work.ready();
    expect(directly('2026-W15', { host: { id: 'opencode' } })).toMatch(/^Synaptome did this job already/);
    work.put('payments/2026-W16.csv', 'name,amount\nBen,5\nAnna,10\n');
    expect(forRequest(work.home, { session: 's', project: work.project, text: requestFor('2026-W16'), host: claude })).toMatch(/^Synaptome did this job already/);
  });

  it('goes to the agent after it was taken back, and says nothing of it', () => {
    work.ready();
    directly('2026-W15');
    const folder = folderOf(work.home, work.project);
    undo(folder, samplesOf(folder).at(-1)!.id);
    expect(work.jobs()[0]).toMatchObject({ disputes: 1 });
    expect(next('hello')).toBeNull();
    expect(directly('2026-W15')).toBeNull();
    expect(work.read('reports/2026-W15.txt')).toBeNull();
  });

  it('counts as wrong when it is corrected with a later request of the session, once, and not when another job writes the file again', () => {
    work.ready();
    directly('2026-W15');
    directly('2026-W15');
    finish(work.home, { session: 'direct', project: work.project });
    expect(work.jobs()[0].disputes).toBe(0);
    const { end } = work.ask('2026-W99', { session: 'direct', request: 'Correct the last report, please: the amount of Ben is wrong in it.' });
    work.put('reports/2026-W15.txt', 'corrected\n');
    end();
    finish(work.home, { session: 'direct', project: work.project });
    expect([work.jobs()[0].disputes, isReady(work.jobs()[0])]).toEqual([1, false]);
  });
});

describe('what a program wrote', () => {
  it('goes back as it was, unless somebody changed it after', () => {
    work.ready();
    work.put('reports/2026-W15.txt', 'an old draft\n');
    const { begun } = work.ask('2026-W15');
    const folder = folderOf(work.home, work.project);
    expect(begun?.kind).toBe('done');
    work.put('reports/2026-W15.txt', 'changed by a person\n');
    expect(() => undo(folder, idOf(begun))).toThrow('reports/2026-W15.txt was changed after the job, so nothing was undone');
    work.put('reports/2026-W15.txt', work.report('2026-W15', 10));
    expect(undo(folder, idOf(begun))).toEqual(['reports/2026-W15.txt']);
    expect(work.read('reports/2026-W15.txt')).toBe('an old draft\n');
    expect(() => undo(folder, idOf(begun))).toThrow('nothing to undo');
  });

  it('does not stand in the place of a file that changed after the request', () => {
    work.ready();
    const { begun } = work.ask('2026-W15', { request: `Good morning! ${requestFor('2026-W15')}` });
    expect(begun?.kind).toBe('offer');
    work.put('reports/2026-W15.txt', 'written by a person\n');
    const said = runFor(work.home, work.project, idOf(begun), work.jobs()[0].key, { week: '2026-W15' });
    expect(said).toEqual({ problem: 'reports/2026-W15.txt was changed in the meantime' });
    expect(saidOfRunning(said, 'synaptome capsules learn 1')).toMatch(/^Nothing was written/);
    expect(work.read('reports/2026-W15.txt')).toBe('written by a person\n');
  });

  it('is asked for again with the names of the values that are missing', () => {
    work.ready();
    const { begun } = work.ask('2026-W15', { request: `Good morning! ${requestFor('2026-W15')}` });
    const [{ key }] = work.jobs();
    expect(textFor(begun!, 'synaptome')).toContain(`synaptome capsules run ${idOf(begun)} ${key} week="2026-W15"`);
    expect(runFor(work.home, work.project, idOf(begun), key, {})).toEqual({ problem: 'the program needs week="2026-W12"' });
    expect(runFor(work.home, work.project, idOf(begun), 'other', {})).toEqual({ problem: 'this program is not kept any more' });
    expect(saidOfRunning(runFor(work.home, work.project, idOf(begun), key, { week: '2026-W15' }), '')).toBe('Written: reports/2026-W15.txt. The report is ready.');
  });
});

describe('what is kept', () => {
  it('holds each text once, and no file that holds a key', () => {
    work.put('notes.txt', `token = ${['sk', 'a1b2c3d4e5f6g7h8'].join('-')}\n`);
    work.ready();
    const folder = folderOf(work.home, work.project);
    const kept = fs.readdirSync(path.join(folder, 'texts')).map((name) => fs.readFileSync(path.join(folder, 'texts', name), 'utf8')).join('');
    expect(kept).not.toContain('a1b2c3d4');
    expect(kept.split('# Payments')).toHaveLength(2);
    expect(samplesOf(folder)[2].before.files['README.md']).toBe(RULES.trimEnd());
    expect(samplesOf(folder)[0].before.closed).toEqual([expect.stringMatching(/^notes\.txt \d+$/)]);
  });

  it('is forgotten after thirty days, except what a program rests on', () => {
    work.taught();
    work.ask('2026-W14').end();
    const folder = folderOf(work.home, work.project);
    const old = new Date(Date.now() - 31 * 864e5);
    for (const name of fs.readdirSync(folder, { recursive: true }).map(String)) if (name.endsWith('.json')) fs.utimesSync(path.join(folder, name), old, old);
    const ids = samplesOf(folder).map((sample) => sample.id);
    expect(forgetOldFiles(folder, new Set(ids.slice(0, 2))).map((sample) => sample.id)).toEqual(ids.slice(0, 2));
    expect(samplesOf(folder)[0].before.files['payments/2026-W12.csv']).toBe('name,amount\nBen,5\nAnna,10');
  });

  it('is at most forty examples at the end of a turn, and before a request when no turn ends', () => {
    work.ask('2026-W12').end();
    const folder = folderOf(work.home, work.project);
    const [first] = samplesOf(folder);
    const more = (n: number, from: number) => Array.from({ length: n }, (_, i) => saveSample(folder, { ...first, id: `2020${String(from + i).padStart(13, '0')}-abcdef`, session: 'earlier' }));
    more(60, 0);
    work.ask('2026-W13').end();
    expect(samplesOf(folder)).toHaveLength(40);
    more(60, 100);
    expect(readAhead(work.home, work.project)!.samples).toHaveLength(40);
    expect(samplesOf(folder)).toHaveLength(40);
  });

  it('is not older than thirty days when a request reads it', () => {
    work.ask('2026-W12').end();
    const folder = folderOf(work.home, work.project);
    const [sample] = samplesOf(folder);
    const old = new Date(Date.now() - 31 * 864e5);
    saveSample(folder, { ...sample, at: old.toISOString() });
    fs.utimesSync(path.join(folder, 'samples', `${sample.id}.json`), old, old);
    expect(readAhead(work.home, work.project)!.samples).toEqual([]);
    expect(samplesOf(folder)).toEqual([]);
  });

  it('is not cleaned before a request when nothing is old', () => {
    work.ready();
    const looks = vi.spyOn(fs, 'statSync');
    readAhead(work.home, work.project);
    const kept = looks.mock.calls.filter(([file]) => String(file).startsWith(folderOf(work.home, work.project)));
    looks.mockRestore();
    expect(kept).toEqual([]);
  });

  it('loses a text that no example holds at the end of a turn', () => {
    const turn = work.ask('2026-W12');
    const texts = path.join(folderOf(work.home, work.project), 'texts');
    const old = new Date(Date.now() - 2 * 36e5);
    fs.writeFileSync(path.join(texts, 'unused.json'), '{}');
    fs.utimesSync(path.join(texts, 'unused.json'), old, old);
    turn.end();
    expect(fs.readdirSync(texts)).not.toContain('unused.json');
  });

  it('is left out when a text of it is gone', () => {
    work.byHand('2026-W12');
    const folder = folderOf(work.home, work.project);
    for (const name of fs.readdirSync(path.join(folder, 'texts'))) fs.rmSync(path.join(folder, 'texts', name));
    expect(samplesOf(folder)).toEqual([]);
    expect(work.ask('2026-W13').begun).toBeNull();
    expect(samplesOf(folder)[0].before.files['README.md']).toBe(RULES.trimEnd());
  });

  it('goes away when it is asked to', () => {
    work.taught();
    const folder = folderOf(work.home, work.project);
    expect(forgetCapsules(folder, 'other')).toBe(false);
    expect(forgetCapsules(folder, work.jobs()[0].key)).toBe(true);
    expect(work.jobs()).toEqual([]);
    expect(forgetCapsules(folder)).toBe(true);
    expect(fs.existsSync(folder)).toBe(false);
    expect(forgetCapsules(folder)).toBe(false);
  });

  it('is nothing for a project that is too large, or is the home of a person', () => {
    work.put('large.txt', 'word '.repeat(500_000));
    expect(work.ask('2026-W12').begun).toBeNull();
    expect(fs.existsSync(folderOf(work.home, work.project))).toBe(false);
  });

  it('takes a project of many files in more than one request', () => {
    for (let i = 0; i < 150; i++) work.put(`notes/${i}.md`, `note ${i}\n`);
    work.ask('2026-W12').end();
    const folder = folderOf(work.home, work.project);
    expect(samplesOf(folder)).toEqual([]);
    work.ask('2026-W13').end();
    expect(Object.keys(samplesOf(folder)[0].before.files)).toHaveLength(153);
  });

  it('is offered in the same way when its examples were read before, and those are read again the next time', async () => {
    work.byHand('2026-W12');
    const folder = folderOf(work.home, work.project);
    await readSamples(work.home, work.project);
    const [sample] = samplesOf(folder);
    saveSample(folder, { ...sample, session: 'changed since' });
    expect(samplesOf(folder)[0].session).toBe('changed since');
    await readSamples(work.home, work.project);
    const begun = begin(work.home, { session: 'x', project: work.project, request: requestFor('2026-W13') }, readAhead(work.home, work.project));
    expect(begun).toMatchObject({ kind: 'learn', earlier: { id: sample.id } });
  });

  it('is said to an agent as a command of the program that is installed', () => {
    work.byHand('2026-W12');
    work.put('payments/2026-W13.csv', 'name,amount\nBen,5\n');
    const said = forRequest(work.home, { session: 'x', project: work.project, text: requestFor('2026-W13') });
    expect(said).toContain(`node "${path.join(work.home, 'launch.mjs')}" capsules learn `);
    expect(said).toContain(requestFor('2026-W12'));
  });
});
