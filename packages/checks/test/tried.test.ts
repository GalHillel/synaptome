import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { besideNewCode } from '../src/index';

const RUN_IT = '[Synaptome] Nothing has run this code yet. Before you finish, run it once on an example from the request and compare what it does with what was asked.';
let project: string;
let sent: Record<string, string>;
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-tried-'));
  sent = {};
});
afterEach(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 }));

const put = (name: string, text = '1\n') => {
  fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  fs.writeFileSync(path.join(project, name), text);
};
const call = (tool: string, input: unknown) => {
  const found = besideNewCode(project, { tool, input, exit: undefined }, sent);
  sent = { ...sent, ...found?.sent };
  return found?.text ?? null;
};
const wrote = (name: string) => {
  put(name);
  return call('write', { filePath: path.join(project, name) });
};

describe('code that nothing has run', () => {
  it('is said once in a session, in one short line', () => {
    expect(wrote('tree.js')).toBe(RUN_IT);
    expect(RUN_IT.length).toBeLessThanOrEqual(200);
    expect(wrote('tree.js')).toBeNull();
    expect(wrote('src/other.py')).toBeNull();
  });

  it.each(['a.mjs', 'a.ts', 'a.py', 'a.sh', 'a.rb', 'a.php', 'a.go', 'src/deep/a.cjs'])('is said for %s', (name) => expect(wrote(name)).toBe(RUN_IT));

  it.each(['README.md', 'answer.json', 'data.csv', 'style.css', 'page.html', 'vite.config.js', 'types.d.ts', 'synaptome-job.mjs'])('is not said for %s, and the next code still gets it', (name) => {
    expect(wrote(name)).toBeNull();
    expect(wrote('a.js')).toBe(RUN_IT);
  });

  it('is left to the check of the project when there is one', () => {
    put('package.json', JSON.stringify({ scripts: { test: 'node --test' } }));
    expect(wrote('a.js')).toBeNull();
  });

  it('is said for a file in a patch, but not for one that was deleted or is outside the project', () => {
    expect(call('apply_patch', { patchText: '*** Delete File: gone.js' })).toBeNull();
    expect(call('write', { filePath: path.join(os.tmpdir(), 'elsewhere.js') })).toBeNull();
    put('new.py');
    expect(call('apply_patch', { patchText: '*** Update File: README.md\n*** Add File: new.py' })).toBe(RUN_IT);
  });

  it('is not said after a command or a read', () => {
    put('a.js');
    expect(call('bash', { command: 'node a.js' })).toBeNull();
    expect(call('read', { filePath: path.join(project, 'a.js') })).toBeNull();
  });
});
