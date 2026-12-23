import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { addEvalCases, claudeCliProvider, gradeOutput, listEvalCases, removeEvalCase, runProcess } from '../src/index';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function script(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-eval-'));
  made.push(dir);
  const file = path.join(dir, 'program.cjs');
  fs.writeFileSync(file, body);
  return file;
}
const answer = { code: 0, stdout: JSON.stringify({ result: 'ok', is_error: false }), stderr: '', timedOut: false };

describe('grading', () => {
  it('word boundaries work in every script, so a forbidden word is seen', () => {
    expect(gradeOutput({ id: 'a', prompt: '', must: ['\\bשלום\\b'] }, 'אמרתי שלום לכולם').passed).toBe(true);
    expect(gradeOutput({ id: 'b', prompt: '', must: ['ok'], mustNot: ['\\bסיסמה\\b'] }, 'ok, סיסמה היא').passed).toBe(false);
    expect(gradeOutput({ id: 'c', prompt: '', must: ['^[\\w-]+$'] }, 'привет').passed).toBe(true);
    expect(gradeOutput({ id: 'd', prompt: '', must: ['\\bcat\\b'] }, 'concatenate').passed).toBe(false);
    expect(gradeOutput({ id: 'e', prompt: '', must: ['a\\-b'] }, 'a-b').passed).toBe(true);
  });

  it('a pattern that never finishes fails its case by name and does not stop the run', () => {
    const slow = '^(\\w+\\s?)*$';
    const text = `${'word '.repeat(12)}and some more words here!`;
    const started = Date.now();
    const r = gradeOutput({ id: 'a', prompt: '', must: [slow, 'words'] }, text);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(r.passed).toBe(false);
    expect(r.detail).toContain(slow);
    expect(r.detail).toMatch(/stopped after/);
  });
});

it('a case can be added after another one was removed', () => {
  const sys = tempSystem();
  try {
    const add = (prompt: string) => addEvalCases(sys, 's', [{ kind: 'behaviour', prompt, must: ['x'] }], { split: 'train', author: 'me' });
    for (const p of ['one', 'two', 'three']) add(p);
    removeEvalCase(sys, 's', listEvalCases(sys, 's').find((c) => c.prompt === 'one')!.id);
    expect(add('four').added).toBe(1);
    expect(new Set(listEvalCases(sys, 's').map((c) => c.id)).size).toBe(3);
  } finally {
    sys.dispose();
  }
});

describe('model processes', () => {
  it('letters that arrive in two pieces are read whole', async () => {
    const file = script("const b = Buffer.from('שלום'); process.stdout.write(b.subarray(0, 3)); setTimeout(() => process.stdout.write(b.subarray(3)), 200);");
    expect((await runProcess('node', [file], null, 20_000)).stdout).toBe('שלום');
  }, 30_000);

  it('a program that ends before it reads a long request is a result, not a crash', async () => {
    const r = await runProcess('node', [script('process.exit(3);')], 'x'.repeat(4_000_000), 20_000);
    expect(r.code).toBe(3);
  }, 30_000);

  it('a program that did not answer as expected is not available, in any system language', async () => {
    const asked = async (r: object) => claudeCliProvider({ exec: (async () => ({ ...answer, ...r })) as any }).availability();
    expect(await asked({ code: 1, stdout: '', stderr: "'claude' n'est pas reconnu en tant que commande interne" })).toMatchObject({ available: false, authenticated: false });
    expect(await asked({ code: null, stdout: '', timedOut: true })).toMatchObject({ available: false, authenticated: false, detail: expect.stringMatching(/did not answer within/) });
    expect(await asked({ stdout: JSON.stringify({ result: 'Please login', is_error: true }) })).toMatchObject({ available: true, authenticated: false });
    expect(await asked({})).toMatchObject({ available: true, authenticated: true });
  });

  it('a long run goes on when its working folder was cleaned away', async () => {
    const folders: string[] = [];
    const exec = (async (_b: string, _a: string[], _i: string, _t: number, cwd: string) => (folders.push(cwd), answer)) as any;
    const p = claudeCliProvider({ exec });
    expect((await p.complete({ prompt: 'x', system: 'rules' })).ok).toBe(true);
    fs.rmSync(folders[0], { recursive: true, force: true });
    expect((await p.complete({ prompt: 'x', system: 'rules' })).ok).toBe(true);
    expect(fs.existsSync(folders[1])).toBe(true);
  });

  it.skipIf(process.platform !== 'win32')('characters the Windows shell would act on are quoted or refused', async () => {
    const seen: string[][] = [];
    const p = claudeCliProvider({ exec: (async (bin: string, args: string[]) => (seen.push([bin, ...args]), answer)) as any, bin: 'C:\\Program Files\\claude.cmd' });
    await p.complete({ prompt: 'x', extraArgs: ['--allowedTools', 'Bash(a&echo'] });
    expect(seen[0][0]).toBe('"C:\\Program Files\\claude.cmd"');
    expect(seen[0]).toContain('"Bash(a&echo"');
    await expect(p.complete({ prompt: 'x', extraArgs: ['--allowedTools', 'Bash(%USERNAME%)'] })).rejects.toThrow(/refused/);
  });
});
