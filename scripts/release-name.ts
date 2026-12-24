import { spawnSync } from 'node:child_process';
import path from 'node:path';

const gate = (root: string, candidate: string, evidence: string) =>
  spawnSync(process.execPath, [path.join(root, 'scripts', 'v2-gate.mjs'), candidate, evidence], { stdio: 'inherit' }).status === 0;

export function mayBeNamed(version: string, root: string, env: NodeJS.ProcessEnv = process.env, passes = gate): void {
  const [, major, rest] = /^(\d+)\.(.*)$/.exec(version)!;
  if (Number(major) < 2 || rest.includes('-')) return;
  const { RELEASE_CANDIDATE: candidate, RELEASE_EVIDENCE: evidence } = env;
  if (!candidate || !evidence) throw new Error(`${version} needs a candidate that passed every gate: set RELEASE_CANDIDATE to its package and RELEASE_EVIDENCE to the folder of its raw evidence, or build ${version}-rc.N`);
  if (!passes(root, candidate, evidence)) throw new Error(`the candidate did not pass every gate, so no package may be called ${version}`);
}
