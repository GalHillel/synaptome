import fs from 'node:fs';
import { expect, it } from 'vitest';
import { claudeCliProvider } from '../src/index';

it('two calls at the same time keep their own instructions', async () => {
  const seen: Record<string, string> = {};
  const exec = async (_bin: string, args: string[], prompt: string) => {
    await new Promise((done) => setTimeout(done, prompt === 'first' ? 30 : 5));
    const file = args[args.indexOf('--append-system-prompt-file') + 1].replace(/^"|"$/g, '');
    seen[prompt] = fs.readFileSync(file, 'utf8');
    return { code: 0, stdout: JSON.stringify({ result: 'ok' }), stderr: '', timedOut: false };
  };
  const provider = claudeCliProvider({ exec: exec as any });
  await Promise.all(['first', 'second'].map((prompt) => provider.complete({ prompt, system: `rules of the ${prompt}` })));
  expect(seen).toEqual({ first: 'rules of the first', second: 'rules of the second' });
});
