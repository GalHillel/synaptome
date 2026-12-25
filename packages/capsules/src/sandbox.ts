import { spawnSync } from 'node:child_process';

export type Files = Record<string, string>;
export type Values = Record<string, string | number>;
export interface Input { values: Values | 'values' | 'earlier'; files: Files }
export interface Result { values: Values; write: Files; answer: string; read: string[]; used: string[] }
export type Ran = { result: Result } | { problem: string };

const LONGEST_CODE = 20_000;
const LONGEST_MS = 1000;
const LONGEST_TOGETHER_MS = 5000;
const LARGEST_OUTPUT = 8 * 1024 * 1024;
const HIDDEN = /\bimport(?=\s*(?:\(|\.|\/[*/]))|\$(?:text|input|read|used|given|job|values|said)\b/;
const FORBIDDEN = /\b(?:import|require|process|globalThis|eval|Function|constructor|__proto__|prototype|async|await|fetch|setTimeout|setInterval|WebAssembly)\b/;

const PRELUDE = `
  'use strict';
  const refuse = (name) => () => { throw new Error(name + ' is not allowed: the same input must always give the same result'); };
  Math.random = refuse('Math.random');
  {
    const Real = Date;
    const now = refuse('the current time');
    Date = function Date(...given) { return new.target && given.length ? Reflect.construct(Real, given, new.target) : now(); };
    Object.assign(Date, { UTC: Real.UTC, parse: Real.parse, now, prototype: Real.prototype });
    Real.prototype.constructor = Date;
    delete Intl.DateTimeFormat;
    delete globalThis.Temporal;
  }
  const $input = JSON.parse($text);
  const $read = new Set(), $used = new Set();
  const $given = {
    files: Object.keys($input.files).sort(),
    read: (name) => { if (!Object.hasOwn($input.files, name)) throw new Error('there is no file ' + name); $read.add(name); return $input.files[name]; },
    values: {},
  };
  let $job;`;
const FINISH = `
  const $values = $input.values === 'values' ? values : $input.values === 'earlier' ? earlier : $input.values;
  Object.defineProperties($given.values, Object.fromEntries(Object.entries($values).map(([name, value]) => [name, { enumerable: true, get: () => { $used.add(name); return value; } }])));
  const $said = $job($given);
  JSON.stringify({ values: $values, write: $said?.write, answer: $said?.answer ?? '', read: [...$read], used: [...$used] })`;

const RUNNER = `
const vm = require('node:vm');
for (const name of ['fetch', 'WebSocket', 'EventSource']) delete globalThis[name];
let text = '';
process.stdin.setEncoding('utf8').on('data', (part) => { text += part; }).on('end', () => {
  const { code, inputs, prelude, finish, timeout } = JSON.parse(text);
  const out = inputs.map((input) => {
    try {
      const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, { codeGeneration: { strings: false, wasm: false } });
      const run = (part, filename) => vm.runInContext(part, context, { timeout, filename });
      run('const $text = ' + JSON.stringify(JSON.stringify(input)) + ';' + prelude, 'prepare.js');
      run(code, 'job.mjs');
      return { said: String(run(finish, 'finish.js')) };
    } catch (error) {
      const at = /job\\.mjs:(\\d+)/.exec(String(error?.stack))?.[1];
      return { problem: String(error?.message ?? error).slice(0, 300) + (at ? ' (line ' + at + ')' : '') };
    }
  });
  process.stdout.write(JSON.stringify(out));
});`;

function codeProblem(code: string): string | null {
  if (code.length > LONGEST_CODE) return `the program is longer than ${LONGEST_CODE} characters`;
  const word = FORBIDDEN.exec(code.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '""'))?.[0] ?? HIDDEN.exec(code)?.[0];
  if (word) return `${word} is not allowed in the program`;
  return /^export default\b/m.test(code) ? null : 'the program has no "export default"';
}

const asScript = (code: string) => code.replace(/^export default\b/m, '$job =').replace(/^export (?=(?:const|function)\b)/gm, '');

function resultIn(said: string): Result | null {
  try {
    return JSON.parse(said);
  } catch {
    return null;
  }
}

function problemIn(result: Result | null): string | null {
  if (!result?.values) return 'the program changed how its result is given';
  const { values, write, answer } = result;
  if (!write || typeof write !== 'object' || Array.isArray(write) || !Object.keys(write).length) return 'the program gave no files to write';
  if (Object.values(write).some((text) => typeof text !== 'string')) return 'each file to write must be a text';
  if (typeof answer !== 'string') return 'the answer must be a text';
  return Object.values(values).every((value) => ['string', 'number'].includes(typeof value)) ? null : 'each value must be a text or a number';
}

export function runJob(code: string, inputs: Input[]): Ran[] {
  if (!inputs.length) return [];
  const wrong = codeProblem(code);
  if (wrong) return inputs.map(() => ({ problem: wrong }));
  const env = { TZ: 'UTC', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  const input = JSON.stringify({ code: asScript(code), inputs, prelude: PRELUDE, finish: FINISH, timeout: LONGEST_MS });
  const ran = spawnSync(process.execPath, ['--permission', '--disallow-code-generation-from-strings', '--max-old-space-size=256', '-e', RUNNER], {
    input, env, encoding: 'utf8', timeout: LONGEST_TOGETHER_MS, killSignal: 'SIGKILL', maxBuffer: LARGEST_OUTPUT, windowsHide: true,
  });
  if (ran.status !== 0) return inputs.map(() => ({ problem: 'the program did not end in time or used too much memory' }));
  return (JSON.parse(ran.stdout) as ({ said: string } | { problem: string })[]).map((one) => {
    if ('problem' in one) return one;
    const result = resultIn(one.said);
    const problem = problemIn(result);
    return problem ? { problem } : { result: result! };
  });
}
