/**
 * Real-session host benchmark (plan NG, M0 and M2). Runs real `claude -p` sessions in disposable projects and records
 * what actually happened, from Claude Code's own stream: which tools were called, whether a skill was loaded (the
 * `Skill` tool) or a Synaptome capability fetched (`mcp__synaptome__get_capability`), cost, time, and the result of an
 * objective check command run afterwards in the project. Never trusts the model's own claim of success.
 *
 * It spends real model budget, so it is a DRY RUN unless `--run` is given together with both caps. The dry run prints
 * the exact plan (sessions, model, per-session and total caps) to put to the owner for approval.
 *
 *   npx tsx scripts/host-bench.ts --tasks tests/host/tasks/baseline.json [--arms control,bridge] [--repeat 1]
 *        [--profile clean|realistic] [--model <id>] [--only id1,id2]
 *        [--run --max-usd-per-session 0.5 --max-usd-total 10] [--out .tmp/host-bench]
 *
 * Profiles: clean = `--setting-sources project,local` (user-level settings, hooks and plugins do not load; user-level
 * skills in ~/.claude/skills still do, which is reported as a limitation of this isolation); realistic = the user's
 * settings as they are, read only. Projects and the Synaptome home are disposable copies; nothing personal is written.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const has = (f: string) => argv.includes(f);

/** A pre-registered marker of applied guidance (INFERRED): a pattern looked for in the finished project's files. */
interface Marker { id: string; file: string; pattern: string; absent?: boolean }
interface Task { id: string; prompt: string; needs: string[]; check?: string; files?: Record<string, string>; hiddenFiles?: Record<string, string>; applies?: Marker[] }
interface Session {
  task: string; arm: string; rep: number; ok: boolean; error?: string; costUsd: number | null; ms: number;
  tools: string[]; skillsLoaded: string[]; synaptomeFetched: string[]; failedLoads: string[]; inlined: string[]; applied: Record<string, boolean>; hookContext: boolean; offered: string[];
  check: { command: string; exit: number | null; output?: string } | null; resultText: string;
}

const tasks: Task[] = JSON.parse(fs.readFileSync(path.resolve(val('--tasks', 'tests/host/tasks/baseline.json')!), 'utf8')).filter((t: Task) => !val('--only') || val('--only')!.split(',').includes(t.id));
const arms = val('--arms', 'control,bridge')!.split(',');
const repeat = Number(val('--repeat', '1'));
const profile = val('--profile', 'clean')!;
const model = val('--model');
const perSession = Number(val('--max-usd-per-session', 'NaN'));
const total = Number(val('--max-usd-total', 'NaN'));
const out = path.resolve(val('--out', path.join(ROOT, '.tmp', 'host-bench', new Date().toISOString().replace(/[:.]/g, '-')))!);
const sessions = tasks.length * arms.length * repeat;

const plan = { tasks: tasks.length, arms, repeat, sessions, profile, model: model ?? '(Claude Code default)', maxUsdPerSession: perSession, maxUsdTotal: total, ceiling: Number.isFinite(perSession) ? Math.min(sessions * perSession, total) : null };
process.stdout.write(`host benchmark plan\n${JSON.stringify(plan, null, 2)}\n`);
if (!has('--run')) {
  process.stdout.write('\nDRY RUN: nothing was started. Add --run with --max-usd-per-session and --max-usd-total once the owner has approved this scope.\n');
  process.exit(0);
}
if (!Number.isFinite(perSession) || !Number.isFinite(total) || perSession <= 0 || total <= 0) throw new Error('--run needs --max-usd-per-session and --max-usd-total');

// A disposable Synaptome home: a consistent copy of the development registry (online backup; the source is only read).
const dist = path.join(ROOT, 'dist', 'synaptome.mjs');
// Arms: control = no Synaptome; bridge = hint + MCP (arm A); skills = project skills placed at connect and on the
// prompt (arms B and C); inline = the top capability's core in the prompt context at very high confidence (arm D).
if (arms.some((a) => a !== 'control') && !fs.existsSync(dist)) throw new Error('build first (npm run build): the bridge must use the built package');
fs.mkdirSync(out, { recursive: true });
const home = path.join(out, 'home');
fs.mkdirSync(home, { recursive: true });
const srcDb = new DatabaseSync(path.join(ROOT, '.synaptome-dev', 'synaptome.db'), { readOnly: true });
await backup(srcDb, path.join(home, 'synaptome.db'));
srcDb.close();
fs.cpSync(path.join(ROOT, '.synaptome-dev', 'store'), path.join(home, 'store'), { recursive: true });

const syn = (args: string[]) => spawnSync(process.execPath, [dist, '--home', home, ...args], { encoding: 'utf8', env: { ...process.env, SYNAPTOME_LAUNCHER: dist } });

