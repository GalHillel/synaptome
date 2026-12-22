#!/usr/bin/env node
/**
 * The autonomy lab: does an ordinary request make a real host find, load and use the right capability, although nobody
 * mentions Synaptome? Real host, real model, disposable containers, free models that need no account. Same tasks with
 * and without Synaptome. What happened is read from Synaptome's own records and from the finished files, never from what
 * the model says about itself.
 *
 *   npx tsx scripts/autonomy-lab/seed.ts <new home>
 *   node scripts/autonomy-lab/run.mjs --home <home> [--host opencode] [--model <id>] [--arms connected,control]
 *                                     [--resume <run folder>]   finished sessions are read, not run again
 *                                     [--only id,id] [--repeat 1] [--parallel 3] [--out <file.json>]
 *
 * Only the fixture tasks leave this machine (to the free model's provider).
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
/** `run`: one prompt, non-interactive, JSON events on stdout. The prompt arrives in $PROMPT. */
const HOSTS = {
  opencode: { pkg: 'opencode-ai', bin: 'opencode', model: 'opencode/big-pickle', run: 'opencode run --format json --auto -m "$MODEL" "$PROMPT"' },
  'kilo-code': { pkg: '@kilocode/cli', bin: 'kilo', model: '', run: 'kilo run --format json --auto ${MODEL:+-m "$MODEL"} "$PROMPT"' },
};
const hostId = opt('host', 'opencode');
const host = HOSTS[hostId];
const model = opt('model', host.model);
const spec = JSON.parse(fs.readFileSync(path.join(root, 'scripts/autonomy-lab/tasks.json'), 'utf8'));
const only = opt('only')?.split(',');
const tasks = spec.tasks.filter((t) => !only || only.includes(t.id));
const arms = opt('arms', 'connected,control').split(',');
const seedHome = path.resolve(opt('home'));
const resume = opt('resume');
const work = resume ? path.resolve(resume) : fs.mkdtempSync(path.join(root, '.tmp', 'autonomy', 'run-'));
const image = `synaptome-lab-${hostId}`;
const docker = (args, input) => spawnSync('docker', args, { encoding: 'utf8', input, env: { ...process.env, MSYS_NO_PATHCONV: '1' }, maxBuffer: 1 << 28 });

if (docker(['image', 'inspect', image]).status !== 0) {
  const b = docker(['build', '-t', image, '-'], `FROM node:24-slim\nRUN apt-get update -qq && apt-get install -y -qq git ca-certificates >/dev/null && npm install -g --no-fund --no-audit --allow-scripts=${host.pkg} ${host.pkg}\n`);
  if (b.status !== 0) throw new Error(b.stderr.slice(-800));
}
const dist = path.join(work, 'dist');
if (!fs.existsSync(dist)) fs.cpSync(path.join(root, 'dist'), dist, { recursive: true });

