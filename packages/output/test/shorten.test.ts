import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { shorten } from '../src/index';

interface Sample { id: string; kind: string; command: string; exit: number | null; facts: string[]; text: string }
const samples = (file: string): Sample[] => fs.readFileSync(path.join(import.meta.dirname, 'samples', file), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const after = (s: Sample) => shorten(s)?.text ?? s.text;
const share = (all: Sample[]) => all.reduce((n, s) => n + after(s).length, 0) / all.reduce((n, s) => n + s.text.length, 0);

const RESULTS = samples('results.jsonl');
const FAILURES = samples('failures.jsonl');

describe('shortening what a command printed', () => {
  it.each([...RESULTS, ...FAILURES].map((s) => [s.id, s] as const))('keeps every fact of %s and never makes it longer', (_, s) => {
    const text = after(s);
    expect(s.facts.filter((fact) => !text.includes(fact))).toEqual([]);
    expect(text.length).toBeLessThanOrEqual(s.text.length);
    if (s.kind === 'raw') expect(shorten(s)).toBeNull();
  });

  it('leaves less than half of the samples', () => {
    expect(RESULTS).toHaveLength(62);
    expect(FAILURES).toHaveLength(30);
    expect(share(RESULTS)).toBeLessThan(0.4);
    expect(share(FAILURES)).toBeLessThan(0.3);
  });

  const LONG = Array.from({ length: 200 }, (_, i) => `row ${i} was written`).join('\n');
  it.each(['cat a.log', 'npm test; cat a.log', 'npm test && LC_ALL=C sed -n 1,200p a.log', 'cd app && tail a.log', 'git show HEAD:a.log', 'curl x | jq .', 'git status --porcelain', 'node "C:/x/launch.mjs" output 0123456789abcdef'])('does not touch files and formats for programs: %s', (command) => {
    expect(shorten({ command, text: LONG, exit: 0 })).toBeNull();
  });

  const CODE = Array.from({ length: 60 }, (_, i) => `+  call(${i});\n+  }`).join('\n');
  const PATCH = `diff --git a/x.js b/x.js\n@@ -1,0 +1,120 @@\n${CODE}`;
  it.each([
    ['git show', `commit 0123456789\nAuthor: A\n\n    words\n\n${PATCH.replace(/(?:\n.*){60}$/, '')}`],
    ['git log -p', Array.from({ length: 12 }, (_, i) => `commit 012345678${i % 10}\n\n    words\n\ndiff --git a/x b/x\n@@ -1 +1 @@\n-old ${i}\n+new ${i}`).join('\n')],
    ['git diff --cc x.js', Array.from({ length: 60 }, () => '++  }').join('\n')],
    ['./review.sh', PATCH.replace('diff --git a/x.js b/x.js\n', '')],
    ['grep -A3 -n call x.js', Array.from({ length: 60 }, (_, i) => `x.js-${i}-  }`).join('\n')],
    ['docker exec web cat x.js', CODE],
    ['kubectl get pods -o yaml', CODE],
    ['curl localhost/state', JSON.stringify({ rows: Array.from({ length: 60 }, (_, i) => ({ i })) }, null, 2)],
  ])('leaves no line of source or data out: %s', (command, text) => {
    const all = shorten({ command, text, exit: 0 });
    expect(all?.removed ?? 0).toBe(0);
    if (!command.includes('--cc')) expect(all).toBeNull();
  });

  it('counts a cut line and the frames of libraries as left out, so that all of it is kept beside', () => {
    const search = Array.from({ length: 3 }, (_, i) => `a.js:${i + 1}:${'x'.repeat(900)}`).join('\n');
    expect(shorten({ command: 'grep -rn x .', text: search, exit: 0 })).toMatchObject({ removed: 3, text: expect.stringContaining('[500 more letters]') });
    const frames = Array.from({ length: 28 }, (_, i) => `    at run${i} (node:internal/modules/loader:${i}:1)`);
    const trace = shorten({ command: 'node a.js', text: ['Error: no such row', '    at main (/srv/a.js:3:1)', ...frames, 'Node.js v24'].join('\n'), exit: 1 })!;
    expect(trace.text).toBe('Error: no such row\n    at main (/srv/a.js:3:1)\n    [28 more frames of libraries]\nNode.js v24');
    expect(trace.removed).toBeGreaterThan(0);
  });

  it('keeps an error that a progress line was drawn over', () => {
    const text = `${Array.from({ length: 90 }, (_, i) => `sent ${i} of 90`).join('\r')}\rError: disk is full\rdone\n`;
    expect(shorten({ command: './send', text, exit: null })).toEqual({ text: 'Error: disk is full\ndone', removed: 0 });
  });

  it('joins only bare paths to one line for a folder, not lines that say something about a file', () => {
    const files = Array.from({ length: 90 }, (_, i) => `src/pages/p${i}.js`);
    expect(shorten({ command: 'find src', text: files.join('\n'), exit: 0 })!.text).toMatch(/^src\/pages\/: p0\.js, p1\.js, /);
    const built = shorten({ command: 'npm run build', text: [...files.map((file, i) => `built ${file} (${i + 40} bytes)`), 'src/pages/p7.js:1 no such file'].join('\n'), exit: 1 })!;
    expect(built.text).toContain('src/pages/p7.js:1 no such file');
    expect(built.text).not.toContain('src/pages/:');
    expect(built.text.length).toBeLessThan(700);
  });

  it('says how much was left out, and gives the same text every time', () => {
    const first = shorten({ command: 'npm run load', text: LONG, exit: 0 })!;
    expect(first.removed).toBeGreaterThan(150);
    expect(first.text).toContain(`[${first.removed} lines left out]`);
    expect(first.text).toContain('row 199 was written');
    expect(shorten({ command: 'npm run load', text: LONG, exit: 0 })).toEqual(first);
  });

  it('leaves out nothing when the command did not say how it ended', () => {
    expect(shorten({ command: 'npm run load', text: LONG, exit: null })).toBeNull();
    const same = 'waiting for the server\n'.repeat(80);
    expect(shorten({ command: 'npm run load', text: same, exit: null })).toMatchObject({ removed: 0, text: expect.stringContaining('waiting for the server') });
  });

  const suites = (at: number, line: string) => Array.from({ length: 300 }, (_, i) => (i === at ? line : `suite-${i}: 12 passed, 0 failed`));
  it.each([
    'suite-150: 10 passed, 2 failed', 'suite-150: 10 passed, 12 failed', 'suite-150: 10 passed, 1 failed test', '✓ suite-150 (12 tests | 2 failed)', 'suite-150: failures: 3, passed: 9', 'suite-150: Failures=3',
    'suite-150: 4 errors, 0 failed', 'suite-150: 0 passed, 0 failed, 3 timed out', 'suite-150: 12 נכשלו',
  ])('keeps the one line with a count that is not zero among hundreds of zeros: %s', (line) => {
    expect(shorten({ command: 'npm test', text: suites(150, line).join('\n'), exit: 1 })!.text).toContain(line);
  });

  it.each(['FATAL: the disk is full', 'panic: runtime error', 'Segmentation fault (core dumped)', 'worker 7 was killed: out of memory', 'Traceback (most recent call last):', 'Aborted'])('keeps %s among hundreds of other lines with a place or an error', (line) => {
    const warned = Array.from({ length: 900 }, (_, i) => `src/${'abcdefghij'[i % 10]}${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + ((i * 7) % 23))}.ts:${i}:1 warning about ${['names', 'types', 'spaces', 'imports'][i % 4]} of ${String.fromCharCode(97 + (i % 26)).repeat(3 + (i % 17))}`);
    for (const at of [300, 450, 610]) {
      const text = [...warned.slice(0, at), line, ...warned.slice(at)].join('\n');
      expect(shorten({ command: 'npm run build', text, exit: 1 })!.text, String(at)).toContain(line);
    }
  });

  it('keeps a fatal line inside one of many reports that look alike', () => {
    const report = (i: number) => [`FAIL case ${i}`, '  expected the invoice to have a number of its own', '  actual was the number of the invoice before it', ...(i === 20 ? ['  FATAL: the database is gone'] : []), '  see the log', ''];
    expect(shorten({ command: 'npm test', text: Array.from({ length: 40 }, (_, i) => report(i)).flat().join('\n'), exit: 1 })!.text).toContain('FATAL: the database is gone');
  });

  it('leaves short text as it is', () => {
    expect(shorten({ command: 'npm test', text: 'ok\n'.repeat(70), exit: 0 })).toBeNull();
  });
});
