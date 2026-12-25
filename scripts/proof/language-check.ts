import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSystem, setSetting, upsertCapability } from '@synaptome/core';
import { askRanker } from '../../apps/cli/src/ranker-client';
import { groupOf, rightInThree } from '../v2-gate/languages.mjs';
import { added, answersIn, install, linesOf, named, remove, startRanker, unpack } from './languages/installed.ts';
import { type Asked, type Row, askedFrom, groupsOf, sha256 } from './languages/set.ts';

const ANSWERED_WITHIN_MS = 10_000;
const FROZEN = new URL('./languages/frozen.json', import.meta.url);
const LIBRARY = new URL('./languages/skills.json', import.meta.url);

const [mode, ...args] = process.argv.slice(2);
const usage = 'usage: node --import tsx scripts/proof/language-check.ts freeze <requests.tar.gz> <own requests folder>\n       … <dev|test> <requests.tar.gz> <own requests folder> <candidate.tgz> <disposable home with the crowded library> <folder of raw evidence>';
if (!(mode === 'freeze' ? args.length === 2 : ['dev', 'test'].includes(mode) && args.length === 5)) throw new Error(usage);
const [archive, own, tarball, crowded, evidence] = args.map((a) => path.resolve(a));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-languages-'));

interface Answer { kind: string; language: string; id: string; intent: string; top?: string[]; named?: string[]; problem?: string; line?: string; added?: string }

const OWN = ['transliterated.jsonl', 'none.jsonl'];

function requests(part: string): Asked[] {
  unpack(archive, work, 'requests.tgz');
  const files = new Map(fs.globSync('*/data/[a-z]*.jsonl', { cwd: work }).sort().map((f) => [path.basename(f, '.jsonl'), path.join(work, f)]));
  const read = new Map<string, Row[]>();
  const rowsOf = (language: string) => read.get(language) ?? read.set(language, linesOf(files.get(language)!)).get(language)!;
  const set = part === 'test' ? 'sealed' : 'dev';
  const [transliterated, none] = OWN.map((name) => linesOf(path.join(own, name)).filter((r) => r.set === set));
  return [
    ...askedFrom(rowsOf, [...files.keys()], part),
    ...transliterated.map((r) => ({ kind: r.kind, language: 'he-IL', id: r.id, intent: r.intent, text: r.text })),
    ...none.map((r) => ({ kind: 'none', language: 'all', id: r.id, intent: '', text: r.text })),
  ];
}

const sources = () => Object.fromEntries([['requests', archive], ...OWN.map((name) => [name, path.join(own, name)])].map(([name, file]) => [name, sha256(fs.readFileSync(file))]));

async function measure() {
  const frozen = JSON.parse(fs.readFileSync(FROZEN, 'utf8'));
  if (JSON.stringify(sources()) !== JSON.stringify(frozen.sources)) throw new Error('the requests are not the frozen ones');
  const about = { package: sha256(fs.readFileSync(tarball)), part: mode, library: sha256(fs.readFileSync(LIBRARY, 'utf8')) };
  const file = path.join(evidence, 'languages', mode === 'test' ? 'answers.jsonl' : 'dev.jsonl');
  const rows = answersIn<Answer>(file, about);
  const known = new Set(rows.map((r) => `${groupOf(r)} ${r.id}`));
  const asked = requests(mode).filter((a) => !known.has(`${groupOf(a)} ${a.id}`));
  const keep = (row: Answer) => {
    rows.push(row);
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  };
  const installed = install(tarball);
  const home = path.join(work, 'home');
  const sys = openSystem(home);
  setSetting(sys.db, 'routing.meaning.waitMs', 5000);
  const library: Record<string, string> = JSON.parse(fs.readFileSync(LIBRARY, 'utf8'));
  for (const [id, description] of Object.entries(library)) upsertCapability(sys, { id, name: id.replaceAll('_', '-'), description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as Parameters<typeof upsertCapability>[1], { status: 'approved' });
  try {
    await startRanker(installed, home, () => sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM skill_meanings')!.n === Object.keys(library).length);
    for (const { text, ...about } of asked.filter((a) => a.kind !== 'none')) {
      const matches = await askRanker(home, text, 3, ANSWERED_WITHIN_MS);
      if (!matches) throw new Error(`no answer for ${about.language} ${about.id}`);
      keep({ ...about, top: matches.map((m) => m.capabilityId), ...(await named(installed, home, text)) });
    }
    await startRanker(installed, crowded, () => true);
    for (const { text, ...about } of asked.filter((a) => a.kind === 'none')) keep({ ...about, ...added(installed, crowded, text) });
  } finally {
    sys.close();
    await remove(installed);
  }
  const wanted = rows.filter((r) => r.kind !== 'none');
  const reached: Record<string, number> = rightInThree(wanted.map((r) => ({ ...r, top: r.named }))) as Record<string, number>;
  const shares = Object.entries(rightInThree(wanted) as Record<string, number>).sort((a, b) => a[1] - b[1]);
  console.log('group, right among the first three, named to the agent among the first three');
  console.log(shares.map(([name, share]) => `${name} ${(100 * share).toFixed(1)} ${(100 * reached[name]).toFixed(1)}`).join('\n'));
  for (const r of rows.filter((r) => r.problem)) console.log(`${groupOf(r)} ${r.id}: ${r.problem}`);
  console.log(`no skill needed and none given: ${rows.filter((r) => r.added === '').length} of ${rows.filter((r) => r.kind === 'none').length}`);
}

try {
  if (mode === 'freeze') {
    if (fs.existsSync(FROZEN)) throw new Error('the requests are frozen already');
    fs.writeFileSync(FROZEN, `${JSON.stringify({ sources: sources(), groups: groupsOf(requests('test')) }, null, 2)}\n`);
  } else await measure();
} finally {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
