import { type Job, isTrusted, jobsOf, saveJob, withExample, withTemplate } from './jobs';
import { asGiven, guesses, matchTemplate } from './request';
import { type Files, type Values, runJob } from './sandbox';
import { type Sample, changesBetween, folderOf, readProject, samplesOf, saveSample } from './samples';
import { difference } from './shape';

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

export function finish(home: string, { session, project }: { session: string; project: string }): null {
  const folder = folderOf(home, project);
  const sample = samplesOf(folder).findLast((s) => s.session === session);
  const now = sample && readProject(project);
  if (!now) return null;
  const after = changesBetween(sample.before, now);
  const given = sample.doneBy ? sample.after : sample.written;
  const ofGiven = given && after && Object.fromEntries(Object.entries(after).filter(([file]) => file in given));
  const isCorrected = !!ofGiven && !!difference(given, ofGiven);
  if (given && !isCorrected && sample.after) return null;
  const { doneBy, written, ...rest } = sample;
  saveSample(folder, isCorrected ? { ...rest, after } : { ...sample, after: given ?? after });
  if (!after || !Object.keys(after).length) return null;
  const until = Date.now() + LONGEST_MS;
  for (const job of jobsOf(folder).filter(isTrusted)) {
    if (Date.now() > until) break;
    if (given) {
      const last = job.examples.at(-1)!;
      const isFrom = job.key === doneBy || (written && last.sample === sample.id);
      if (isFrom && isCorrected) saveJob(folder, withExample({ ...job, disputes: job.disputes + 1 }, { sample: sample.id, values: last.values, agrees: false }));
      continue;
    }
    const said = compared(job, sample, after);
    if (said) saveJob(folder, withExample(said.agrees ? { ...job, templates: withTemplate(job.templates, sample.request, said.values) } : job, { sample: sample.id, ...said }));
  }
  return null;
}
