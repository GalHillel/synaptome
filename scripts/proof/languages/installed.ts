import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { askHookAnswer, readNote } from '../../../apps/cli/src/ranker-client';
import { cleanEnv } from '../../npm-cli.mjs';

const LEARNED_WITHIN_MS = 300_000;

export interface Installed { work: string; program: string; env: NodeJS.ProcessEnv; rankers: ChildProcess[] }

export function unpack(file: string, folder: string, name: string) {
  fs.copyFileSync(file, path.join(folder, name));
  const ran = spawnSync('tar', ['-xzf', name], { cwd: folder, encoding: 'utf8' });
  if (ran.status !== 0) throw new Error(`${file} could not be unpacked: ${ran.stderr}`);
}

export function install(tarball: string): Installed {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-languages-'));
  unpack(tarball, work, 'candidate.tgz');
  return { work, program: path.join(work, 'package', 'synaptome.mjs'), env: { ...cleanEnv(), SYNAPTOME_HOST_HOME: path.join(work, 'person') }, rankers: [] };
}

export async function startRanker({ work, program, env, rankers }: Installed, home: string, learned: () => boolean) {
  fs.rmSync(path.join(home, 'ranker.json'), { force: true });
  rankers.push(spawn(process.execPath, [program, '--home', home, 'ranker'], { cwd: work, env, stdio: 'ignore', windowsHide: true }));
  for (const end = performance.now() + LEARNED_WITHIN_MS; performance.now() < end; await sleep(250)) if (readNote(home)?.port && learned()) return;
  throw new Error('the ranking process did not learn the skills');
}

export async function named({ work }: Installed, home: string, text: string): Promise<{ named: string[]; problem?: string }> {
  const reply = await askHookAnswer(home, { text, launcher: 'synaptome', session: { id: crypto.randomUUID(), project: work }, host: { id: 'codex', event: 'UserPromptSubmit', plain: false } }, 0);
  if (!('answer' in reply)) return { named: [], problem: JSON.stringify(reply) };
  const { hookSpecificOutput } = JSON.parse(reply.answer.output ?? '{}');
  return { named: [...(hookSpecificOutput?.additionalContext ?? '').matchAll(/\[([\w.-]+)\]/g)].map((m) => m[1]) };
}

export function added({ work, program, env }: Installed, home: string, text: string): { line?: string; added: string } {
  const ran = spawnSync(process.execPath, [program, '--home', home, 'hook', 'user-prompt', '--host', 'codex'], { input: JSON.stringify({ session_id: crypto.randomUUID(), prompt: text, cwd: work, hook_event_name: 'UserPromptSubmit' }), env, encoding: 'utf8', cwd: work });
  const { systemMessage, ...rest } = JSON.parse(ran.stdout);
  return { line: systemMessage, added: Object.keys(rest).length ? JSON.stringify(rest) : '' };
}

export async function remove({ work, rankers }: Installed) {
  for (const ranker of rankers) await new Promise((resolve) => (ranker.exitCode === null ? (ranker.once('exit', resolve), ranker.kill()) : resolve(null)));
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

export const linesOf = (file: string) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

export function answersIn<T>(file: string, about: object): T[] {
  const [first, ...rows] = fs.existsSync(file) ? linesOf(file) : [];
  if (first && Object.entries(about).every(([name, value]) => first[name] === value)) return rows;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ ...about, at: new Date().toISOString() })}\n`);
  return [];
}
