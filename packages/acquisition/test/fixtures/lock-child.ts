import { openSystem } from '@synaptome/core';
import { withHostLock } from '../../src/index';
import { waitForStart } from './start-together';

const [mode, home, target, startFile, holdMs] = process.argv.slice(2);
const sys = openSystem(home);
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (mode === 'hold-forever') {
  withHostLock(sys, target, () => {
    process.stdout.write('held\n');
    for (;;) sleep(1000);
  });
} else {
  waitForStart(startFile);
  try {
    withHostLock(sys, target, () => sleep(Number(holdMs)), 30_000);
    process.stdout.write('done');
  } catch (e) {
    process.stdout.write(`error ${(e as Error).message}`);
  }
  sys.close();
}
