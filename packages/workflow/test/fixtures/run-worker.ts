import { openSystem } from '@synaptome/core';
import { type ApiLike, apiCallRunner, noopRunner, runWorkflow } from '../../src/index';

const [home, runId] = process.argv.slice(2);
const sys = openSystem(home);
const api: ApiLike = {
  commands: { 'forge.check': { kind: 'action', title: 'side effect' } },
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
