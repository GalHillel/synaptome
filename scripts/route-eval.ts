/**
 * Routing evaluation on a task set with hidden checks, plus the 24 baseline host tasks, against a Synaptome home (use a
 * copy of a real registry). Reads only; records no decisions. Prints, per task, RIGHT (top pick acceptable), WRONG (top
 * pick not acceptable) or NONE, marking each unacceptable selection with '!'; then the baseline selections, for diffing
 * before and after a router change.
 *
 *   npx tsx scripts/route-eval.ts <home>                                    (hard set, its development labels)
 *   npx tsx scripts/route-eval.ts <home> --tasks tests/host/tasks/sealed/tasks.json --by-domain
 *
 * --by-domain labels the tasks with the pre-registered rule in tests/host/tasks/domain-label-rule.json instead of a
 * per-task labels file; tasks of domain "plain" accept nothing, so any selection there is a false activation.
 * --gate applies the similarity gate (D-039) exactly as the prompt hook does; the home must have it enabled.
 */
import fs from 'node:fs';
import { openSystem } from '@synaptome/core';
import { defaultStrategy } from '@synaptome/router';

if (!process.argv[2]) throw new Error('usage: npx tsx scripts/route-eval.ts <home> [--tasks <file> --by-domain]');
const argv = process.argv.slice(3);
const tasksFile = argv.includes('--tasks') ? argv[argv.indexOf('--tasks') + 1] : 'tests/host/tasks/hard/tasks.json';
const taskList: any[] = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
const labels: Record<string, string[]> = argv.includes('--by-domain')
  ? Object.fromEntries(taskList.map((t) => [t.id, JSON.parse(fs.readFileSync('tests/host/tasks/domain-label-rule.json', 'utf8')).rule[t.domain] ?? []]))
  : JSON.parse(fs.readFileSync('tests/host/tasks/hard/routing-labels.json', 'utf8')).labels;

const sys = openSystem(process.argv[2]);
const st = defaultStrategy(sys);
const useGate = argv.includes('--gate');
const { gateFor } = await import('../apps/cli/src/semantic');
const routeOf = async (prompt: string) => {
  const d = st.route(prompt, {});
  if (!useGate || !d.selected.length) return d;
  const g = await gateFor(sys, prompt);
  return g ? g.filter(d) : d;
};
let right = 0, none = 0, wrongTop = 0, wrongAny = 0, n = 0, plain = 0, plainActivated = 0;
for (const t of taskList) {
  const ok: string[] = labels[t.id] ?? [];
  const sel = (await routeOf(t.prompt)).selected as any[];
  n++;
  if (t.domain === 'plain') {
    plain++;
    if (sel.length) plainActivated++;
  }
  const wrong = sel.filter((s) => !ok.includes(s.name));
  if (!sel.length) none++;
  else if (ok.includes(sel[0].name)) right++;
  else wrongTop++;
  if (wrong.length) wrongAny++;
  console.log(`${!sel.length ? 'NONE ' : ok.includes(sel[0].name) ? 'RIGHT' : 'WRONG'} ${t.id.padEnd(30)} ${(t.domain ?? '').padEnd(15)} ${sel.map((s) => `${ok.includes(s.name) ? '' : '!'}${s.name}:${s.confidence}`).join('  ')}`);
}
console.log(`\n${tasksFile}: top right ${right}/${n}, none ${none}, top wrong ${wrongTop}; tasks with any wrong selection ${wrongAny}${plain ? `; plain tasks with any selection ${plainActivated}/${plain}` : ''}`);
console.log('\nbaseline:');
for (const t of JSON.parse(fs.readFileSync('tests/host/tasks/baseline.json', 'utf8'))) {
  const sel = (await routeOf(t.prompt)).selected as any[];
  console.log(`  ${t.id.padEnd(16)} ${sel.map((s) => `${s.name}:${s.confidence}`).join('  ') || '-'}`);
}
sys.close();
