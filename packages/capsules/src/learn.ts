import fs from 'node:fs';
import path from 'node:path';
import { type Example, type Job, forgetCapsules, jobsOf, newJob, saveJob, withTemplate } from './jobs';
import { placeOf, unexplained } from './request';
import { type Ran, runJob } from './sandbox';
import { JOB_FILE, type Sample, folderOf, samplesOf, saveSample } from './samples';
import { type Difference, difference } from './shape';
import { writeAll } from './write';

export interface Differs { request: string; difference: Difference }
export type Learned = { problem: string } | { files: string[]; answer: string; differs: Differs | null };
type Compared = { examples: Example[]; differs: Differs | null } | { problem: string };

function againstEarlier(ran: Ran, earlier: Sample, isDecided: boolean): Compared {
  if ('problem' in ran) return { problem: `with the earlier values: ${ran.problem}` };
  const found = difference(earlier.after!, ran.result.write);
  const agrees = found ? false : isDecided ? null : true;
  return { examples: [{ sample: earlier.id, values: ran.result.values, agrees }], differs: found && { request: earlier.request, difference: found } };
}

function againstExamples(job: Job, code: string, samples: Sample[]): Compared {
  const kept = job.examples.flatMap((example) => {
    const sample = example.agrees === false ? undefined : samples.find((s) => s.id === example.sample);
    return sample?.after ? [{ values: example.values, sample }] : [];
  });
  const ran = runJob(code, kept.map(({ values, sample }) => ({ values, files: sample.before.files })));
  for (const [i, { sample }] of kept.entries()) {
    const one = ran[i];
    if ('problem' in one) return { problem: `for the request "${sample.request.slice(0, 80)}": ${one.problem}` };
    const found = difference(sample.after!, one.result.write);
    if (found) return { examples: job.examples, differs: { request: sample.request, difference: found } };
  }
  return { examples: job.examples, differs: null };
}

const namesOf = (values: object) => Object.keys(values).sort().join();

export function learn(home: string, project: string, id: string): Learned {
  const folder = folderOf(home, project);
  const samples = samplesOf(folder);
  const sample = samples.find((s) => s.id === id);
  const earlier = samples.find((s) => s.id === sample?.earlier);
  const file = path.join(project, JOB_FILE);
  if (!sample || !earlier?.after) return { problem: 'this request has no earlier example' };
  if (!fs.existsSync(file)) return { problem: `there is no ${JOB_FILE} in the project` };
  const code = fs.readFileSync(file, 'utf8');
  const [now, before] = runJob(code, [{ values: 'values', files: sample.before.files }, { values: 'earlier', files: earlier.before.files }]);
  if ('problem' in now) return now;
  const { values, used, write, answer } = now.result;
  if (!Object.keys(values).length) return { problem: 'the program has no values that change with the request' };
  const unused = Object.keys(values).find((name) => !used.includes(name));
  if (unused) return { problem: `the program does not use the value ${unused}` };
  const jobs = jobsOf(folder);
  const widened = jobs.find((job) => job.key === sample.widens);
  const earlierValues = widened?.examples.find((e) => e.sample === earlier.id)?.values ?? ('result' in before ? before.result.values : {});
  const places = Object.keys({ ...sample.before.files, ...write }).map((name) => placeOf(name, values));
  const left = unexplained(sample.request, values, [{ request: earlier.request, values: earlierValues }], places);
  if (left.length) return { problem: `${left.map((word) => `"${word}"`).join(', ')} from the request is not one of the values` };

  const compared = widened ? againstExamples(widened, code, samples) : againstEarlier(before, earlier, !!sample.differed);
  if ('problem' in compared) return compared;
  const { examples, differs } = compared;
  if (namesOf(values) !== namesOf(examples[0].values)) return { problem: `the values need the names ${Object.keys(examples[0].values).join(', ')}` };
  try {
    writeAll(project, folder, sample, write);
  } catch (error: any) {
    return { problem: error.message };
  }
  saveSample(folder, { ...sample, written: write, ...(differs ? { differed: true } : {}) });
  if (!(differs && widened)) {
    for (const job of jobs) if (job === widened || job.examples.at(-1)?.sample === id) forgetCapsules(folder, job.key);
    const requests = new Map(samples.map((s) => [s.id, s.request]));
    const all = [...examples.filter((e) => e.sample !== id), { sample: id, values, agrees: null }];
    const templates = all.reduce((known, e) => (requests.has(e.sample) ? withTemplate(known, requests.get(e.sample)!, e.values) : known), widened?.templates ?? []);
    saveJob(folder, newJob(code, sample.request, all, templates));
  }
  if (!differs) fs.rmSync(file);
  return { files: Object.keys(write).sort(), answer, differs };
}
