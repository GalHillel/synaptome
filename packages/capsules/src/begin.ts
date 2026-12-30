import fs from 'node:fs';
import path from 'node:path';
import { noteLarge } from '@synaptome/core/large';
import { changedSince, wrongOutput } from './entry';
import { AGREEMENTS, type Job, isReady, isTrusted, jobsOf, runBesideKnown, saveJob, withTemplate } from './jobs';
import { asGiven, isLike, knownValues, likeness, matchTemplate, newIn, placeOf, unexplained } from './request';
import type { Values } from './sandbox';
import { HOUR_MS, JOB_FILE, type Sample, folderOf, forgetOldFiles, lookAt, samplesOf, saveSample, startSample } from './samples';
import { writeAll } from './write';

export interface Done { files: string[]; answer: string; undo: string }
export type Tried = { done: Done } | { problem: string };

export type Begun =
  | { kind: 'done'; job: Job; done: Done }
  | { kind: 'changed'; sample: Sample; why: string }
  | { kind: 'offer'; job: Job; sample: Sample; values: Record<string, string>; added: string[] }
  | { kind: 'learn'; sample: Sample; earlier: Sample };

function perform(project: string, folder: string, job: Job, sample: Sample, values: Values): Tried {
  const { ran, known } = runBesideKnown(job, { values, files: sample.before.files }, samplesOf(folder));
  if (known.length < AGREEMENTS) return { problem: 'its examples are not kept any more' };
  if ('problem' in ran) return ran;
  const { write, answer } = ran.result;
  const problem = changedSince({ sample, values, read: ran.result.read, write }, known, job.code) ?? wrongOutput(write, values, known);
  if (problem) return { problem };
  try {
    writeAll(project, folder, sample, write);
  } catch (error: any) {
    return { problem: error.message };
  }
  saveSample(folder, { ...sample, doneBy: job.key, after: write });
  saveJob(folder, { ...job, used: sample.at, templates: withTemplate(job.templates, sample.request, values) });
  return { done: { files: Object.keys(write).sort(), answer, undo: sample.id } };
}

function openForChange(project: string, folder: string, job: Job, sample: Sample): void {
  saveSample(folder, { ...sample, earlier: job.examples.find((e) => e.agrees)!.sample, widens: job.key });
  fs.writeFileSync(path.join(project, JOB_FILE), job.code);
}

function removeLeftOver(file: string): void {
  const at = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
  if (at < Date.now() - HOUR_MS) fs.rmSync(file, { force: true });
}

const filesOf = ({ before, after }: Sample) => [...Object.keys(before.files), ...Object.keys(after ?? {})];

export function readAhead(home: string, project: string) {
  const folder = folderOf(home, project);
  const seen = lookAt(project, folder, () => noteLarge(home, project, 'capsules'));
  if (!seen) return null;
  const jobs = jobsOf(folder).filter(isTrusted);
  const samples = forgetOldFiles(folder, new Set(jobs.flatMap((job) => job.examples.map((e) => e.sample))));
  return { folder, seen, jobs, samples };
}

export type Ahead = ReturnType<typeof readAhead>;

export function begin(home: string, { session, project, request }: { session: string; project: string; request: string }, ahead: Ahead = readAhead(home, project)): Begun | null {
  if (!ahead) return null;
  const { folder, seen, jobs, samples } = ahead;
  removeLeftOver(path.join(project, JOB_FILE));
  const now = { request, files: Object.keys(seen.refs) };
  const isLikeNow = (sample: Sample) => isLike({ request: sample.request, files: Object.keys(sample.before.files) }, now);
  const start = (earlier?: string) => startSample(folder, { session, request, ...seen, ...(earlier ? { earlier } : {}) });

  for (const job of jobs) {
    const found = job.templates.map((template) => matchTemplate(request, template)).find(Boolean);
    const values = found && asGiven(found, job.examples[0].values);
    if (!values) continue;
    const sample = start();
    if (!isReady(job)) return null;
    const tried = perform(project, folder, job, sample, values);
    if ('done' in tried) return { kind: 'done', job, done: tried.done };
    openForChange(project, folder, job, sample);
    return { kind: 'changed', sample, why: tried.problem };
  }
  const near = jobs.find((job) => samples.some((sample) => job.examples.some((e) => e.sample === sample.id) && isLikeNow(sample)));
  if (near) {
    const sample = start();
    const asked = samples.filter(({ id }) => near.examples.some((e) => e.sample === id)).map((s) => s.request);
    return isReady(near) ? { kind: 'offer', job: near, sample, values: knownValues(request, near.examples[0].values), added: newIn(request, asked) } : null;
  }
  const alike = samples.filter((sample) => sample.session !== session && Object.keys(sample.after ?? {}).length && isLikeNow(sample));
  const share = (sample: Sample) => likeness(sample.request, request).share;
  const earlier = alike.reverse().sort((a, b) => share(b) - share(a))[0];
  const sample = start(earlier?.id);
  return earlier ? { kind: 'learn', sample, earlier } : null;
}

export function runFor(home: string, project: string, id: string, key: string, given: Record<string, string>): Tried {
  const folder = folderOf(home, project);
  const samples = samplesOf(folder);
  const sample = samples.find((s) => s.id === id);
  const job = jobsOf(folder).find((j) => j.key === key);
  if (!sample || !job || !isReady(job)) return { problem: 'this program is not kept any more' };
  const [{ values: before }] = job.examples;
  const values = asGiven(given, before);
  if (!values) return { problem: `the program needs ${Object.entries(before).map(([name, value]) => `${name}=${JSON.stringify(String(value))}`).join(' ')}` };
  const examples = job.examples.flatMap((e) => samples.filter((s) => s.id === e.sample).map((s) => ({ sample: s, values: e.values })));
  const places = examples.flatMap((e) => filesOf(e.sample).map((name) => placeOf(name, e.values)));
  const other = unexplained(sample.request, values, examples.map((e) => ({ request: e.sample.request, values: e.values })), places);
  if (other.length) return { problem: `the request says ${other.map((word) => `"${word}"`).join(', ')}, which the program does not know` };
  const tried = perform(project, folder, job, sample, values);
  if ('problem' in tried) openForChange(project, folder, job, sample);
  return tried;
}
