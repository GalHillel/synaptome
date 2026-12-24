#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countKinds } from '../v2-gate/messages.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const option = (name, other) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? other : process.argv[i + 1]; };
const agent = process.argv[2];
const parts = Number(option('parts', '4'));
const atOnce = Number(option('at-once', String(parts)));
const only = option('only', '');
const image = option('image', 'synaptome-lab-agents');
const tarball = option('package', '');
const packageSha = tarball ? crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex') : null;
const PROGRAMS = { opencode2: '/opt/v2/bin/opencode', 'kilo-code': 'kilo', 'qwen-code': 'qwen', 'gemini-cli': 'gemini', 'kimi-code': 'kimi' };
if (!agent || agent.startsWith('--')) throw new Error('usage: node scripts/host-lab/messages.mjs <agent> [--parts 4] [--at-once 2] [--only <kind>] [--built <folder of a build> | --package <file.tgz>] [--record] [--image <image built from agents.Dockerfile>]');

const out = path.join(root, '.tmp', 'host-messages', agent);
fs.mkdirSync(out, { recursive: true });
const built = tarball ? unpack() : path.resolve(option('built', path.join(root, 'dist')));

function unpack() {
  const folder = path.join(root, '.tmp', 'host-messages', 'package', packageSha.slice(0, 16));
  if (!fs.existsSync(path.join(folder, 'package'))) {
    fs.mkdirSync(folder, { recursive: true });
    const { status, stderr } = spawnSync('tar', ['-xzf', path.relative(folder, path.resolve(tarball)).replaceAll('\\', '/')], { cwd: folder, encoding: 'utf8' });
    if (status !== 0) throw new Error(`the package could not be unpacked: ${stderr}`);
  }
  return path.join(folder, 'package');
}
const run = (part) => new Promise((resolve) => {
  const mounts = [[built, '/opt/built:ro'], [path.join(root, 'scripts'), '/scripts:ro']].flatMap(([from, to]) => ['-v', `${from}:${to}`]);
  const child = spawn('docker', ['run', '--rm', '--network', 'none', '--memory', '2g', ...mounts, image, 'node', '/scripts/host-lab/inside-messages.mjs', agent, String(part), only], { env: { ...process.env, MSYS_NO_PATHCONV: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const text = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (d) => { text[name] += d; });
  child.on('close', () => {
    fs.writeFileSync(path.join(out, `part-${part}${only && `-${only}`}.log`), `${text.stdout}\n----- stderr\n${text.stderr}`);
    resolve(text.stdout.split('\n').filter((l) => l.startsWith('@@')).map((l) => JSON.parse(l.slice(2))));
  });
});
const results = [];
let next = 1;
await Promise.all(Array.from({ length: atOnce }, async () => {
  while (next <= parts) results.push(...await run(next++));
}));
const info = JSON.parse(fs.readFileSync(path.join(built, 'build-info.json'), 'utf8'));
const version = spawnSync('docker', ['run', '--rm', '--network', 'none', image, PROGRAMS[agent] ?? agent, '--version'], { encoding: 'utf8' }).stdout.trim().split(/\s+/).at(-1).replace(/^v/, '');
const about = { agent, version, date: new Date().toISOString().slice(0, 10), build: `${info.commit.slice(0, 7)}${info.sourceDirty ? ' with changes' : ''}`, package: packageSha };
fs.writeFileSync(path.join(out, 'messages.jsonl'), [about, ...results].map((r) => `${JSON.stringify(r)}\n`).join(''));
if (process.argv.includes('--record')) record();

function record() {
  const file = path.join(root, 'docs', 'evidence', 'host-messages.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  const why = Map.groupBy(results.filter((r) => !r.ok), (r) => r.why);
  all.rounds.push({ agent, host: agent.replace(/^opencode2$/, 'opencode'), version, date: about.date, build: about.build, package: packageSha, kinds: countKinds(results), failures: [...why].map(([said, of]) => ({ count: of.length, why: said, cause: 'not known' })) });
  fs.writeFileSync(file, `${JSON.stringify(all, null, 1)}\n`);
}

const kinds = [...new Set(results.map((r) => r.kind))];
for (const kind of kinds) {
  const of = results.filter((r) => r.kind === kind);
  console.log(`${kind.padEnd(12)} ${of.filter((r) => r.ok).length} of ${of.length}   median ${of.map((r) => r.ms).sort((a, b) => a - b)[of.length >> 1]} ms`);
}
for (const r of results.filter((x) => !x.ok).slice(0, 5)) console.log(`failed ${r.id} (${r.kind}): ${r.why}\n  ${r.output}`);
const passed = results.filter((r) => r.ok).length;
console.log(`${agent}: ${passed} of ${results.length} messages reached Synaptome${results.some((r) => r.line) ? ' and showed it' : '; this agent shows no line'}`);
process.exitCode = results.length && passed === results.length ? 0 : 1;
