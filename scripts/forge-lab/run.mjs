/**
 * The Forge with real models, in throwaway containers: one agent writes the skill, a different model that never sees it
 * writes the held-out cases, and ordinary sessions answer every case with and without the skill. The verdict is the
 * Forge's own. Needs Docker; uses OpenCode's free models in ordinary sessions and stops when their quota ends.
 *
 * OpenCode only logs that the free quota ended and goes on waiting, so the log is read too and the run stops there.
 * --resume goes on later with the answers that are still missing.
 *
 *   node scripts/forge-lab/run.mjs --work <new folder> --gap "<text>" --name <skill-name> [--source <file.md>] [--out <report.json>]
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const work = path.resolve(opt('work'));
const resume = process.argv.includes('--resume');
if (fs.existsSync(work) !== resume) throw new Error(resume ? `${work} does not exist` : `${work} exists; name a new folder`);
const gap = opt('gap');
const name = opt('name');
const source = opt('source');
const writer = opt('writer', 'opencode/big-pickle');
const examiner = opt('examiner', 'opencode/deepseek-v4.1-flash-free');
const LIMIT = /usage limit reached|rate limit/i;
const home = path.join(work, 'home');
fs.mkdirSync(home, { recursive: true });
const env = { ...process.env, SYNAPTOME_CLAUDE_ROOT: path.join(work, 'claude'), SYNAPTOME_HOST_HOME: path.join(work, 'person') };
const syn = (...a) => {
  const r = spawnSync(process.execPath, [path.join(root, 'dist', 'synaptome.mjs'), '--home', home, '--json', ...a], { encoding: 'utf8', env });
  try { return JSON.parse(r.stdout); } catch { throw new Error(`synaptome ${a.join(' ')}: ${r.stdout}${r.stderr}`); }
};

/** One ordinary agent session in a folder of its own. Returns its last text. */
let count = 0;
let tokens = 0;
function session(dir, model, prompt) {
  count++;
  return new Promise((resolve, reject) => {
    const id = `synaptome-forge-${process.pid}-${count}`;
    const c = spawn('docker', ['run', '--rm', '--init', '--name', id, '--memory', '2g', '--cpus', '1.5', '-e', 'PROMPT', '-e', 'MODEL', '-v', `${dir}:/work`, '-w', '/work', 'synaptome-lab-opencode', 'bash', '-c', 'opencode run --format json --auto --print-logs --log-level ERROR -m "$MODEL" "$PROMPT"'], { env: { ...process.env, PROMPT: prompt, MODEL: model } });
    const limit = setTimeout(() => spawnSync('docker', ['kill', id]), 300_000);
    let out = '';
    let err = '';
    const watch = () => { if (LIMIT.test(err.slice(-3000) + out.slice(-3000))) spawnSync('docker', ['kill', id]); };
    c.stdout.on('data', (d) => ((out += d), watch()));
    c.stderr.on('data', (d) => ((err += d), watch()));
    c.on('close', () => {
      clearTimeout(limit);
      const ev = out.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      for (const e of ev) if (e.type === 'step_finish') tokens += e.part?.tokens?.total ?? 0;
      const failed = ev.find((e) => e.type === 'error');
      const text = ev.filter((e) => e.type === 'text').map((e) => e.part?.text ?? '').join('\n').trim();
      if (LIMIT.test(err) || LIMIT.test(out)) return reject(new Error('the free quota of this model has ended; go on later with --resume'));
      if (failed || !ev.length) return reject(new Error(`session failed: ${JSON.stringify(failed?.error ?? err.slice(-300)).slice(0, 400)}`));
      resolve(text);
    });
  });
}
const FORMAT = 'Each case is {"id": "short-id", "prompt": "a complete, realistic request with all facts it needs", "must": ["JavaScript regular expressions that a correct answer matches"], "mustNot": ["regular expressions that a correct answer never matches"]}. Expressions are tested case-insensitively against the whole answer. Test what matters, not exact wording, and make each expression one that a correct answer cannot fail.';
const given = source ? fs.readFileSync(path.resolve(source), 'utf8') : null;
const folder = (n) => { const d = path.join(work, n); fs.mkdirSync(d, { recursive: true }); if (given) fs.writeFileSync(path.join(d, 'SOURCE.md'), given); return d; };
const about = given ? ' SOURCE.md holds the rules the team follows.' : '';
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

let c = resume ? syn('forge', 'list')[0] : null;
if (!resume) {
  c = syn('forge', 'new', gap, '--name', name, '--author', writer);
  const ws = c.path;
  const a = folder('writer');
  fs.copyFileSync(path.join(ws, 'BRIEF.md'), path.join(a, 'BRIEF.md'));
  await session(a, writer, `Read BRIEF.md and do what it asks.${about} Write SKILL.md (front matter with name "${name}", a description of what it does and "Use when ...", and license: MIT; then at least four sections and 900 characters, self-contained: a reader has only this file, so it states every rule; one section says when not to use it), activation.json {"positive": [4 task prompts it should be used for], "negative": [4 it should not]} and cases.json, a JSON array of 3 cases. ${FORMAT} Write only these three files in the current folder.`);
  const b = folder('examiner');
  await session(b, examiner, `You write an exam for someone who does this task: "${gap}".${about} Write heldout.json in the current folder: a JSON array of 6 different cases. ${FORMAT}`);
  fs.copyFileSync(path.join(a, 'SKILL.md'), path.join(ws, 'SKILL.md'));
  fs.mkdirSync(path.join(ws, 'evals'), { recursive: true });
  for (const [d, f] of [[a, 'activation.json'], [a, 'cases.json'], [b, 'heldout.json']]) { readJson(path.join(d, f)); fs.copyFileSync(path.join(d, f), path.join(ws, 'evals', f)); }

  const checked = syn('forge', 'check', c.id);
  console.log('check:', JSON.stringify({ lint: checked.record.lint, security: checked.record.audit?.tier ?? null, activation: checked.record.activation ?? null }).slice(0, 900));
}
const answers = path.join(work, 'answers');
if (!resume) syn('forge', 'export-evals', c.id, answers);
const jobs = fs.readdirSync(path.join(answers, 'prompts')).flatMap((v) => fs.readdirSync(path.join(answers, 'prompts', v)).map((f) => ({ v, f }))).filter((j) => !fs.existsSync(path.join(answers, j.v, j.f)));
await Promise.all([0, 1].map(async () => {
  for (let j; (j = jobs.shift()); ) {
    const d = path.join(work, 'sessions', `${j.v}-${j.f.replace(/\.md$/, '')}`);
    fs.mkdirSync(d, { recursive: true });
    const text = await session(d, writer, `${fs.readFileSync(path.join(answers, 'prompts', j.v, j.f), 'utf8')}\nGive the finished text as your answer in the chat. Do not write files.`);
    fs.writeFileSync(path.join(answers, j.v, j.f), text);
  }
}));
syn('forge', 'eval', c.id, '--from', answers, '--produced-by', `opencode:${writer}`);
const d = syn('forge', 'decide', c.id);
const report = { gap, name, writer, examiner, source: source ? path.basename(source) : null, sessions: count, resumed: resume, tokens, state: d.state, decision: d.record?.decision ?? d.decision, splits: d.record?.baseline?.splits, activation: d.record?.activation, lint: d.record?.lint };
if (opt('out')) fs.writeFileSync(path.resolve(opt('out')), `${JSON.stringify(report, null, 1)}\n`);
console.log(JSON.stringify({ state: report.state, decision: report.decision, sessions: count, tokens }, null, 1));
