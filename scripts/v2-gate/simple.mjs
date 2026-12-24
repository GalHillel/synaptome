import fs from 'node:fs';
import path from 'node:path';

export const HOSTS = ['codex', 'claude-code'];
export const ENVIRONMENTS = { clean: 0, crowded: 200 };
export const LEAST_ROUNDS = 10;
const LONGEST_MS = 200;

export function slowest(times, share) {
  return [...times].sort((a, b) => a - b)[Math.ceil(times.length * share) - 1];
}

function problemsOf(environment, file, packageSha, tasks) {
  if (!fs.existsSync(file)) return ['nothing was measured'];
  const [about, ...calls] = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  if (about.environment !== environment || about.package !== packageSha) return ['the measurement belongs to another environment or package'];
  const problems = [];
  if (environment === 'clean' ? about.skills !== 0 : about.skills < ENVIRONMENTS[environment]) problems.push(`${about.skills} skills are not a ${environment} environment`);
  const rounds = (task, host) => new Set(calls.filter((c) => c.task === task && c.host === host).map((c) => c.round)).size;
  const missing = tasks.filter((task) => HOSTS.some((host) => rounds(task, host) < LEAST_ROUNDS));
  if (missing.length) problems.push(`fewer than ${LEAST_ROUNDS} rounds of: ${missing.join(', ')}`);
  const named = (wrong) => [...new Set(calls.filter(wrong).map((c) => c.task))].join(', ');
  const hidden = named((c) => !c.line);
  if (hidden) problems.push(`not shown to the person: ${hidden}`);
  const added = named((c) => c.added !== '');
  if (added) problems.push(`something was added to the context: ${added}`);
  if (calls.some((c) => !Number.isFinite(c.ms))) return [...problems, 'a call has no time'];
  const p95 = calls.length ? slowest(calls.map((c) => c.ms), 0.95) : Infinity;
  if (p95 > LONGEST_MS) problems.push(`95 of 100 calls took up to ${Math.round(p95)} ms, ${LONGEST_MS} are allowed`);
  return problems;
}

export function simpleTasksUnharmed(folder, packageSha, tasks) {
  const results = Object.keys(ENVIRONMENTS).map((environment) => ({ environment, problems: problemsOf(environment, path.join(folder, `${environment}.jsonl`), packageSha, tasks) }));
  return { ok: results.every((r) => !r.problems.length), detail: results.filter((r) => r.problems.length).map((r) => `${r.environment}: ${r.problems.join('; ')}`).join('\n') };
}
