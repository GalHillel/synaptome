import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openSystem, setSetting, upsertCapability } from '@synaptome/core';
import { askHookAnswer, askRanker, readNote } from '../../apps/cli/src/ranker-client';
import { cleanEnv } from '../npm-cli.mjs';
import { groupOf, rightInThree } from '../v2-gate/languages.mjs';
import { type Asked, type Row, askedFrom, groupsOf, sha256 } from './languages/set.ts';

const LEARNED_WITHIN_MS = 300_000;
const ANSWERED_WITHIN_MS = 10_000;
const FROZEN = new URL('./languages/frozen.json', import.meta.url);
const LIBRARY = new URL('./languages/skills.json', import.meta.url);

const [mode, ...args] = process.argv.slice(2);
const usage = 'usage: node --import tsx scripts/proof/language-check.ts freeze <requests.tar.gz> <own requests folder>\n       … <dev|test> <requests.tar.gz> <own requests folder> <candidate.tgz> <disposable home with the crowded library> <folder of raw evidence>';
if (!(mode === 'freeze' ? args.length === 2 : ['dev', 'test'].includes(mode) && args.length === 5)) throw new Error(usage);
const [archive, own, tarball, crowded, evidence] = args.map((a) => path.resolve(a));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-languages-'));

function unpack(file: string, name: string) {
  fs.copyFileSync(file, path.join(work, name));
  const ran = spawnSync('tar', ['-xzf', name], { cwd: work, encoding: 'utf8' });
  if (ran.status !== 0) throw new Error(`${file} could not be unpacked: ${ran.stderr}`);
}

interface Answer { kind: string; language: string; id: string; intent: string; top?: string[]; named?: string[]; problem?: string; line?: string; added?: string }

async function named(home: string, text: string): Promise<{ named: string[]; problem?: string }> {
  const reply = await askHookAnswer(home, { text, launcher: 'synaptome', session: { id: crypto.randomUUID(), project: work }, host: { id: 'codex', event: 'UserPromptSubmit', plain: false } }, 0);
  if (!('answer' in reply)) return { named: [], problem: JSON.stringify(reply) };
  const { hookSpecificOutput } = JSON.parse(reply.answer.output ?? '{}');
  return { named: [...(hookSpecificOutput?.additionalContext ?? '').matchAll(/\[(\w+)\]/g)].map((m) => m[1]) };
}

const linesOf = (file: string) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const OWN = ['transliterated.jsonl', 'none.jsonl'];

function requests(part: string): Asked[] {
  unpack(archive, 'requests.tgz');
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

function rankerOf(synaptome: string, home: string, env: NodeJS.ProcessEnv): ChildProcess {
  fs.rmSync(path.join(home, 'ranker.json'), { force: true });
  return spawn(process.execPath, [synaptome, '--home', home, 'ranker'], { cwd: work, env, stdio: 'ignore', windowsHide: true });
}

async function ready(home: string, learned: () => boolean) {
  for (const end = performance.now() + LEARNED_WITHIN_MS; performance.now() < end; await sleep(250)) if (readNote(home)?.port && learned()) return;
  throw new Error('the ranking process did not learn the skills');
}

function answersIn(file: string, about: object): Answer[] {
  const [first, ...rows] = fs.existsSync(file) ? linesOf(file) : [];
  if (first && Object.entries(about).every(([name, value]) => first[name] === value)) return rows;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ ...about, at: new Date().toISOString() })}\n`);
  return [];
}

async function measure() {
  const frozen = JSON.parse(fs.readFileSync(FROZEN, 'utf8'));
  if (JSON.stringify(sources()) !== JSON.stringify(frozen.sources)) throw new Error('the requests are not the frozen ones');
  const about = { package: sha256(fs.readFileSync(tarball)), part: mode, library: sha256(fs.readFileSync(LIBRARY, 'utf8')) };
  const file = path.join(evidence, 'languages', mode === 'test' ? 'answers.jsonl' : 'dev.jsonl');
  const rows = answersIn(file, about);
  const known = new Set(rows.map((r) => `${groupOf(r)} ${r.id}`));
  const asked = requests(mode).filter((a) => !known.has(`${groupOf(a)} ${a.id}`));
  const keep = (row: Answer) => {
    rows.push(row);
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  };
  unpack(tarball, 'candidate.tgz');
  const synaptome = path.join(work, 'package', 'synaptome.mjs');
  const env = { ...cleanEnv(), SYNAPTOME_HOST_HOME: path.join(work, 'person') };
  const home = path.join(work, 'home');
  const sys = openSystem(home);
  setSetting(sys.db, 'routing.meaning.waitMs', 5000);
  const library: Record<string, string> = JSON.parse(fs.readFileSync(LIBRARY, 'utf8'));
  for (const [id, description] of Object.entries(library)) upsertCapability(sys, { id, name: id.replaceAll('_', '-'), description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as Parameters<typeof upsertCapability>[1], { status: 'approved' });
  const rankers = [rankerOf(synaptome, home, env)];
  try {
    await ready(home, () => sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM skill_meanings')!.n === Object.keys(library).length);
    for (const { text, ...about } of asked.filter((a) => a.kind !== 'none')) {
      const matches = await askRanker(home, text, 3, ANSWERED_WITHIN_MS);
      if (!matches) throw new Error(`no answer for ${about.language} ${about.id}`);
      keep({ ...about, top: matches.map((m) => m.capabilityId), ...(await named(home, text)) });
    }
    rankers.push(rankerOf(synaptome, crowded, env));
    await ready(crowded, () => true);
    for (const { text, ...about } of asked.filter((a) => a.kind === 'none')) {
      const ran = spawnSync(process.execPath, [synaptome, '--home', crowded, 'hook', 'user-prompt', '--host', 'codex'], { input: JSON.stringify({ session_id: crypto.randomUUID(), prompt: text, cwd: work, hook_event_name: 'UserPromptSubmit' }), env, encoding: 'utf8', cwd: work });
      const { systemMessage, ...rest } = JSON.parse(ran.stdout);
      keep({ ...about, line: systemMessage, added: Object.keys(rest).length ? JSON.stringify(rest) : '' });
    }
  } finally {
    sys.close();
    for (const ranker of rankers) await new Promise((resolve) => (ranker.exitCode === null ? (ranker.once('exit', resolve), ranker.kill()) : resolve(null)));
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
