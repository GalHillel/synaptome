import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Known } from './entry';
import { type Piece, templateOf } from './request';
import { type Input, type Ran, type Values, runJob } from './sandbox';
import { type Sample, forgetOldFiles, hasOld, load, samplesOf, save } from './samples';

export const AGREEMENTS = 2;
const MOST_DISPUTES = 1;
const MOST_EXAMPLES = 8;
const UNUSED_MS = 60 * 864e5;
const NODE = Number(process.versions.node.split('.')[0]);

export interface Example { sample: string; values: Values; agrees: boolean | null }
export interface Job { key: string; at: string; code: string; node: number; templates: Piece[][]; examples: Example[]; disputes: number; asked: string; used?: string }

const jobsIn = (folder: string) => path.join(folder, 'jobs');
export const saveJob = (folder: string, job: Job) => save(path.join(jobsIn(folder), `${job.key}.json`), job);

export function forgetCapsules(folder: string, key?: string): boolean {
  const place = key ? path.join(jobsIn(folder), `${path.basename(key)}.json`) : folder;
  if (!fs.existsSync(place)) return false;
  fs.rmSync(place, { recursive: true, force: true });
  return true;
}

export const jobsOf = (folder: string) => load<Job>(jobsIn(folder)).filter(({ used, at }) => Date.parse(used ?? at) > Date.now() - UNUSED_MS);

export const isTrusted = ({ disputes }: Job) => disputes <= MOST_DISPUTES;

export function agreements({ examples }: Job): number {
  const lastWrong = examples.filter((e) => e.agrees === false).map((e) => e.sample).sort().at(-1) ?? '';
  return examples.filter((e) => e.agrees && e.sample > lastWrong).length;
}

export const isReady = (job: Job) => agreements(job) >= AGREEMENTS && isTrusted(job) && job.node === NODE;

export function newJob(code: string, asked: string, examples: Example[], templates: Piece[][]): Job {
  return { key: createHash('sha256').update(code).digest('hex').slice(0, 12), at: new Date().toISOString(), code, node: NODE, asked, templates, examples, disputes: 0 };
}

export function withExample(job: Job, example: Example): Job {
  if (job.examples.some((e) => e.sample === example.sample && e.agrees === false)) return job;
  const examples = [...job.examples.filter((e) => e.sample !== example.sample), example].sort((a, b) => (a.sample < b.sample ? -1 : 1));
  return { ...job, examples: examples.slice(-MOST_EXAMPLES) };
}

export function withTemplate(templates: Piece[][], request: string, values: Values): Piece[][] {
  const template = templateOf(request, values);
  const known = new Set(templates.map((one) => JSON.stringify(one)));
  return !template || known.has(JSON.stringify(template)) ? templates : [...templates, template];
}

export function runBesideKnown(job: Job, now: Input, samples: Sample[]): { ran: Ran; known: Known[] } {
  const kept = job.examples.flatMap(({ sample: id, values, agrees }) => {
    const sample = agrees === false ? undefined : samples.find((s) => s.id === id);
    return sample?.after ? [{ sample, values }] : [];
  });
  const [ran, ...before] = runJob(job.code, [now, ...kept.map(({ sample, values }) => ({ values, files: sample.before.files }))]);
  const known = kept.flatMap((one, i) => {
    const said = before[i];
    return 'result' in said ? [{ ...one, read: said.result.read, write: said.result.write }] : [];
  });
  return { ran, known };
}

const neededBy = (jobs: Job[]) => new Set(jobs.flatMap((job) => job.examples.map((e) => e.sample)));

export function samplesKept(folder: string, jobs: Job[]): Sample[] {
  const samples = samplesOf(folder);
  return hasOld(samples, neededBy(jobs)) ? forgetOldFiles(folder, neededBy(jobs)) : samples;
}

export const cleanUp = (folder: string) => forgetOldFiles(folder, neededBy(jobsOf(folder).filter(isTrusted)));
