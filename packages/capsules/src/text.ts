import path from 'node:path';
import { type Ahead, type Begun, type Tried, begin } from './begin';
import { agreements } from './jobs';
import type { Learned } from './learn';
import { JOB_FILE, folderOf, samplesOf, saveSample } from './samples';

const LONGEST_REQUEST = 600;
const SHOWS_AN_ANSWER = ['claude-code', 'codex'];
const LONGEST_CHANGE = 200;
const quoted = (request: string, most = LONGEST_REQUEST) => `"${request.replace(/\s+/g, ' ').trim().slice(0, most)}"`;

const SHAPE = `export const values = { name: 'value' };   // what this request says and another one says differently
export const earlier = { name: 'value' };  // the same names for the earlier request
export default ({ values, files, read }) => {
  return { write: { 'path/of/file': 'its whole text' }, answer: 'one sentence for the person' };
};`;

const correct = (why: string, learning: string) => `${why.slice(0, LONGEST_CHANGE)}. The program is in ${JOB_FILE}. Read what changed, correct the program for it and set its values for this request. Then run:
${learning}
It writes the files and checks the program with the earlier requests.`;

export function textFor(begun: Begun, command: string): string {
  switch (begun.kind) {
    case 'done':
      return `Synaptome did this job already, with a program that gave the right result ${agreements(begun.job)} times before. Written: ${begun.done.files.join(', ')}. Use no tools. Answer in one sentence${begun.done.answer ? `: ${begun.done.answer}` : ' that it is done'}`;
    case 'offer': {
      const before = begun.job.examples[0].values;
      const names = Object.keys(before).map((name) => (name in begun.values ? `${name}=${JSON.stringify(begun.values[name])}` : `${name}="…"`)).join(' ');
      const open = Object.keys(before).filter((name) => !(name in begun.values)).map((name) => `${name} (last time ${JSON.stringify(before[name])})`);
      const added = begun.added.length ? ` New in this request: ${quoted(begun.added.join(' '), LONGEST_CHANGE)} If that changes the job, do not run it and do the whole request yourself.` : '';
      return `Synaptome has a program that did this kind of job before.${added} If this is the same job, run only this${open.length ? ` with ${open.join(' and ')} from the request` : ''}, and answer in one sentence:\n${command} capsules run ${begun.sample.id} ${begun.job.key} ${names}`;
    }
    case 'changed':
      return `Synaptome has a program for this job, but something changed: ${correct(begun.why, `${command} capsules learn ${begun.sample.id}`)}`;
    case 'learn':
      return `This looks like the job of ${begun.earlier.at.slice(0, 10)}: ${quoted(begun.earlier.request)}. If it is the same kind of job, do it with a small program, so that it needs no work the next time:
1. Read the files that say how the job is done, and the input.
2. Write ${JOB_FILE}:
${SHAPE}
files is the list of paths, read(path) gives a text. The program gets everything from values and files: no imports, no clock, nothing random.
3. Run: ${command} capsules learn ${begun.sample.id}
It writes the files here and compares the program with the result of the earlier request.`;
  }
}

export function saidOfLearning(learned: Learned): string {
  if ('problem' in learned) return `Nothing was written: ${learned.problem}. Correct ${JOB_FILE} and run this again.`;
  const written = `Written: ${learned.files.join(', ')}.`;
  if (!learned.differs) return `${written} The earlier request gives its earlier result too. Answer the person now.`;
  const { difference, request } = learned.differs;
  const where = difference.line ? `${difference.file} line ${difference.line}: it was "${difference.before}", the program gives "${difference.now}"` : `${difference.file} was ${difference.before} and is ${difference.now} now`;
  return `${written} For the earlier request ${quoted(request)} the result differs: ${where}. Decide by the rules of the project which one is right. If the program is wrong, correct ${JOB_FILE} and run this again. If the earlier result was wrong, delete ${JOB_FILE} and answer the person.`;
}

export function saidOfRunning(tried: Tried, learning: string): string {
  if ('done' in tried) return `Written: ${tried.done.files.join(', ')}. ${tried.done.answer}`;
  return `Nothing was written, because something changed: ${correct(tried.problem, learning)}`;
}

function answered({ job, done }: Extract<Begun, { kind: 'done' }>, command: string): string {
  const reason = `Synaptome did this without the model, with a program that gave the right result ${agreements(job)} times before. Written: ${done.files.join(', ')}.${done.answer ? ` ${done.answer}` : ''}
To take it back, so that the agent does it instead: ${command} capsules undo ${done.undo}`;
  return JSON.stringify({ decision: 'block', reason });
}

function tellOfEarlier(folder: string, session: string): string[] {
  return samplesOf(folder).filter((sample) => sample.session === session && sample.untold).map((sample) => {
    saveSample(folder, { ...sample, untold: undefined });
    return `Earlier in this session Synaptome did a request without you: ${quoted(sample.request)}. Written: ${Object.keys(sample.after ?? {}).sort().join(', ')}. It is done.`;
  });
}

export interface AskedFor { session: string; project: string; text: string; host?: { id: string }; isSmall?: boolean }

export function forRequest(home: string, { session, project, text, host, isSmall }: AskedFor, isDirect = false, ahead?: Ahead): string | null {
  const command = `node "${path.join(home, 'launch.mjs')}"`;
  const folder = folderOf(home, project);
  const begun = isSmall ? null : begin(home, { session, project, request: text }, ahead);
  if (isDirect && begun?.kind === 'done' && SHOWS_AN_ANSWER.includes(host?.id ?? '')) {
    const sample = samplesOf(folder).find(({ id }) => id === begun.done.undo);
    if (sample) saveSample(folder, { ...sample, untold: true });
    return answered(begun, command);
  }
  return [...(isDirect ? tellOfEarlier(folder, session) : []), ...(begun ? [textFor(begun, command)] : [])].join('\n\n') || null;
}
