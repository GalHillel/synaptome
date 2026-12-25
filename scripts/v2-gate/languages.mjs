import fs from 'node:fs';
import path from 'node:path';
import { groupsOf, sha256 } from '../proof/languages/set.ts';
import { LIBRARIES, workGroups } from '../proof/languages/work.ts';

const WORK_RIGHT = 0.9;
const WORK_REACHED = 0.85;
const WORK_APART = 0.05;
const ROUNDING = 1e-9;
const LARGE_RIGHT = 0.9;
const PUBLIC_RIGHT = 0.8;
const LEAST_LEFT_ALONE = 0.95;
const PUBLIC_NEEDED = ['es-ES', 'pt-PT', 'fr-FR', 'de-DE', 'ru-RU', 'zh-CN', 'zh-TW', 'ja-JP'].map((language) => `public ${language}`);
const WORK_LANGUAGES = ['en', 'he'];
const [USUAL, , LARGEST] = LIBRARIES;
const percent = (share) => `${(100 * share).toFixed(1)}%`;

export const groupOf = (call) => `${call.kind} ${call.language}`;

export function rightInThree(calls) {
  const shares = {};
  for (const [name, of] of Map.groupBy(calls, groupOf)) shares[name] = of.filter((c) => c.top.slice(0, 3).includes(c.intent)).length / of.length;
  return shares;
}

const share = (rows, isRight) => (rows.length ? rows.filter(isRight).length / rows.length : 0);
const first = (row) => row.top.slice(0, 3).some((id) => row.expect.includes(id));
const reached = (row) => row.named.some((id) => row.expect.includes(id));

function read(folder, name, packageSha) {
  const file = path.join(folder, name);
  if (!fs.existsSync(file)) return { problem: `${name}: nothing was measured` };
  const [about, ...rows] = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return about.package === packageSha ? { about, rows } : { problem: `${name}: the measurement belongs to another package` };
}

function otherRequests(groups, wanted) {
  return [
    ...Object.entries(wanted).filter(([name, of]) => groups[name]?.requests !== of.requests || groups[name].ids !== of.ids).map(([name, of]) => `${name}: not the ${of.requests} frozen requests`),
    ...Object.keys(groups).filter((name) => !wanted[name]).map((name) => `${name}: not a frozen group`),
  ];
}

function publicRequests(folder, packageSha, frozen, library) {
  const { problem, about, rows } = read(folder, 'answers.jsonl', packageSha);
  if (problem) return { problems: [problem], notes: [], none: [] };
  if (about.part !== 'test' || about.library !== sha256(library)) return { problems: ['answers.jsonl: other requests or other skills than the frozen ones were used'], notes: [], none: [] };
  const problems = otherRequests(groupsOf(rows), frozen.groups);
  if (problems.length) return { problems, notes: [], none: [] };
  const shares = Object.entries(rightInThree(rows.filter((r) => r.kind !== 'none'))).sort((a, b) => a[1] - b[1]);
  const low = shares.filter(([name, of]) => PUBLIC_NEEDED.includes(name) && of < PUBLIC_RIGHT);
  if (low.length) problems.push(`the right skill is among the first three in less than ${percent(PUBLIC_RIGHT)}: ${low.map(([name, of]) => `${name} ${percent(of)}`).join(', ')}`);
  return { problems, notes: [`all public groups: ${shares.map(([name, of]) => `${name} ${percent(of)}`).join(', ')}`], none: rows.filter((r) => r.kind === 'none') };
}

function workRequests(folder, packageSha, frozen, size) {
  const name = `work-${size}`;
  const { problem, about, rows } = read(folder, `${name}.jsonl`, packageSha);
  if (problem) return { problems: [problem], notes: [], none: [] };
  if (about.part !== 'sealed' || about.library !== frozen.libraries[size]) return { problems: [`${name}: other requests or other skills than the frozen ones were used`], notes: [], none: [] };
  const problems = otherRequests(workGroups(rows), frozen.groups).map((p) => `${name}: ${p}`);
  if (problems.length) return { problems, notes: [], none: [] };
  const needed = rows.filter((r) => r.expect.length);
  const shares = Object.fromEntries(WORK_LANGUAGES.map((language) => {
    const own = needed.filter((r) => r.language === language);
    return [language, { three: share(own, first), agent: share(own, reached) }];
  }));
  const all = share(needed, first);
  if (size === USUAL) {
    for (const [language, { three, agent }] of Object.entries(shares)) {
      if (three < WORK_RIGHT) problems.push(`${name}: ${language}: the right skill is among the first three in ${percent(three)}, ${percent(WORK_RIGHT)} are needed`);
      if (agent < WORK_REACHED) problems.push(`${name}: ${language}: the right skill reaches the agent in ${percent(agent)}, ${percent(WORK_REACHED)} are needed`);
    }
    for (const key of ['three', 'agent']) {
      const [a, b] = WORK_LANGUAGES.map((language) => shares[language][key]);
      if (Math.abs(a - b) - WORK_APART > ROUNDING) problems.push(`${name}: English and Hebrew are ${percent(Math.abs(a - b))} apart (${percent(a)} and ${percent(b)}), ${percent(WORK_APART)} are allowed`);
    }
  }
  if (size === LARGEST && all < LARGE_RIGHT) problems.push(`${name}: the right skill is among the first three in ${percent(all)}, ${percent(LARGE_RIGHT)} are needed`);
  const notes = [`${name}: first three ${percent(all)}, reached the agent ${percent(share(needed, reached))}; ${WORK_LANGUAGES.map((l) => `${l} ${percent(shares[l].three)} and ${percent(shares[l].agent)}`).join('; ')}`];
  return { problems, notes, none: size === USUAL ? rows.filter((r) => !r.expect.length) : [] };
}

export function everyLanguage(folder, packageSha, frozen, library, work) {
  const parts = [publicRequests(folder, packageSha, frozen, library), ...LIBRARIES.map((size) => workRequests(folder, packageSha, work, size))];
  const problems = parts.flatMap((p) => p.problems);
  for (const { none } of parts.filter((p) => p.none.length)) {
    const alone = share(none, (r) => r.added === '');
    if (alone < LEAST_LEFT_ALONE) problems.push(`${percent(alone)} of the ${none.length} requests that need no skill got none, ${percent(LEAST_LEFT_ALONE)} are needed`);
  }
  return { ok: !problems.length, detail: [...problems, ...parts.flatMap((p) => p.notes)].join('\n') };
}
