import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkRegister, expected } from '../../../scripts/audit-check.mjs';
import { cleanEnv } from '../../../scripts/npm-cli.mjs';
import { functionsOf, readContent, sha } from '../../../scripts/audit-scan.mjs';

const source = 'export class Store {\n  get(id) { return id; }\n}\nexport const add = (a, b) => a + b;\n[1].map((x) => x);\n';
const files = [{ file: 'packages/a/src/index.js', package: 'packages-a', sha256: sha(source), functions: functionsOf('packages/a/src/index.js', source) }];
const review = () => expected(files).map((item: { file: string; sha256: string; function?: string }, i: number) => ({ ...item, does: `does something specific, number ${i}`, breaks: 'on bad input', callers: 'tests', tests: 'none', result: 'ok' }));

describe('audit register', () => {
  it('sees every changed byte of a binary file, and no difference in the line ends of a text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-content-'));
    const hash = (name: string, bytes: number[]) => {
      fs.writeFileSync(path.join(dir, name), Buffer.from(bytes));
      return sha(readContent(name, dir));
    };
    expect(hash('a.bin', [0x80, 1, 13, 10])).not.toBe(hash('b.bin', [0xff, 1, 10]));
    expect(hash('c.unknown', [0x80, 1, 13, 10])).not.toBe(hash('d.unknown', [0xff, 1, 13, 10]));
    expect(hash('e.txt', [65, 13, 10])).toBe(hash('f.txt', [65, 10]));
    fs.rmSync(dir, { recursive: true });
  });

  it('the release gates run without settings of this computer, of any earlier name', () => {
    expect(cleanEnv({ PATH: 'x', SYNAPTOME_HOME: 'a', DRELQAVO_LAUNCHER: 'b', NODE_OPTIONS: 'c', TSX_X: 'd' })).toEqual({ PATH: 'x' });
    for (const gate of ['release-gate.mjs', 'release-gate-data.mjs', 'release-smoke.mjs']) expect(fs.readFileSync(path.join(import.meta.dirname, '../../../scripts', gate), 'utf8'), gate).toContain('const env = cleanEnv();');
  });

  it('the lab names a missing container program', () => {
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '../../../scripts/autonomy-lab/run.mjs'), '--home', os.tmpdir(), '--model', 'x/y'], { env: { ...process.env, PATH: '', Path: '' }, encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/docker could not be started/);
  });

  it('lists classes, methods and named functions, and leaves anonymous ones to their container', () => {
    expect(files[0].functions.map((f: { function: string }) => f.function)).toEqual(['Store', 'Store.get', 'add']);
  });

  it('sees a change in the body of a Python function whose first line is broken up', () => {
    const python = (body: string) => functionsOf('a.py', `def f(\n    a,  # not a (\n    b=")",\n) -> int:\n    ${body}\n\n\ndef g(a):\n    return a\n`);
    expect(python('return a')[0].sha256).not.toBe(python('return b')[0].sha256);
    expect(python('return a')[1].sha256).toBe(python('return b')[1].sha256);
  });

  it('names a file of notes that is not there', () => {
    const r = spawnSync(process.execPath, [path.join(import.meta.dirname, '../../../scripts/audit-record.mjs'), 'add', 'no-such-notes.jsonl'], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('no-such-notes.jsonl');
  });

  it('accepts a complete register', () => {
    expect(checkRegister(files, review(), [])).toEqual([]);
  });

  it('reports a missing entry, an old hash, empty text and copied text', () => {
    const entries = review();
    entries[1].sha256 = 'old';
    entries[2].does = '';
    entries[3].does = entries[0].does;
    const problems = checkRegister(files, entries, []).join('\n');
    expect(problems).toContain('Store: changed since its review');
    expect(problems).toContain('Store.get: "does" is empty');
    expect(problems).toContain('add: same text as');
    expect(checkRegister(files, entries.slice(1), []).join('\n')).toContain('index.js: not reviewed');
  });

  it('reports a finding without a final state, and a fix without a test', () => {
    const findings = [
      { id: 'A-1', summary: 'one', status: 'open' },
      { id: 'A-2', summary: 'two', status: 'fixed' },
      { id: 'A-3', summary: 'three', status: 'rejected' },
    ];
    expect(checkRegister(files, review(), findings)).toEqual(['A-1: open: one', 'A-2: fixed without a test', 'A-3: rejected without a reason']);
  });

  it('reports a result that points to no finding', () => {
    const entries = review();
    entries[0].result = 'A-9';
    expect(checkRegister(files, entries, []).join()).toContain('unknown result "A-9"');
  });
});
