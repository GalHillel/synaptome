import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { action, reportError, table } from '../src/ctx';
import { buildProgram } from '../src/main';

let sys: ReturnType<typeof tempSystem>;
let out: string;
let err: string;
beforeEach(() => {
  sys = tempSystem();
  out = '';
  err = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => ((out += text), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => ((err += text), true));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  sys.dispose();
});

const hostile = 'notes\x1b[2J\x1b]0;x\x07\x9b31m';
const UNSAFE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

async function run(...flags: string[]) {
  const program = new Command().option('--home <dir>').option('--json');
  program.command('show').action(action((ctx) => ctx.out({ name: hostile }, () => `name: ${hostile}`)));
  await program.parseAsync(['--home', sys.home, ...flags, 'show'], { from: 'user' });
}

describe('what the command line prints', () => {
  it('carries no control sequence from a name that came from outside', async () => {
    await run();
    expect(out).toContain('name: notes');
    expect(out).not.toMatch(UNSAFE);
  });

  it('is the exact value in JSON, still without a raw control character', async () => {
    await run('--json');
    expect(out).not.toMatch(UNSAFE);
    expect(JSON.parse(out)).toEqual({ name: hostile });
  });

  it('is safe in an error message too', () => {
    reportError(new Error(hostile), false);
    expect(err).toContain('error: notes');
    expect(err).not.toMatch(UNSAFE);
  });

  it('is safe in the progress of a running workflow', async () => {
    fs.mkdirSync(path.join(sys.home, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(sys.home, 'workflows', 'w.json'), JSON.stringify({ id: 'w.test', version: '1', title: hostile, description: 'd', inputs: {}, permissions: [], steps: [{ id: 'one', title: 'T', kind: 'noop', with: { value: 1 } }] }));
    await buildProgram().parseAsync(['node', 'synaptome', '--home', sys.home, 'workflow', 'run', 'w.test']);
    expect(err).toContain('started (notes');
    expect(err + out).not.toMatch(UNSAFE);
  });

  it('keeps one row of a table on one line', () => {
    expect(table([{ name: 'a\nb\tc' }], [{ key: 'name' }]).split('\n')).toHaveLength(3);
  });
});
