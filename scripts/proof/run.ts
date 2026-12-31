#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Session } from './analyse.ts';
import { sessionFolder } from './folders.ts';
import { type MeteredSession, meter, modelServerCount, modelServerLayout } from './meter.ts';
import { startRecorder } from './recorder.ts';
import { checkTools } from './tools-check.ts';
import type { ProofTask } from './trial-tasks.ts';

export interface TaskResult { task: string; arm: string; solved: boolean; ended: string; seconds: number; turns: number; total: number; sources: Record<string, number> | null; unmetered?: string; problem?: string }
export interface RunOptions { tasks: ProofTask[]; folder: string; server: string; model: string; context: number; minutes: number; arm: string; crowd: number; skills?: string; round?: number; command?: string[]; env?: Record<string, string>; container?: Container; synaptome?: Installed }
export interface Installed { program: string; seed?: string; settings?: string[] }
export interface Container { image: string; network: string; address: string }

const RANKING_FILES = ['encoder/model.onnx', 'encoder/table.bin'];
const LONGEST_INVENTORY_MS = 900_000;
const SUBJECTS = ['invoices', 'warehouse maps', 'press releases', 'garden plans', 'music scores', 'tax letters', 'train schedules', 'museum labels', 'bread recipes', 'weather charts'];

export function crowdedSkills(folder: string, count: number): void {
  for (let i = 0; i < count; i++) {
    const name = `helper-${String(i).padStart(4, '0')}`;
    const subject = SUBJECTS[i % SUBJECTS.length];
    fs.mkdirSync(path.join(folder, name), { recursive: true });
    fs.writeFileSync(path.join(folder, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Prepares and checks ${subject} for office number ${i}, with its own wording, order of parts, units and naming. Use when somebody at office ${i} asks for new ${subject}, wants old ones compared, or needs a summary of what changed since the last edition and who has to approve it.\n---\n# ${subject}\n\nKeep the wording of office ${i}.\n`);
  }
}

type RunTask = ProofTask & { type?: string; family?: string; version?: number };

export function sessionOf(task: RunTask, r: TaskResult, crowd: number, synaptome: boolean, round = 1): Session {
  return { task: task.id, type: task.family ?? task.type ?? 'trial', environment: crowd ? 'crowded' : 'clean', synaptome, round: task.version === undefined ? round : task.version + 1, solved: r.solved, turns: r.turns, seconds: r.seconds, total: r.total, unmetered: r.unmetered };
}

const signature = (file?: string) => (file ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null);
export function aboutRun(o: Pick<RunOptions, 'arm' | 'context' | 'minutes' | 'round'> & { changed?: string[] }, files: { package?: string; skills?: string }, env: NodeJS.ProcessEnv = process.env) {
  const effort = env.LLAMA_ARG_REASONING_EFFORT || 'default';
  const changed = [...(o.changed ?? []), ...(effort === 'default' ? [] : [`effort ${effort}`])];
  return { arm: o.arm, round: o.round ?? 1, context: o.context, minutes: o.minutes, agent: env.AGENT ?? null, runtime: env.RUNTIME_SHA256 ?? null, model: env.MODEL_SHA256 ?? null, package: signature(files.package), crowd: signature(files.skills), ...(changed.length ? { changed } : {}) };
}

export function inContainer({ image, network }: Container, name: string, mounts: Record<string, string>, env: Record<string, string>, command: string[]): string[] {
  const user = process.getuid ? ['--user', `${process.getuid()}:${process.getgid!()}`] : [];
  return ['docker', 'run', '--rm', '--init', '--name', name, '--network', network, ...user, ...Object.entries(mounts).flatMap(([inside, folder]) => ['-v', `${folder}:${inside}`]), '-w', '/work', ...Object.keys(env).flatMap((key) => ['-e', key]), image, ...command];
}

export const canLearn = (program: string) => RANKING_FILES.every((file) => fs.existsSync(path.join(path.dirname(program), file)));

export function unpacked(archive: string, withRanking = true): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-package-'));
  const r = spawnSync('tar', ['-xzf', path.basename(archive), '-C', path.relative(path.dirname(archive), folder).replaceAll(path.sep, '/')], { cwd: path.dirname(archive), encoding: 'utf8' });
  const program = path.join(folder, 'package', 'synaptome.mjs');
  const missing = [program, ...[...(withRanking ? RANKING_FILES : []), 'plugin/server.js'].map((f) => path.join(folder, 'package', f))].filter((f) => !fs.existsSync(f));
  if (r.status === 0 && !missing.length) return program;
  fs.rmSync(folder, { recursive: true, force: true });
  throw new Error(`${archive} is not a complete package: ${missing.map((f) => path.relative(folder, f)).join(', ') || r.stderr}`);
}

export function failure(output: string): string {
  const text = output.slice(Math.max(0, output.search(/^(Traceback|[\w.]*Error\b)/m))).trim();
  return text.length > 3000 ? `${text.slice(0, 2000)} … ${text.slice(-900)}` : text;
}

function verdict(task: ProofTask, project: string): { solved: boolean; problem?: string } {
  const r = spawnSync(process.execPath, ['-e', task.check], { cwd: project, encoding: 'utf8', timeout: 30_000 });
  return r.status === 0 ? { solved: true } : { solved: false, problem: failure(r.stderr || r.error?.message || `exit ${r.status}`) };
}

export async function runTasks(o: RunOptions): Promise<TaskResult[]> {
  const results: TaskResult[] = [];
  const library = new Map<string, string>();
  const crowded = !!(o.skills || o.crowd);
  const prepared = path.join(o.folder, 'prepared');
  for (const task of o.tasks as RunTask[]) {
    const dir = path.join(o.folder, sessionFolder(task.id, o.arm, o.round));
    const learned = path.join(dir, 'synaptome');
    const saved = path.join(dir, 'result.json');
    if (fs.existsSync(saved)) {
      results.push(JSON.parse(fs.readFileSync(saved, 'utf8')));
      if (o.synaptome && task.family) library.set(task.family, learned);
      continue;
    }
    if (fs.existsSync(dir)) fs.renameSync(dir, `${dir}.cut-off-${Date.now()}`);
    const project = path.join(dir, 'project');
    const home = path.join(dir, 'account');
    const config = path.join(home, '.config');
    fs.mkdirSync(config, { recursive: true });
    for (const [file, text] of Object.entries(task.files)) {
      fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
      fs.writeFileSync(path.join(project, file), text);
    }
    if (o.skills) fs.cpSync(o.skills, path.join(config, 'opencode', 'skills'), { recursive: true, preserveTimestamps: true });
    else if (o.crowd) crowdedSkills(path.join(config, 'opencode', 'skills'), o.crowd);
    const recorder = await startRecorder({ target: o.server, folder: path.join(dir, 'requests'), host: o.container?.address });
    const model = `local/${o.model}`;
    const settings = {
      $schema: 'https://opencode.ai/config.json', autoupdate: false, share: 'disabled', model, small_model: model, enabled_providers: ['local'],
      provider: { local: { npm: '@ai-sdk/openai-compatible', name: 'local', options: { baseURL: `http://${o.container?.address ?? '127.0.0.1'}:${recorder.port}/s/${task.id}/v1`, apiKey: 'none', timeout: false, headerTimeout: false, chunkTimeout: false }, models: { [o.model]: { name: o.model, tool_call: true, limit: { context: o.context, output: 4096 } } } } },
    };
    const [seen, sep] = o.container ? ['/account', '/'] : [home, path.sep];
    const chosen = (o.synaptome?.settings ?? []).map((setting) => setting.split('='));
    const inEnvironment = ([name]: string[]) => name.startsWith('SYNAPTOME_');
    const agentEnv = { HOME: seen, XDG_CONFIG_HOME: [seen, '.config'].join(sep), XDG_DATA_HOME: [seen, '.local', 'share'].join(sep), XDG_CACHE_HOME: [seen, '.cache'].join(sep), OPENCODE_CONFIG_CONTENT: JSON.stringify(settings), PROOF_TASK: task.id, ...Object.fromEntries(chosen.filter(inEnvironment)), ...o.env };
    const name = `proof-${task.id}-${o.arm}-${process.pid}`;
    const mounts: Record<string, string> = { '/work': project, '/account': home };
    const start = (label: string, command: string[], env: Record<string, string>) => (o.container ? inContainer(o.container, label, mounts, env, command) : command);
    if (o.synaptome) {
      const before = (task.family && library.get(task.family)) || o.synaptome.seed || (fs.existsSync(prepared) ? prepared : undefined);
      if (before) fs.cpSync(before, learned, { recursive: true, filter: (from) => path.relative(before, from) !== 'connections' });
      else fs.mkdirSync(learned);
      if (task.family) library.set(task.family, learned);
      Object.assign(mounts, { '/synaptome': learned, '/opt/synaptome:ro': path.dirname(o.synaptome.program) });
      if (o.container) {
        const [file, ...args] = start(`${name}-library`, ['sh', '-c', 'mkdir -p "$XDG_CONFIG_HOME/opencode" && cp -r /ready/opencode/. "$XDG_CONFIG_HOME/opencode/"'], agentEnv);
        const r = spawnSync(file, args, { encoding: 'utf8', timeout: 120_000, env: { ...process.env, ...agentEnv } });
        if (r.status !== 0) throw new Error(`the plugin library of the agent was not placed for ${task.id}: ${(r.stderr || r.error?.message || '').slice(-400)}`);
      }
      const [program, data, place] = o.container ? [`/opt/synaptome/${path.basename(o.synaptome.program)}`, '/synaptome', '/work'] : [o.synaptome.program, learned, project];
      const learns = canLearn(o.synaptome.program);
      const steps = [
        ...(crowded ? [['--json', 'inventory', ...(learns ? ['--learn'] : [])]] : []),
        ['hosts', 'connect', 'opencode', '--project', place, '--yes'],
        ...chosen.filter((setting) => !inEnvironment(setting)).map((setting) => ['config', 'set', ...setting]),
      ];
      for (const [i, step] of steps.entries()) {
        const [file, ...args] = start(`${name}-step-${i}`, ['node', program, '--home', data, ...step], agentEnv);
        const r = spawnSync(file, args, { cwd: project, encoding: 'utf8', timeout: step.includes('inventory') ? LONGEST_INVENTORY_MS : 120_000, env: { ...process.env, ...agentEnv, SYNAPTOME_HOST_HOME: home } });
        if (r.status !== 0) throw new Error(`Synaptome was not connected for ${task.id}: ${step.join(' ')}: ${(r.stderr || r.error?.message || r.stdout).slice(-400)}`);
        if (!step.includes('inventory')) continue;
        const { scanned, failed } = JSON.parse(r.stdout);
        const placed = fs.readdirSync(path.join(config, 'opencode', 'skills')).length;
        if (scanned - failed !== placed) throw new Error(`Synaptome knows ${scanned - failed} of the ${placed} skills that ${task.id} was given`);
        if (!before && o.container) fs.cpSync(learned, prepared, { recursive: true });
      }
    }
    const command = [...(o.command ?? ['opencode', 'run', '--format', 'json', '--auto', '-m', model]), task.prompt];
    const [program, ...args] = start(name, command, agentEnv);
    const started = Date.now();
    const ended = await new Promise<string>((resolve) => {
      const log = fs.openSync(path.join(dir, 'agent.log'), 'w');
      const agent = spawn(program, args, { cwd: project, env: { PATH: process.env.PATH, ...agentEnv }, stdio: ['ignore', log, log], detached: process.platform !== 'win32' });
      let reason = '';
      const timer = setTimeout(() => {
        reason = 'time limit';
        if (o.container) spawnSync('docker', ['kill', name]);
        else if (process.platform === 'win32') agent.kill();
        else process.kill(-agent.pid!, 'SIGKILL');
      }, o.minutes * 60_000);
      let open = true;
      const done = (how: string) => {
        if (!open) return;
        open = false;
        clearTimeout(timer);
        fs.closeSync(log);
        resolve(reason || how);
      };
      agent.once('error', (e) => done(e.message));
      agent.once('close', (code) => done(code === 0 ? 'finished' : `exit ${code}`));
    });
    const seconds = Math.round((Date.now() - started) / 1000);
    await recorder.close();
    let session: MeteredSession | undefined;
    let unmetered: string | undefined;
    try {
      if (fs.existsSync(recorder.log)) {
        const metered = await meter(path.dirname(recorder.log), modelServerCount(o.server), modelServerLayout(o.server));
        session = metered.sessions[0];
        fs.writeFileSync(path.join(path.dirname(recorder.log), 'counted.json'), JSON.stringify(Object.fromEntries(metered.turns.filter((t) => t.counted).map((t) => [t.n, { input: t.input, output: t.sources.output }]))));
      }
      if (!session) unmetered = 'the agent sent nothing to the model';
      else if (session.unmetered) unmetered = `${session.unmetered} requests without a report of their tokens`;
    } catch (e) {
      unmetered = (e as Error).message;
    }
    const checked = verdict(task, project);
    if (!session && o.synaptome && ended === 'finished' && checked.solved) unmetered = undefined;
    const result: TaskResult = { task: task.id, arm: o.arm, ...checked, ended, seconds, turns: session?.turns ?? 0, total: session?.total ?? 0, sources: session ? { ...session.sources } : null, unmetered };
    fs.writeFileSync(saved, `${JSON.stringify(result)}\n`);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    fs.appendFileSync(path.join(o.folder, 'sessions.jsonl'), `${JSON.stringify(sessionOf(task, result, o.crowd, !!o.synaptome, o.round))}\n`);
    results.push(result);
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_ACTIONS !== 'true' && process.env.PROOF_CONTAINER !== 'true') throw new Error('this starts an agent that may run any command, so it runs only on a throw-away machine: a CI job, or a container started with PROOF_CONTAINER=true');
  const option = (name: string, other?: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? other : process.argv[i + 1]; };
  const folder = option('folder');
  const model = option('model');
  if (!folder || !model) throw new Error('usage: node scripts/proof/run.ts --folder <folder> --model <name> [--tasks scripts/proof/trial-tasks.ts] [--only id,id] [--server http://127.0.0.1:8080] [--context 65536] [--minutes 40] [--arm plain] [--round 1] [--crowd 0] [--skills <folder of skills> --skills-list <the list they were chosen by>] [--package <a packed Synaptome to run with> --settings code.map=true,... --without-ranking] [--seed <a prepared home of Synaptome>] [--image <image> --network <network> --address <address of this computer in the network>]');
  const { tasks } = (await import(pathToFileURL(path.resolve(option('tasks', 'scripts/proof/trial-tasks.ts')!)).href)) as { tasks: ProofTask[] };
  const [image, network, address] = ['image', 'network', 'address'].map((name) => option(name));
  const container = image && network && address ? { image, network, address } : undefined;
  const only = option('only')?.split(',');
  const archive = option('package');
  const withRanking = !process.argv.includes('--without-ranking');
  const program = archive && unpacked(path.resolve(archive), withRanking);
  const settings = option('settings')?.split(',').filter(Boolean) ?? [];
  const seed = option('seed');
  const skills = option('skills');
  const [arm, context, minutes] = [option('arm', 'plain')!, Number(option('context', '65536')), Number(option('minutes', '40'))];
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'about.json'), `${JSON.stringify(aboutRun({ arm, context, minutes, round: Number(option('round', '1')), changed: [...settings, ...(withRanking ? [] : ['without ranking'])] }, { package: archive, skills: option('skills-list') }))}\n`);
  const common = { folder: path.resolve(folder), model, context, minutes, arm, container, synaptome: program ? { program, seed: seed && path.resolve(seed), settings } : undefined };
  await checkTools(common, runTasks);
  const results = await runTasks({ ...common, tasks: process.argv.includes('--tools-only') ? [] : tasks.filter((t) => !only || only.includes(t.id)), server: option('server', 'http://127.0.0.1:8080')!, crowd: Number(option('crowd', '0')), skills: skills && path.resolve(skills), round: Number(option('round', '1')) });
  console.table(results.map(({ sources: _, problem: __, ...r }) => r));
}
