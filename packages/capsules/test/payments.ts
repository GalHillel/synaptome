import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Begun, begin, finish, folderOf, jobsOf, learn } from '../src/index';
import { JOB_FILE } from '../src/samples';

export const RULES = '# Payments\n\nA report has one line for each person, ordered by name, and the total at the end.\n';
export const PROGRAM = `const rows = (text) => text.trim().split('\\n').slice(1).map((line) => line.split(','));
export default ({ values, read }) => {
  const sums = {};
  for (const [name, amount] of rows(read('payments/' + values.week + '.csv'))) sums[name] = (sums[name] ?? 0) + Number(amount);
  const lines = Object.keys(sums).sort().map((name) => name + ': ' + sums[name]);
  const total = Object.values(sums).reduce((a, b) => a + b, 0);
  return { write: { ['reports/' + values.week + '.txt']: [...lines, 'total: ' + total, ''].join('\\n') }, answer: 'The report is ready.' };
};
`;
export const asJob = (now: string, before: string, code = PROGRAM) => `export const values = { week: '${now}' };\nexport const earlier = { week: '${before}' };\n${code}`;
export const requestFor = (week: string) => `Write the payments report for week ${week}, the way README.md says it, and tell me when it is there.`;

export function payments() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-capsules-'));
  const project = path.join(home, 'work');
  const place = (name: string) => path.join(project, name);
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(place(name)), { recursive: true });
    fs.writeFileSync(place(name), text);
  };
  const read = (name: string) => (fs.existsSync(place(name)) ? fs.readFileSync(place(name), 'utf8') : null);
  put('README.md', RULES);
  let sessions = 0;

  const report = (week: string, amount: number) => `Anna: ${amount}\nBen: 5\ntotal: ${amount + 5}\n`;
  const ask = (week: string, { amount = 10, request = requestFor(week), input, session = `s${++sessions}` }: { amount?: number; request?: string; input?: string; session?: string } = {}) => {
    put(`payments/${week}.csv`, input ?? `name,amount\nBen,5\nAnna,${amount}\n`);
    return { session, begun: begin(home, { session, project, request }), end: () => finish(home, { session, project }) };
  };
  const byHand = (week: string, amount = 10) => {
    const { begun, end } = ask(week, { amount });
    put(`reports/${week}.txt`, report(week, amount));
    end();
    return begun;
  };
  const taught = () => {
    byHand('2026-W12', 10);
    const { begun, session, end } = ask('2026-W13', { amount: 20 });
    put(JOB_FILE, asJob('2026-W13', '2026-W12'));
    const id = idOf(begun);
    const learned = learn(home, project, id);
    end();
    return { begun, id, learned, session };
  };
  const ready = () => {
    taught();
    byHand('2026-W14', 30);
  };
  return { home, project, put, read, ask, byHand, taught, ready, report, jobs: () => jobsOf(folderOf(home, project)), dispose: () => fs.rmSync(home, { recursive: true, force: true }) };
}

export function idOf(begun: Begun | null): string {
  if (!begun) throw new Error('nothing began');
  return begun.kind === 'done' ? begun.done.undo : begun.sample.id;
}
