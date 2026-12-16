/**
 * Independent check of a task set with hidden acceptance tests (plan NG, M2 validation): for every task, the hidden
 * check must FAIL on the starter files alone and PASS on the starter files plus the task's reference solution. A task
 * that fails either is unfit (its check is either trivial or wrong) and is reported, never silently dropped.
 *
 *   npx tsx scripts/verify-hard-tasks.ts [--tasks tests/host/tasks/hard/tasks.json] [--only id1,id2]
 *
 * Runs only local commands in disposable folders under the OS temp directory; no model calls, nothing spent.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const tasksFile = path.resolve(val('--tasks', 'tests/host/tasks/hard/tasks.json')!);
const refRoot = path.join(path.dirname(tasksFile), 'reference');
const only = val('--only')?.split(',');
const tasks: any[] = JSON.parse(fs.readFileSync(tasksFile, 'utf8')).filter((t: any) => !only || only.includes(t.id));

function copyTree(from: string, to: string) {
  if (!fs.existsSync(from)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name);
    const d = path.join(to, e.name);
    if (e.isDirectory()) n += copyTree(s, d);
    else fs.mkdirSync(path.dirname(d), { recursive: true }), fs.copyFileSync(s, d), n++;
  }
  return n;
}
function prepare(t: any, withReference: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `synaptome-hard-${t.id}-`));
  for (const [f, c] of Object.entries<string>(t.files ?? {})) fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), c);
  const refFiles = withReference ? copyTree(path.join(refRoot, t.id), dir) : 0;
  for (const [f, c] of Object.entries<string>(t.hiddenFiles ?? {})) fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), c);
  return { dir, refFiles };
}
function run(t: any, dir: string) {
  const r = spawnSync(t.check, { cwd: dir, shell: true, encoding: 'utf8', timeout: 180_000 });
  return { exit: r.status, tail: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | ').slice(0, 200) };
}

const rows: { id: string; domain: string; starter: number | null; reference: number | null; refFiles: number; ok: boolean; note: string }[] = [];
for (const t of tasks) {
  const problems: string[] = [];
  if (!t.check) problems.push('no check command');
  if (!Object.keys(t.hiddenFiles ?? {}).length) problems.push('no hidden files');
  if (Object.keys(t.hiddenFiles ?? {}).some((f) => Object.keys(t.files ?? {}).includes(f))) problems.push('a hidden file is also a starter file');
  if (/\.check\b/.test(t.prompt)) problems.push('prompt mentions the hidden check folder');
  const a = prepare(t, false);
  const s = run(t, a.dir);
  const b = prepare(t, true);
  const r = run(t, b.dir);
  if (!b.refFiles) problems.push('no reference solution files');
  if (s.exit === 0) problems.push('starter passes the check (check is trivial)');
  if (r.exit !== 0) problems.push(`reference fails: ${r.tail}`);
  for (const d of [a.dir, b.dir]) fs.rmSync(d, { recursive: true, force: true });
  rows.push({ id: t.id, domain: t.domain ?? '', starter: s.exit, reference: r.exit, refFiles: b.refFiles, ok: !problems.length, note: problems.join('; ') });
}
for (const r of rows) process.stdout.write(`${r.ok ? 'OK  ' : 'FAIL'} ${r.id.padEnd(32)} ${r.domain.padEnd(22)} starter=${r.starter} reference=${r.reference}${r.note ? `  ${r.note}` : ''}\n`);
const bad = rows.filter((r) => !r.ok).length;
process.stdout.write(`\n${rows.length - bad}/${rows.length} tasks fit (starter fails, reference passes)\n`);
process.exit(bad ? 1 : 0);
