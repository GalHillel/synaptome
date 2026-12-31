import fs from 'node:fs';
import { createInterface } from 'node:readline';

type Answer = (event: string, payload: unknown) => Promise<string | null>;

const LONGEST_LAST_MS = 3000;

const say = (message: object) => void process.stdout.write(`${JSON.stringify(message)}\n`);

function stampOf(program: string): string {
  const { size, mtimeMs, ctimeMs, ino } = fs.statSync(program);
  return [size, mtimeMs, ctimeMs, ino].join(' ');
}

const loadAll = () => Promise.all([import('./hook-state'), import('./ranker-client'), import('./hook-line'), import('./hook-route'), import('./hook-code')]);

export async function stay(answer: Answer): Promise<void> {
  const program = process.argv[1];
  const asStarted = stampOf(program);
  process.stdout.on('error', () => process.exit(0));
  await loadAll();
  say({ ready: true });
  let last = Promise.resolve();
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, event, input } = JSON.parse(line);
    last = last.then(async () => {
      if (stampOf(program) !== asStarted) process.exit(0);
      say({ id, output: await answer(event, input) });
    });
    last.catch(() => process.exit(1));
  }
  setTimeout(() => process.exit(0), LONGEST_LAST_MS);
  await last;
  process.exit(0);
}
