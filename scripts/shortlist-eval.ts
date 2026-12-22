/** Recall of the near-match list on the task sets, against a copy of a real registry: does the model at least see a fitting capability? Reads only. */
import fs from 'node:fs';
import { openSystem } from '@synaptome/core';
import { defaultStrategy, nearMatches } from '@synaptome/router';

const [home, ...sets] = process.argv.slice(2);
const sys = openSystem(home);
const st = defaultStrategy(sys);
const rule = JSON.parse(fs.readFileSync('tests/host/tasks/domain-label-rule.json', 'utf8')).rule;
const hard = JSON.parse(fs.readFileSync('tests/host/tasks/hard/routing-labels.json', 'utf8')).labels;
for (const set of sets) {
  const tasks = JSON.parse(fs.readFileSync(`tests/host/tasks/${set}/tasks.json`, 'utf8'));
  let relevant = 0, first = 0, any = 0, shown = 0, plainShown = 0, plain = 0, ms = 0;
  for (const t of tasks) {
    const ok: string[] = (set === 'hard' ? hard[t.id] : rule[t.domain]) ?? [];
    const sel = st.route(t.prompt, {}).selected.map((s) => s.name);
    const t0 = performance.now();
    const near = nearMatches(sys, t.prompt, { exclude: st.route(t.prompt, {}).selected.map((s) => s.capabilityId) });
    ms += performance.now() - t0;
    if (!ok.length) { plain++; if (near.length) plainShown++; continue; }
    relevant++;
    if (ok.includes(sel[0])) first++;
    const seen = [...sel, ...near.map((n) => n.name)].some((n) => ok.includes(n));
    if (seen) any++;
    shown += near.length;
    if (process.env.V) console.log(seen ? 'seen ' : 'MISS ', t.id.padEnd(28), (sel.join(',') || '-').padEnd(40), near.map((n) => (ok.includes(n.name) ? '*' : '') + n.name).join(' '));
  }
  console.log(`${set}: router alone right first ${first}/${relevant}; a fitting capability is in what the model sees ${any}/${relevant}; ${(shown / relevant).toFixed(1)} near matches per task; plain tasks that get a list ${plainShown}/${plain}; ${(ms / tasks.length).toFixed(0)} ms incl. routing`);
}
sys.close();
