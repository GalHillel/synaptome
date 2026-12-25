import fs from 'node:fs';
import path from 'node:path';
import { openSystem } from '@synaptome/core';
import { askRanker } from '../../apps/cli/src/ranker-client';
import { added, answersIn, install, linesOf, named, remove, startRanker } from './languages/installed.ts';
import { sha256 } from './languages/set.ts';
import { LIBRARIES, type WorkRequest, libraryHash, workGroups } from './languages/work.ts';

interface Answer { id: string; language: string; style: string; expect: string[]; top?: string[]; named?: string[]; problem?: string; line?: string; added?: string }

const ANSWERED_WITHIN_MS = 10_000;
const FROZEN = new URL('./languages/work.json', import.meta.url);
const [mode, requests, ...args] = process.argv.slice(2);
if (!(mode === 'freeze' ? args.length === LIBRARIES.length : ['dev', 'sealed'].includes(mode) && args.length === 3)) throw new Error('usage: node --import tsx scripts/proof/work-check.ts freeze <sealed requests> <home with 200 skills> <600> <1000>\n       … <dev|sealed> <requests> <candidate.tgz> <disposable home with 200, 600 or 1000 skills> <folder of raw evidence>');

function libraryOf(home: string) {
  const sys = openSystem(home);
  try {
    const skills = sys.db.all<{ id: string; description: string }>("SELECT id, description FROM capabilities WHERE kind = 'skill' AND status = 'approved'");
    if (!LIBRARIES.includes(skills.length)) throw new Error(`${home} has ${skills.length} skills, not ${LIBRARIES.join(', ')}`);
    return { size: skills.length, hash: libraryHash(skills) };
  } finally {
    sys.close();
  }
}

const asked: WorkRequest[] = linesOf(requests);
const source = sha256(fs.readFileSync(requests));

if (mode === 'freeze') {
  if (fs.existsSync(FROZEN)) throw new Error('the requests are frozen already');
  const libraries = Object.fromEntries(args.map((home) => libraryOf(home)).map(({ size, hash }) => [size, hash]));
  fs.writeFileSync(FROZEN, `${JSON.stringify({ source, groups: workGroups(asked), libraries }, null, 2)}\n`);
} else {
  const [tarball, home, evidence] = args.map((a) => path.resolve(a));
  if (mode === 'sealed' && JSON.parse(fs.readFileSync(FROZEN, 'utf8')).source !== source) throw new Error('the requests are not the frozen ones');
  const { size, hash } = libraryOf(home);
  const file = path.join(evidence, 'languages', `${mode === 'sealed' ? 'work' : 'dev'}-${size}.jsonl`);
  const rows = answersIn<Answer>(file, { package: sha256(fs.readFileSync(tarball)), part: mode, library: hash, source });
  const known = new Set(rows.map((r) => r.id));
  const installed = install(tarball);
  try {
    await startRanker(installed, home, () => true);
    for (const { text, ...about } of asked.filter((a) => !known.has(a.id))) {
      const row: Answer = { ...about };
      if (about.expect.length) {
        const matches = await askRanker(home, text, 3, ANSWERED_WITHIN_MS);
        if (!matches) throw new Error(`no answer for ${about.id}`);
        Object.assign(row, { top: matches.map((m) => m.capabilityId) }, await named(installed, home, text));
      } else Object.assign(row, added(installed, home, text));
      rows.push(row);
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
    }
  } finally {
    await remove(installed);
  }
  for (const [name, of] of Map.groupBy(rows, (r) => `${r.expect.length ? 'work' : 'none'} ${r.language}`)) {
    const count = (isRight: (r: Answer) => boolean) => `${of.filter(isRight).length} of ${of.length}`;
    console.log(name.startsWith('work') ? `${name}: first three ${count((r) => r.top!.some((id) => r.expect.includes(id)))}, reached the agent ${count((r) => r.named!.some((id) => r.expect.includes(id)))}` : `${name}: left alone ${count((r) => r.added === '')}`);
  }
}
