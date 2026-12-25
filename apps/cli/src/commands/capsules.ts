import path from 'node:path';
import type { Command } from 'commander';
import { type Job, agreements, folderOf, forgetCapsules, isReady, jobsOf, knowsSample, learn, runFor, saidOfLearning, saidOfRunning, undo } from '@synaptome/capsules';
import { PRODUCT, resolveHome } from '@synaptome/core';
import { CliError, EXIT, print, printJson } from '../ctx';

function projectOf(home: string, id: string): string {
  for (let folder = process.cwd(); ; folder = path.dirname(folder)) {
    if (knowsSample(home, folder, id)) return folder;
    if (folder === path.dirname(folder)) throw new CliError(`No request "${id}" is kept for this folder`, EXIT.notFound, 'run this in the project where the request was made');
  }
}

function valuesFrom(given: string[]): Record<string, string> {
  return Object.fromEntries(given.map((one) => {
    const at = one.indexOf('=');
    if (at < 1) throw new CliError(`"${one}" must look like name=value`, EXIT.usage);
    return [one.slice(0, at), one.slice(at + 1)];
  }));
}

const stateOf = (job: Job) => (isReady(job) ? 'runs by itself' : job.disputes ? 'its results were corrected' : 'waits for more equal results');
const lineOf = (job: Job, request?: string) => `${job.key}  ${stateOf(job)}, ${agreements(job)} equal results  ${(request ?? '').replace(/\s+/g, ' ').slice(0, 100)}`;

export function registerCapsules(program: Command) {
  const homeOf = (cmd: Command) => resolveHome(cmd.optsWithGlobals().home);
  const capsules = program.command('capsules').description('programs learned from jobs that repeat in this project');
  capsules.command('list', { isDefault: true }).description('show the programs of this project').action((_: unknown, cmd: Command) => {
    const jobs = jobsOf(folderOf(homeOf(cmd), process.cwd()));
    const rows = jobs.map((job) => ({ key: job.key, ready: isReady(job), equalResults: agreements(job), corrected: job.disputes, used: job.used ?? null, request: job.asked }));
    if (cmd.optsWithGlobals().json) return printJson(rows);
    print(jobs.length ? jobs.map((job) => lineOf(job, job.asked)).join('\n') : `No job of this folder was learned. ${PRODUCT.name} learns one when capsules.enabled is on and a request repeats.`);
  });
  capsules.command('learn <request>').description(`write the files of a request with the program an agent wrote, and compare it with the earlier results`).action((id: string, _: unknown, cmd: Command) => {
    const home = homeOf(cmd);
    const learned = learn(home, projectOf(home, id), id);
    print(saidOfLearning(learned));
    if ('problem' in learned) process.exitCode = EXIT.error;
  });
  capsules.command('run <request> <program> [values...]').description('do a request with a learned program').action((id: string, key: string, given: string[], _: unknown, cmd: Command) => {
    const home = homeOf(cmd);
    const tried = runFor(home, projectOf(home, id), id, key, valuesFrom(given));
    print(saidOfRunning(tried, `${PRODUCT.bin} capsules learn ${id}`));
    if ('problem' in tried) process.exitCode = EXIT.error;
  });
  capsules.command('undo <request>').description('put back the files as they were before a learned program wrote them').action((id: string, _: unknown, cmd: Command) => {
    const home = homeOf(cmd);
    try {
      print(`Put back: ${undo(folderOf(home, projectOf(home, id)), id).join(', ')}`);
    } catch (error: any) {
      throw error instanceof CliError ? error : new CliError(error.message, EXIT.error);
    }
  });
  capsules.command('forget [program]').description('delete a learned program, or with --all every program and example of this project').option('--all', 'everything kept for this project').action((key: string | undefined, { all }: { all?: boolean }, cmd: Command) => {
    if (!key === !all) throw new CliError('Name a program, or use --all', EXIT.usage);
    if (!forgetCapsules(folderOf(homeOf(cmd), process.cwd()), key)) throw new CliError(key ? `No program "${key}" in this project` : 'Nothing is kept for this project', EXIT.notFound);
    print('Deleted.');
  });
}
