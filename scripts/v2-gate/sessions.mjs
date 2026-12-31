import fs from 'node:fs';
import path from 'node:path';
import { LOOKS, analyse } from '../proof/analyse.ts';
import { sessionFolder } from '../proof/folders.ts';

const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
const percent = (share) => `${(100 * share).toFixed(1)}%`;
const interval = ({ value, low, high }) => `${percent(value)} (${percent(low)} to ${percent(high)})`;

function spentIn(requests) {
  const calls = lines(path.join(requests, 'turns.jsonl')).filter((r) => r.protocol && !r.blocked);
  const counted = JSON.parse(fs.readFileSync(path.join(requests, 'counted.json'), 'utf8'));
  const used = calls.filter((r) => !(r.status >= 400 && r.status < 500)).map((r) => r.use ?? counted[r.n]);
  return { turns: used.filter(Boolean).length, total: used.reduce((n, use) => n + (use ? use.input + use.output : 0), 0), silent: used.filter((use) => !use).length };
}

export function readSessions(folder, packageSha, { crowd, ...settings }) {
  const problems = [];
  const sessions = [];
  const jobs = fs.existsSync(folder) ? fs.readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : [];
  if (!jobs.length) return { sessions, problems: ['no session was recorded'] };
  for (const job of jobs) {
    const about = path.join(folder, job, 'about.json');
    const list = path.join(folder, job, 'sessions.jsonl');
    if (!fs.existsSync(about) || !fs.existsSync(list)) {
      problems.push(`${job}: it does not say what ran, or has no sessions`);
      continue;
    }
    const ran = JSON.parse(fs.readFileSync(about, 'utf8'));
    const other = Object.keys(settings).filter((key) => ran[key] !== settings[key]);
    if (other.length) problems.push(`${job}: other settings than the frozen ones: ${other.join(', ')}`);
    if (ran.changed) problems.push(`${job}: it tried single settings and is no proof: ${ran.changed.join(', ')}`);
    for (const s of lines(list)) {
      const name = `${job}, ${s.task}`;
      if (s.synaptome && ran.package !== packageSha) problems.push(`${name}: another package`);
      if (s.environment === 'crowded' && ran.crowd !== crowd) problems.push(`${name}: other skills than the chosen ones`);
      const requests = path.join(folder, job, sessionFolder(s.task, ran.arm, ran.round ?? s.round), 'requests');
      if (!fs.existsSync(path.join(requests, 'turns.jsonl'))) {
        if (s.total || !s.synaptome) problems.push(`${name}: its requests are missing`);
      } else if (!s.unmetered) {
        const spent = spentIn(requests);
        if (spent.total !== s.total || spent.turns !== s.turns || spent.silent) problems.push(`${name}: the requests add up to ${spent.total} tokens in ${spent.turns} turns, not to ${s.total} in ${s.turns}`);
      }
      sessions.push(s);
    }
  }
  return { sessions, problems };
}

const isSet = (loss) => typeof loss === 'number' && loss >= 0 && loss < 1;
const notWorse = (r, loss) => r.solved.low >= -loss && r.turns >= 0 && r.seconds >= 0 && !r.types.some((t) => t.harmed);

export function proven({ sessions, problems }, plan, changed) {
  const fail = (detail) => ({ G1: { ok: false, detail }, G2: { ok: false, detail } });
  if (changed.length) return fail(`changed after it was frozen: ${changed.join(', ')}`);
  if (problems.length) return fail(`${problems.length} problems in the evidence:\n${problems.slice(0, 20).join('\n')}`);
  const counted = sessions.filter((s) => !plan.simple.includes(s.task));
  const look = Math.max(0, ...counted.filter((s) => plan.mixed.some((t) => t.task === s.task)).map((s) => s.round));
  if (look < 1 || look > LOOKS) return fail(`round ${look} is not one of 1 to ${LOOKS}`);
  let result;
  try {
    result = analyse(counted, { mixed: plan.mixed, look, routine: plan.routine });
  } catch (e) {
    return fail(e.message);
  }
  const both = [...result.mixed.map((r) => ['mixed', r]), ...result.routine.map((r) => ['routine', r])];
  return {
    G1: { ok: result.G1, detail: both.map(([kind, r]) => `${kind}, ${r.environment}: ${interval(r.saving)}${kind === 'routine' ? ', computed' : `, measured after round ${look}`}`).join('\n') },
    G2: {
      ok: isSet(plan.allowedLoss) && result.mixed.every((r) => notWorse(r, plan.allowedLoss)) && result.routine.every((r) => r.qualityPasses),
      detail: [
        isSet(plan.allowedLoss) ? `at most ${percent(plan.allowedLoss)} fewer may be solved` : 'the largest loss of quality that is allowed was not set before the proof',
        ...result.mixed.map((r) => `mixed, ${r.environment}: solved ${percent(r.rates.plain)} to ${percent(r.rates.with)}, difference ${interval(r.solved)}${r.solved.low > 0 ? ', proven better' : ''}, turns saved ${percent(r.turns)}, time saved ${percent(r.seconds)}${r.types.filter((t) => t.harmed).map((t) => `, harmed: ${t.type}`).join('')}`),
        ...result.routine.map((r) => `routine, ${r.environment}: ${r.qualityPasses ? 'not worse' : 'worse'}`),
      ].join('\n'),
    },
  };
}
