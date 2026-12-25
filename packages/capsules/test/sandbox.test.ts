import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Ran, runJob } from '../src/sandbox';

const files = { 'a.txt': 'one\ntwo', 'b/c.txt': 'three' };
const run = (body: string, head = '', values: Record<string, string | number> = { n: 2 }): Ran => runJob(`${head}\nexport default ({ values, files, read }) => { ${body} };`, [{ values, files }])[0];
const write = (expression: string) => `return { write: { 'out.txt': String(${expression}) } };`;
const textOf = (ran: Ran) => ('result' in ran ? ran.result.write['out.txt'] : ran.problem);

describe('a program that does a job', () => {
  it('gets its values, the names of the files and their texts, and says what it read and used', () => {
    expect(run(write("files.join() + read('a.txt').length * values.n"))).toEqual({ result: { values: { n: 2 }, write: { 'out.txt': 'a.txt,b/c.txt14' }, answer: '', read: ['a.txt'], used: ['n'] } });
  });

  it('runs for each input on its own, so that one cannot leave something for the next', () => {
    const code = "let count = 0;\nexport const values = { n: 1 };\nexport const earlier = { n: 7 };\nexport default ({ values }) => { count += values.n; Array.prototype.x = 1; return { write: { a: String(count) } }; };".replace('Array.prototype.x = 1; ', '');
    const said = runJob(code, [{ values: 'values', files }, { values: 'earlier', files }, { values: { n: 3 }, files }]);
    expect(said.map((one) => 'result' in one && one.result.write.a)).toEqual(['1', '7', '3']);
    expect(runJob(code, [])).toEqual([]);
  });

  it('ends all inputs together in a few seconds when it has no end', () => {
    const from = Date.now();
    const said = runJob('export default () => { for (;;) {} };', Array.from({ length: 20 }, () => ({ values: { n: 1 }, files })));
    expect(said.every((one) => 'problem' in one)).toBe(true);
    expect(Date.now() - from).toBeLessThan(12_000);
  });

  it('can use a date that it was given', () => {
    expect(textOf(run(write("new Date('2026-03-02').getUTCDay()")))).toBe('1');
  });

  it.each([
    ['the clock', write('Date.now()'), 'the current time is not allowed'],
    ['the clock through a new date', write('new Date().getTime()'), 'the current time is not allowed'],
    ['the clock through what a date is made of', write('new (Object.getPrototypeOf(Date))().getTime()'), 'not a constructor'],
    ['the clock through a form of dates', write('new Intl.DateTimeFormat().format()'), 'not a constructor'],
    ['the clock through a date without its name', write("new (new Date(0)['const' + 'ructor'])().getTime()"), 'the current time is not allowed'],
    ['an import inside a text', write("`${import('node:fs').catch(() => 1)}`"), 'import is not allowed'],
    ['a file that it does not say it reads', write("$input.files['a.txt']"), '$input is not allowed'],
    ['another way to give its result', "JSON.stringify = () => 'x'; return { write: { a: 'x' } };", 'the program changed how its result is given'],
    ['no result at all', "JSON.stringify = () => 'null'; return { write: { a: 'x' } };", 'the program changed how its result is given'],
    ['chance', write('Math.random()'), 'Math.random is not allowed'],
    ['a file that is not there', write("read('../secret.txt')"), 'there is no file ../secret.txt'],
    ['a loop without end', 'for (;;) {}', /timed out|did not end/],
    ['more memory than it may have', "const all = []; for (;;) all.push('x'.repeat(1e6) + all.length);", /timed out|too much memory/],
    ['a module', write("require('node:fs')"), 'require is not allowed'],
    ['an import', write("import('node:fs')"), 'import is not allowed'],
    ['the process', write('process.env.PATH'), 'process is not allowed'],
    ['the maker of functions', write("(() => 1)['const' + 'ructor']('return 1')()"), /Code generation from strings disallowed/],
    ['the way out through the input', write("files['const' + 'ructor']['const' + 'ructor']('return process')()"), /Code generation from strings disallowed/],
    ['no files', 'return { write: {} };', 'the program gave no files to write'],
    ['a file that is not a text', "return { write: { a: 3 } };", 'each file to write must be a text'],
    ['an answer that is not a text', "return { write: { a: 'x' }, answer: {} };", 'the answer must be a text'],
  ])('is refused for %s', (_, body, problem) => {
    const said = run(body);
    expect(said).toMatchObject({ problem: typeof problem === 'string' ? expect.stringContaining(problem) : expect.stringMatching(problem) });
  });

  it('is refused when it does not have the form of one, and says the line of a mistake', () => {
    expect(runJob('const a = 1;', [{ values: {}, files }])).toEqual([{ problem: 'the program has no "export default"' }]);
    expect(runJob(`export default () => 1;${' '.repeat(20_000)}`, [{ values: {}, files }])).toEqual([{ problem: 'the program is longer than 20000 characters' }]);
    expect(run('return 1;', '\nconst x = null.y;')).toEqual({ problem: "Cannot read properties of null (reading 'y') (line 2)" });
    expect(run(write('new Date(2026, 0, 5) instanceof Date && Date.UTC(1970, 0, 2)'))).toMatchObject({ result: { write: { 'out.txt': '86400000' } } });
    expect(run(write('1'), "const note = 'import, process and fetch';")).toHaveProperty('result');
  });

  it('leaves nothing on the disk and cannot see what is there', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-sandbox-'));
    const place = path.join(home, 'x.txt').replaceAll('\\', '/');
    expect(run(write(`read('${place}')`))).toHaveProperty('problem');
    expect(fs.readdirSync(home)).toEqual([]);
    fs.rmSync(home, { recursive: true });
  });
});
