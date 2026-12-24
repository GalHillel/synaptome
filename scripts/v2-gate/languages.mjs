import fs from 'node:fs';
import path from 'node:path';
import { groupsOf, sha256 } from '../proof/languages/set.ts';

const LEAST_RIGHT = 0.9;
const MOST_BELOW_ENGLISH = 0.05;
const LEAST_LEFT_ALONE = 0.95;
const ENGLISH = 'public en-US';
const percent = (share) => `${(100 * share).toFixed(1)}%`;

export const groupOf = (call) => `${call.kind} ${call.language}`;

export function rightInThree(calls) {
  const shares = {};
  for (const [name, of] of Map.groupBy(calls, groupOf)) shares[name] = of.filter((c) => c.top.slice(0, 3).includes(c.intent)).length / of.length;
  return shares;
}

export function everyLanguage(folder, packageSha, frozen, library) {
  const file = path.join(folder, 'answers.jsonl');
  if (!fs.existsSync(file)) return { ok: false, detail: 'nothing was measured' };
  const [about, ...rows] = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  if (about.package !== packageSha) return { ok: false, detail: 'the measurement belongs to another package' };
  if (about.part !== 'test' || about.library !== sha256(library)) return { ok: false, detail: 'the measurement used other requests or other skills than the frozen ones' };
  const problems = [];
  const groups = groupsOf(rows);
  for (const [name, wanted] of Object.entries(frozen.groups)) if (groups[name]?.requests !== wanted.requests || groups[name].ids !== wanted.ids) problems.push(`${name}: not the ${wanted.requests} frozen requests`);
  for (const name of Object.keys(groups)) if (!frozen.groups[name]) problems.push(`${name}: not a frozen group`);
  if (problems.length) return { ok: false, detail: problems.join('\n') };
  const shares = rightInThree(rows.filter((r) => r.kind !== 'none'));
  const least = Math.max(LEAST_RIGHT, shares[ENGLISH] - MOST_BELOW_ENGLISH);
  const low = Object.entries(shares).filter(([, share]) => share < least).sort((a, b) => a[1] - b[1]);
  if (low.length) problems.push(`the right skill is among the first three in less than ${percent(least)}: ${low.map(([name, share]) => `${name} ${percent(share)}`).join(', ')}`);
  const none = rows.filter((r) => r.kind === 'none');
  const alone = none.filter((r) => r.added === '').length / none.length;
  if (alone < LEAST_LEFT_ALONE) problems.push(`${percent(alone)} of the requests that need no skill got none, ${percent(LEAST_LEFT_ALONE)} are needed`);
  return { ok: !problems.length, detail: problems.join('\n') };
}