function claude(project: string, prompt: string): Promise<{ lines: any[]; ms: number; code: number | null }> {
  // Edits are accepted; shell use is limited to package managers and runtimes the tasks need; nothing else is pre-approved.
  const allowed = ['Bash(npm:*)', 'Bash(npx:*)', 'Bash(node:*)', 'Bash(python:*)', 'Bash(pytest:*)', 'Skill', 'mcp__synaptome__get_capability', 'mcp__synaptome__route_task', 'mcp__synaptome__record_outcome'];
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--no-session-persistence', '--permission-mode', 'acceptEdits', '--allowedTools', ...allowed, '--max-budget-usd', String(perSession), '--setting-sources', profile === 'clean' ? 'project,local' : 'user,project,local', ...(model ? ['--model', model] : [])];
  if (args.some((a) => /[\s"&|<>^%]/.test(a))) throw new Error('unsafe argument');
  const quoted = args.map((a) => (/[()*:]/.test(a) ? `"${a}"` : a));
  const t0 = Date.now();
  return new Promise((resolve) => {
    // The prompt goes through stdin, so no user text is ever part of a shell command line.
    const child = process.platform === 'win32' ? spawn(['claude', ...quoted].join(' '), { cwd: project, shell: true }) : spawn('claude', args, { cwd: project });
    let buf = '';
    child.stdout.on('data', (d) => (buf += d));
    child.stdin.end(prompt);
    child.on('close', (code) => resolve({ lines: buf.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }), ms: Date.now() - t0, code }));
  });
}

const results: Session[] = [];
let spent = 0;
let stoppedBy: string | null = null;
run: for (const task of tasks) for (const arm of arms) for (let rep = 1; rep <= repeat; rep++) {
  // Hard cap: a session starts only if even its own maximum still fits in what is left of the total.
  if (spent + perSession > total + 1e-9) break run;
  const project = fs.mkdtempSync(path.join(os.tmpdir(), `synaptome-hb-${task.id}-`));
  for (const [f, c] of Object.entries(task.files ?? {})) fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true }), fs.writeFileSync(path.join(project, f), c);
  if (arm !== 'control') {
    const b = syn(['bridge', 'init', project, ...(arm === 'skills' ? ['--materialize'] : arm === 'inline' ? ['--inline'] : [])]);
    if (b.status !== 0) throw new Error(`bridge init failed: ${b.stderr}`);
  }
  const before = Number(JSON.parse(syn(['--json', 'decisions']).stdout || '[]')[0]?.id ?? 0);
  const r = await claude(project, task.prompt);
  // The raw stream is kept for diagnosis (which skills the host listed at start, the exact hook context). Trial 3
  // could not tell "the host did not list the placed skill" from "the model chose not to load it" without it.
  fs.writeFileSync(path.join(out, `${task.id}-${arm}-${rep}.jsonl`), r.lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const tools: string[] = [];
  const skills: string[] = [];
  const fetched: string[] = [];
  let hookContext = false;
  // A load counts only when the tool call succeeded: the diagnostic run showed "Unknown skill" errors, which must not
  // count as loads.
  const failed = new Set<string>();
  for (const l of r.lines) for (const b of l.type === 'user' ? l.message?.content ?? [] : []) if (b.type === 'tool_result' && b.is_error) failed.add(b.tool_use_id);
  const attempted: string[] = [];
  for (const l of r.lines) {
    for (const b of l.type === 'assistant' ? l.message?.content ?? [] : []) if (b.type === 'tool_use') {
      tools.push(b.name);
      const ok = !failed.has(b.id);
      if (b.name === 'Skill') (ok ? skills : attempted).push(String(b.input?.skill ?? b.input?.command ?? ''));
      if (b.name === 'mcp__synaptome__get_capability') (ok ? fetched : attempted).push(String(b.input?.capability_id ?? b.input?.id ?? ''));
    }
    if (l.type === 'system' && /hook/.test(String(l.subtype)) && /UserPromptSubmit/.test(JSON.stringify(l)) && /additionalContext/.test(JSON.stringify(l))) hookContext = true;
  }
  const result = r.lines.find((l) => l.type === 'result') ?? {};
  const decisions = JSON.parse(syn(['--json', 'decisions']).stdout || '[]').filter((d: any) => d.id > before);
  const offered = decisions.flatMap((d: any) => (d.selected ?? []).map((s: any) => s.capabilityId ?? s.capability_id));
  const inlined = decisions.flatMap((d: any) => (d.metrics?.inlined ? [d.metrics.inlined.capabilityId] : []));
  let check: Session['check'] = null;
  if (task.check) {
    // Hidden check files are written only now, after the session: the model never sees the acceptance tests, so it
    // cannot fit its work to them. They overwrite any file of the same name the session created.
    for (const [f, c] of Object.entries(task.hiddenFiles ?? {})) fs.mkdirSync(path.dirname(path.join(project, f)), { recursive: true }), fs.writeFileSync(path.join(project, f), c);
    const c = spawnSync(task.check, { cwd: project, shell: true, encoding: 'utf8', timeout: 300_000 });
    check = { command: task.check, exit: c.status, output: `${c.stdout ?? ''}${c.stderr ?? ''}`.slice(-2000) };
  }
  // Markers are checked in the project's own files (dependency, build and tool folders skipped); "absent" markers
  // pass when nothing matches. Written before any run, so they cannot be fitted to what a session produced.
  const applied: Record<string, boolean> = {};
  if (task.applies?.length) {
    const files: string[] = [];
    const walk = (d: string, depth: number) => {
      if (depth > 5 || files.length > 2000) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) { if (!/^(node_modules|\.git|\.venv|venv|__pycache__|dist|build|\.claude|\.pytest_cache)$/.test(e.name)) walk(path.join(d, e.name), depth + 1); }
        else files.push(path.relative(project, path.join(d, e.name)).replace(/\\/g, '/'));
      }
    };
    walk(project, 0);
    for (const m of task.applies) {
      const re = new RegExp(m.pattern, 'm');
      const hit = files.filter((p) => new RegExp(m.file).test(p)).some((p) => { try { return re.test(fs.readFileSync(path.join(project, p), 'utf8')); } catch { return false; } });
      applied[m.id] = m.absent ? !hit : hit;
    }
  }
  const cost = typeof result.total_cost_usd === 'number' ? result.total_cost_usd : null;
  spent += cost ?? perSession;
  results.push({ task: task.id, arm, rep, ok: r.code === 0 && !result.is_error, error: result.is_error ? String(result.result ?? result.subtype) : undefined, costUsd: cost, ms: r.ms, tools, skillsLoaded: skills, synaptomeFetched: fetched, failedLoads: attempted, inlined, applied, hookContext, offered, check, resultText: String(result.result ?? '').slice(0, 400) });
  fs.writeFileSync(path.join(out, 'sessions.json'), JSON.stringify(results, null, 2));
  process.stdout.write(`${task.id} ${arm} #${rep}: tools=${tools.length} skills=[${skills}] fetched=[${fetched}] failedLoads=[${attempted}] offered=[${offered}] inlined=[${inlined}] applied=${JSON.stringify(applied)} check=${check?.exit ?? '-'} $${cost ?? '?'}\n`);
  fs.rmSync(project, { recursive: true, force: true });
  // A usage or rate limit means every further session would fail the same way and measure nothing: stop the run and
  // mark it invalid (trial 1 ran all 12 sessions into the plan's 5-hour limit).
  const said = `${result.result ?? ''} ${result.subtype ?? ''}`;
  if (result.is_error && /hit your .*limit|usage limit|rate limit|limit reached|overloaded/i.test(said)) {
    stoppedBy = said.trim().slice(0, 200);
    process.stdout.write(`STOPPED: ${stoppedBy}\n`);
    break run;
  }
}

