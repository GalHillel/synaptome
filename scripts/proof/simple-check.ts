import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanEnv } from '../npm-cli.mjs';
import { ENVIRONMENTS, HOSTS, LEAST_ROUNDS } from '../v2-gate/simple.mjs';
import { simpleTasks } from './mixed/simple.ts';

const LONGEST_START_MS = 60_000;
const [tarball, environment, homeArg, evidence, rounds = String(LEAST_ROUNDS)] = process.argv.slice(2);
if (!evidence || !(environment in ENVIRONMENTS)) throw new Error(`usage: node scripts/proof/simple-check.ts <candidate.tgz> <${Object.keys(ENVIRONMENTS).join('|')}> <disposable home> <folder of raw evidence> [rounds]`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-simple-'));
const home = path.resolve(homeArg);
const env = { ...cleanEnv(), SYNAPTOME_HOST_HOME: path.join(work, 'person') };
const node = (args: string[], input?: string) => {
  const started = performance.now();
  const ran = spawnSync(process.execPath, args, { input, env, encoding: 'utf8', cwd: work });
  return { ms: performance.now() - started, out: ran.stdout, err: ran.stderr, code: ran.status };
};
const must = (args: string[]) => {
  const ran = node(args);
  if (ran.code !== 0) throw new Error(`${args.join(' ')} ended with ${ran.code}: ${(ran.err || ran.out).slice(-600)}`);
  return ran.out;
};

function projectOf(files: Record<string, string>): string {
  const project = fs.mkdtempSync(path.join(work, 'project-'));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), text);
  }
  return project;
}

function ask(host: string, prompt: string, project = work) {
  const { ms, out, err } = node([path.join(home, 'launch.mjs'), '--home', home, 'hook', 'user-prompt', '--host', host], JSON.stringify({ session_id: crypto.randomUUID(), prompt, cwd: project, hook_event_name: 'UserPromptSubmit' }));
  const { systemMessage, ...rest } = out.trim() ? JSON.parse(out) : {};
  return { host, ms: Math.round(ms * 10) / 10, line: systemMessage ?? null, added: Object.keys(rest).length ? JSON.stringify(rest) : '', ...(err ? { err: err.slice(0, 300) } : {}) };
}

async function rankerIsReady() {
  for (const end = performance.now() + LONGEST_START_MS; performance.now() < end; await sleep(250)) {
    const file = path.join(home, 'ranker.json');
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).port) return;
  }
  throw new Error('the ranking process did not start');
}

try {
  fs.mkdirSync(env.SYNAPTOME_HOST_HOME, { recursive: true });
  fs.copyFileSync(tarball, path.join(work, 'candidate.tgz'));
  const unpacked = spawnSync('tar', ['-xzf', 'candidate.tgz'], { cwd: work, encoding: 'utf8' });
  if (unpacked.status !== 0) throw new Error(`the package could not be unpacked: ${unpacked.stderr}`);
  const synaptome = [path.join(work, 'package', 'synaptome.mjs'), '--home', home, '--json'];
  must([...synaptome, 'hosts', 'connect', 'codex', '--project', work, '--yes']);
  const skills = JSON.parse(must([...synaptome, 'skills', 'list', '--status', 'approved'])).total;
  fs.rmSync(path.join(home, 'ranker.json'), { force: true });
  ask(HOSTS[0], 'Start the ranking process before anything is measured');
  await rankerIsReady();
  const lines: object[] = [{ package: crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex'), environment, skills, platform: process.platform, processor: os.cpus()[0].model, node: process.version, at: new Date().toISOString() }];
  for (let round = 0; round < Number(rounds); round++)
    for (const { id, prompt, files } of simpleTasks) for (const host of HOSTS) lines.push({ task: id, round, ...ask(host, prompt, projectOf(files)) });
  fs.mkdirSync(path.join(evidence, 'simple'), { recursive: true });
  fs.writeFileSync(path.join(evidence, 'simple', `${environment}.jsonl`), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
} finally {
  fs.rmSync(path.join(home, 'ranker.json'), { force: true });
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
