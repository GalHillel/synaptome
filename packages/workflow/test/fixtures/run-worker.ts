// Executes one workflow run in its own OS process, so a test can kill it mid-step and resume the run elsewhere.
// Usage: node --import tsx run-worker.ts <home> <runId>
import { openSystem } from '@synaptome/core';
import { type ApiLike, apiCallRunner, noopRunner, runWorkflow } from '../../src/index';

const [home, runId] = process.argv.slice(2);
const sys = openSystem(home);
// An action with a visible side effect (a row in effect_log) that then takes `sleepMs` to finish: killed while it
// runs, the effect has happened but the step never recorded it (plan NG M11).
const api: ApiLike = {
  commands: { 'test.effect': { kind: 'action', title: 'side effect' } },
  async call(_name, args: any) {
    sys.db.raw.exec('CREATE TABLE IF NOT EXISTS effect_log (at TEXT NOT NULL)');
    sys.db.run('INSERT INTO effect_log (at) VALUES (?)', new Date().toISOString());
    if (args?.sleepMs) await new Promise((r) => setTimeout(r, Number(args.sleepMs)));
    return { done: true };
  },
};
const r = await runWorkflow(sys, runId, { runners: { noop: noopRunner, 'api-call': apiCallRunner(api) } });
process.stdout.write(JSON.stringify(r));
sys.close();