// Summary per arm. "Loaded" counts only what Claude Code's own stream shows; nothing is inferred from the model's text.
const summary = arms.map((arm) => {
  const s = results.filter((x) => x.arm === arm);
  const relevant = s.filter((x) => (tasks.find((t) => t.id === x.task)?.needs.length ?? 0) > 0);
  const checked = s.filter((x) => x.check);
  // A load is Synaptome's when the loaded skill or capability is one the hook offered in that session.
  // A placed project skill is named syn-<capability name>; it counts as the capability it was placed from.
  const tail = (id: string) => id.split(/[.:]/).pop()!.toLowerCase().replace(/^syn-/, '');
  const offeredLoaded = (x: Session) => [...x.skillsLoaded, ...x.synaptomeFetched].some((l) => x.offered.some((o) => tail(o) === tail(l)));
  return { arm, sessions: s.length, sessionsWithOffers: s.filter((x) => x.offered.length).length, sessionsInlined: s.filter((x) => x.inlined?.length).length, markersMet: s.reduce((n, x) => n + Object.values(x.applied ?? {}).filter(Boolean).length, 0), markers: s.reduce((n, x) => n + Object.keys(x.applied ?? {}).length, 0), offeredLoaded: s.filter(offeredLoaded).length, anySkillLoaded: s.filter((x) => x.skillsLoaded.length).length, synaptomeFetched: s.filter((x) => x.synaptomeFetched.length).length, relevantSessions: relevant.length, relevantLoaded: relevant.filter((x) => x.skillsLoaded.length || x.synaptomeFetched.length).length, checksPassed: checked.filter((x) => x.check!.exit === 0).length, checks: checked.length, costUsd: Number(s.reduce((n, x) => n + (x.costUsd ?? 0), 0).toFixed(4)), medianMs: s.map((x) => x.ms).sort((a, b) => a - b)[Math.floor(s.length / 2)] ?? null };
});
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ plan, spent, valid: !stoppedBy, stoppedBy, summary }, null, 2));
process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\nresults: ${out}\n`);