const seedDb = new DatabaseSync(path.join(seedHome, 'synaptome.db'));
const before = { route: seedDb.prepare('SELECT COALESCE(MAX(id),0) n FROM route_decisions').get().n, act: seedDb.prepare('SELECT COALESCE(MAX(id),0) n FROM activations').get().n };
seedDb.close();
const matchFiles = (dir, pattern) => {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
  return fs.readdirSync(dir, { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => re.test(f) && fs.statSync(path.join(dir, f)).isFile());
};
const marker = (dir, [file, re]) => matchFiles(dir, file).some((f) => new RegExp(re, 'm').test(fs.readFileSync(path.join(dir, f), 'utf8')));

// The service's own words, not "rate limit" in general: a model that reviews an API writes about rate limits.
const LIMIT = /Free usage limit reached|"statusCode": ?429/;
let limited = false;
function session(task, arm, rep) {
  return new Promise((resolve) => {
    const dir = path.join(work, `${task.id}-${arm}-${rep}`);
    const saved = path.join(dir, 'events.jsonl');
    if (fs.existsSync(saved) && !LIMIT.test(fs.readFileSync(saved, 'utf8') + fs.readFileSync(path.join(dir, 'stderr.txt'), 'utf8'))) return resolve(evaluate(dir, task, arm, rep, null));
    if (fs.existsSync(dir)) fs.renameSync(dir, `${dir}.unfinished-${Date.now()}`);
    const project = path.join(dir, 'project');
    fs.mkdirSync(project, { recursive: true });
    for (const [f, c] of Object.entries(task.files)) fs.writeFileSync(path.join(project, f), c);
    const data = path.join(dir, 'home');
    fs.cpSync(seedHome, data, { recursive: true });
    const connect = arm === 'control' ? '' : `node /opt/synaptome/synaptome.mjs --home /data hosts connect ${hostId} --project /work --yes >/tmp/connect.log 2>&1 || { cat /tmp/connect.log >&2; exit 90; };`;
    const t0 = Date.now();
    const name = `synaptome-session-${path.basename(work)}-${task.id}-${arm}-${rep}`;
    const c = spawn('docker', ['run', '--rm', '--init', '--name', name, '--cpus', '1.5', '--memory', '2g', '-e', 'PROMPT', '-e', 'MODEL', '-v', `${project}:/work`, '-v', `${data}:/data`, '-v', `${dist}:/opt/synaptome:ro`, '-w', '/work', image, 'bash', '-c', `git init -q . 2>/dev/null; ${connect} ${host.run}`], { env: { ...process.env, PROMPT: task.prompt, MODEL: model, MSYS_NO_PATHCONV: '1' } });
    // A session that hangs is ended from outside: hosts leave child processes that keep a container alive.
    const limit = setTimeout(() => docker(['kill', name]), 300_000);
    let out = '';
    let err = '';
    // A free quota that ran out is respected: this session stops, and no new one starts.
    const watch = () => { if (!limited && LIMIT.test(out.slice(-4000) + err.slice(-4000))) { limited = true; docker(['kill', name]); } };
    c.stdout.on('data', (d) => ((out += d), watch()));
    c.stderr.on('data', (d) => ((err += d), watch()));
    c.on('close', (code) => {
      clearTimeout(limit);
      fs.writeFileSync(path.join(dir, 'events.jsonl'), out);
      fs.writeFileSync(path.join(dir, 'stderr.txt'), err);
      resolve(evaluate(dir, task, arm, rep, Math.round((Date.now() - t0) / 1000)));
    });
  });
}

/** What happened, from Synaptome's records and the finished files. */
function evaluate(dir, task, arm, rep, seconds) {
  const project = path.join(dir, 'project');
  const data = path.join(dir, 'home');
  const out = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
  const err = fs.readFileSync(path.join(dir, 'stderr.txt'), 'utf8');
      const db = new DatabaseSync(path.join(data, 'synaptome.db'));
      const seen = db.prepare("SELECT payload FROM events WHERE type='mcp.connected' ORDER BY id DESC LIMIT 1").get();
      const routes = db.prepare(`SELECT origin, selected FROM route_decisions WHERE id > ${before.route}`).all().map((r) => ({ origin: r.origin, selected: JSON.parse(r.selected).map((s) => s.capabilityId) }));
      const loaded = db.prepare(`SELECT capability_id id, host, reason FROM activations WHERE id > ${before.act} ORDER BY id`).all();
      db.close();
      const events = out.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      const stamps = events.map((e) => e.timestamp).filter(Number.isFinite);
      const tools = events.filter((e) => e.type === 'tool_use').map((e) => e.part?.tool).filter(Boolean);
      const tokens = events.filter((e) => e.type === 'step_finish').reduce((n, e) => n + (e.part?.tokens?.input ?? 0) + (e.part?.tokens?.cache?.read ?? 0) + (e.part?.tokens?.output ?? 0), 0);
      const want = task.needs && `house.${task.needs}`;
      const marks = task.markers.map((m) => marker(project, m));
      const r = {
        task: task.id, arm, rep, needs: task.needs, ran: !LIMIT.test(out + err) && events.some((e) => e.type === 'text' || e.type === 'tool_use'), seconds: seconds ?? (stamps.length ? Math.round((stamps.at(-1) - stamps[0]) / 1000) : null), tokens, tools: [...new Set(tools)],
        recognised: !!seen, routed: routes.length > 0, routedBy: [...new Set(routes.map((x) => x.origin))],
        selectedRight: want ? routes.some((x) => x.selected[0] === want) : routes.every((x) => !x.selected.length),
        loaded: loaded.map((l) => l.id), loadedRight: want ? loaded.some((l) => l.id === want) : !loaded.length,
        markers: `${marks.filter(Boolean).length}/${marks.length}`, used: want ? marks.length > 0 && marks.every(Boolean) : null,
        
      };
      console.log(`${r.ran ? ' ' : '!'} ${task.id.padEnd(14)} ${arm.padEnd(10)} ${String(r.seconds).padStart(4)} s  recognised ${+r.recognised} routed ${+r.routed} right ${+r.selectedRight} loaded ${+(r.loaded.length > 0)} rules ${r.markers}  ${r.tools.join(',').slice(0, 90)}`);
      return r;
}

const queue = tasks.flatMap((t) => arms.flatMap((a) => Array.from({ length: Number(opt('repeat', '1')) }, (_, i) => [t, a, i])));
const results = [];
await Promise.all(Array.from({ length: Number(opt('parallel', '2')) }, async () => { while (queue.length && !limited) results.push(await session(...queue.shift())); }));
const sum = Object.fromEntries(arms.map((arm) => {
  const all = results.filter((r) => r.arm === arm && r.ran);
  const rel = all.filter((r) => r.needs);
  const plain = all.filter((r) => !r.needs);
  const n = (f, l = rel) => `${l.filter(f).length}/${l.length}`;
  const m = rel.map((r) => r.markers.split('/').map(Number));
  return [arm, { sessions: all.length, relevant: { recognised: n((r) => r.recognised), routed: n((r) => r.routed), rightFirst: n((r) => r.selectedRight), loadedRight: n((r) => r.loadedRight), allRulesFollowed: n((r) => r.used), rules: `${m.reduce((a, x) => a + x[0], 0)}/${m.reduce((a, x) => a + x[1], 0)}` }, plain: { loadedAnything: n((r) => r.loaded.length > 0, plain) }, medianSeconds: all.map((r) => r.seconds).sort((a, b) => a - b)[all.length >> 1] ?? null, medianTokens: all.map((r) => r.tokens).sort((a, b) => a - b)[all.length >> 1] ?? null }];
}));
const version = docker(['run', '--rm', image, host.bin, '--version']).stdout.trim().split('\n').pop();
const report = { date: new Date().toISOString().slice(0, 10), host: hostId, hostVersion: version, model, synaptome: JSON.parse(fs.readFileSync(path.join(dist, 'build-info.json'), 'utf8')).version, kind: 'real host, real model, fixture skills', notRun: queue.length + results.filter((r) => !r.ran).length, stoppedByFreeQuota: limited, summary: sum, sessions: results.sort((a, b) => a.task.localeCompare(b.task) || a.arm.localeCompare(b.arm)) };
fs.writeFileSync(path.resolve(opt('out', path.join(work, 'report.json'))), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(sum, null, 1), `\n${work}`);
