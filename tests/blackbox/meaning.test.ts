import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { writeSmallEncoder } from '../../packages/language/test/small-encoder';
import { fakeClaudeRoot, syn, tempDir } from './harness';

it('the first question starts the process that ranks by meaning, later ones use it, and purging history ends it', async () => {
  const home = path.join(tempDir('meaning'), 'home');
  const claudeRoot = fakeClaudeRoot([{ name: 'bills', description: 'Prepare an invoice for a customer' }, { name: 'album', description: 'Sort pictures of a family' }]);
  const encoder = writeSmallEncoder(path.join(tempDir('encoder'), 'small'), ['invoice', 'pictures', 'factura']);
  const env = { SYNAPTOME_RANKER: 'on', SYNAPTOME_ENCODER: encoder };
  const ask = () => syn(home, ['--json', 'route', 'Please prepare the invoice of this month for our customer'], { env, claudeRoot });
  expect(syn(home, ['inventory'], { claudeRoot }).code).toBe(0);
  let last = ask();
  expect(last.json.near).toBeUndefined();
  for (let i = 0; i < 60 && !last.json?.near; i++) {
    await sleep(500);
    last = ask();
  }
  expect(last.json.near).toBeDefined();
  const note = path.join(home, 'ranker.json');
  const { pid } = JSON.parse((await import('node:fs')).readFileSync(note, 'utf8'));
  expect(() => process.kill(pid, 0)).not.toThrow();
  expect(syn(home, ['privacy', 'purge', '--routing', '--yes'], { claudeRoot }).code).toBe(0);
  expect(() => process.kill(pid, 0)).toThrow();
});
