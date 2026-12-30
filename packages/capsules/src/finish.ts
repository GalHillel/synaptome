import { type Job, cleanUp, isTrusted, jobsOf, saveJob, withExample, withTemplate } from './jobs';
import { asGiven, guesses, matchTemplate } from './request';
import { type Files, type Values, runJob } from './sandbox';
import { type Project, type Sample, changesBetween, folderOf, readProject, samplesOf, saveSample } from './samples';
import { difference } from './shape';
import { undo as putBack } from './write';

const LONGEST_MS = 3000;

function compared(job: Job, { request, before: { files } }: Sample, after: Files): { values: Values; agrees: boolean } | null {
  const [{ values: like }] = job.examples;
  const matched = job.templates.map((template) => matchTemplate(request, template));
  const exact = matched.map((found) => found && asGiven(found, like)).filter((values) => values !== null).slice(0, 1);
  const tried = exact.length ? exact : guesses(request, like, after, files);
  const right = runJob(job.code, tried.map((values) => ({ values, files }))).flatMap((one, i) => ('result' in one && !difference(after, one.result.write) ? [tried[i]] : []));
  if (right.length) return right.length === 1 ? { values: right[0], agrees: true } : null;
  return exact.length ? { values: exact[0], agrees: false } : null;
}

const givenBy = ({ doneBy, after, written }: Sample) => (doneBy ? after : written) ?? null;

function isCorrected(given: Files, { files }: Project): boolean {
  return !!difference(given, Object.fromEntries(Object.keys(given).filter((file) => file in files).map((file) => [file, files[file]])));
}

function countAgainst(folder: string, { doneBy, written, untold: _, ...sample }: Sample, after: Files | null): void {
  saveSample(folder, { ...sample, after });
  for (const job of jobsOf(folder).filter(({ key, examples }) => (doneBy ? key === doneBy : written && examples.some((e) => e.sample === sample.id)))) {
    saveJob(folder, withExample({ ...job, disputes: job.disputes + 1 }, { sample: sample.id, values: job.examples.at(-1)!.values, agrees: false }));
  }
}

export function undo(folder: string, id: string): string[] {
  const files = putBack(folder, id);
  const sample = samplesOf(folder).find((s) => s.id === id);
  if (sample) countAgainst(folder, sample, {});
  return files;
}

function settle(folder: string, session: string, ofSession: Sample[], now: Project): void {
  const isLast = (file: string, i: number) => !ofSession.slice(i + 1).some((later) => file in { ...givenBy(later), ...later.after });
  for (const [i, sample] of ofSession.entries()) {
    const given = Object.fromEntries(Object.entries(givenBy(sample) ?? {}).filter(([file]) => isLast(file, i)));
    if (isCorrected(given, now)) countAgainst(folder, sample, changesBetween(sample.before, now));
  }
  const sample = samplesOf(folder).findLast((s) => s.session === session)!;
  const given = givenBy(sample);
  const after = given ?? changesBetween(sample.before, now);
  if (given && sample.after) return;
  saveSample(folder, { ...sample, after });
  if (given || !after || !Object.keys(after).length) return;
  const until = Date.now() + LONGEST_MS;
  for (const job of jobsOf(folder).filter(isTrusted)) {
    if (Date.now() > until) break;
    const said = compared(job, sample, after);
    if (said) saveJob(folder, withExample(said.agrees ? { ...job, templates: withTemplate(job.templates, sample.request, said.values) } : job, { sample: sample.id, ...said }));
  }
}

export function finish(home: string, { session, project }: { session: string; project: string }): null {
  const folder = folderOf(home, project);
  const ofSession = samplesOf(folder).filter((s) => s.session === session);
  const now = ofSession.length ? readProject(project) : null;
  if (now) settle(folder, session, ofSession, now);
  if (ofSession.length) cleanUp(folder);
  return null;
}
