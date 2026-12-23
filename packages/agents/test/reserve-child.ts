import { openSystem } from '@synaptome/core';
import { BudgetRefused, reserve } from '@synaptome/workflow';

const [home, runId, tokens, startAt] = process.argv.slice(2);
const sys = openSystem(home);
while (Date.now() < Number(startAt)) {
}
try {
  reserve(sys, runId, `child-${process.pid}`, { tokens: Number(tokens), usd: null });
  process.stdout.write('ok');
} catch (e) {
  process.stdout.write(e instanceof BudgetRefused ? 'refused' : `error ${(e as Error).message}`);
} finally {
  sys.close();
}
