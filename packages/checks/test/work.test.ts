import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { besideWork } from '../src/index';
import { runCheck } from '../src/run';

let project: string;
let sent: Record<string, string>;
let mayRun: boolean;
const put = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  fs.writeFileSync(path.join(project, name), text);
};
const checkIs = (body: string) => put('a.test.js', `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\ntest('counts', () => { ${body} });\n`);
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-work-'));
  sent = { other: 'kept' };
  mayRun = true;
  put('package.json', '{"type":"module","scripts":{"test":"node --test"}}');
  put('count.txt', '3');
  checkIs("assert.equal(fs.readFileSync('count.txt', 'utf8'), '2');");
});
afterEach(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 }));

async function use(tool: string, input: object, exit?: number): Promise<string | null> {
  const said = await besideWork(project, { tool, input, exit }, sent, mayRun);
  if (said) sent = said.sent;
  return said?.text ?? null;
}
const edit = (filePath = 'src/a.js') => use('edit', { filePath });
const run = (command: string, exit = 1, more = {}) => use('bash', { command, ...more }, exit);

describe('after an edit', () => {
  it('names the check of the project once, while the agent has not used it', async () => {
    expect([await edit(), await edit()]).toEqual(['Check your changes with: npm test', null]);
    expect(sent.other).toBe('kept');
  });

  it('runs the check that the agent used, and says why it fails, only once in full', async () => {
    expect(await run('npm test')).toBeNull();
    expect(await edit()).toMatch(/^\[Synaptome ran the check\] `npm test` fails after this change:\n✖ counts\n[^]*'3' !== '2'/);
    expect(await edit()).toBe('[Synaptome ran the check] `npm test` still fails in the same way.');
    put('count.txt', '2');
    expect(await edit()).toBe('[Synaptome ran the check] `npm test` passes after this change, so it need not run again.');
  });

  it('never runs a check for an agent that keeps its commands in a sandbox', async () => {
    mayRun = false;
    expect(await edit()).toBe('Check your changes with: npm test');
    await run('npm test');
    expect(await edit()).toBeNull();
  });

  it('adds nothing for a document, a tool that reads, or a project without a check', async () => {
    await run('npm test');
    expect([await edit('README.md'), await edit('docs/LICENSE-MIT'), await use('read', { filePath: 'a.js' })]).toEqual([null, null, null]);
    sent = {};
    fs.rmSync(path.join(project, 'package.json'));
    expect(await edit()).toBeNull();
  });

  it('knows the files of a patch', async () => {
    await run('npm test');
    expect(await use('apply_patch', { patchText: '*** Begin Patch\n*** Update File: notes.md\n*** End Patch' })).toBeNull();
    expect(await use('apply_patch', { patchText: '*** Begin Patch\n*** Update File: notes.md\n*** Add File: src/b.js\n*** End Patch' })).toContain('fails after this change');
  });

  it('never repeats a command that is more than a check, that has no result, or that ran elsewhere', async () => {
    for (const [command, exit, more] of [['npm publish && npm test', 0, {}], ['npm test', null, {}], ['npm test', 127, {}], ['npm test', 0, { workdir: '..' }], ['ls', 0, {}]] as const) {
      await use('bash', { command, ...more }, exit as number);
      expect(Object.keys(sent), command).toEqual(['other']);
    }
  });

  it('runs the check in the folder where the agent ran it', async () => {
    put('part/package.json', '{"scripts":{"test":"node -e \\"process.exit(require(\'path\').basename(process.cwd()) === \'part\' ? 0 : 4)\\""}}');
    await run('npm test', 0, { workdir: 'part' });
    expect(await edit()).toContain('passes');
  });

  it('stops for the session when the check changes a file of the project', async () => {
    checkIs("fs.writeFileSync('count.txt', String(Date.now()));");
    await run('npm test', 0);
    expect(await edit()).toBeNull();
    checkIs('');
    expect(await edit()).toBeNull();
  });

  it('stops after six runs', async () => {
    put('package.json', '{"scripts":{"test":"node -e 0"}}');
    await run('npm test', 0);
    const said = [];
    for (let i = 0; i < 8; i++) said.push(await edit());
    expect(said.filter(Boolean)).toHaveLength(6);
  });
});

describe('a check that runs', () => {
  it('ends with its programs when it takes too long', async () => {
    put('wait.mjs', "import fs from 'node:fs'; fs.writeFileSync('started', String(process.pid)); setInterval(() => {}, 1000);");
    const running = runCheck('node wait.mjs', project, 3000);
    expect(await running).toMatchObject({ exit: null });
    const pid = Number(fs.readFileSync(path.join(project, 'started'), 'utf8'));
    await expect.poll(() => { try { return process.kill(pid, 0); } catch { return false; } }, { timeout: 5000 }).toBe(false);
  });

  it('gives the exit code and both outputs, and no code for a program that is not there', async () => {
    expect(await runCheck('node -e "console.log(1); console.error(2); process.exit(3)"', project, 10_000)).toEqual({ exit: 3, text: expect.stringMatching(/^(?:1\s+2|2\s+1)\s*$/) });
    expect((await runCheck('no-such-program-here', project, 10_000)).exit).not.toBe(0);
  });
});
