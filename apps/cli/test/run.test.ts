import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { realPathOf, tempSystem, upsertCapability } from '@synaptome/core';
import { keepOutput } from '@synaptome/output';
import { buildProgram } from '../src/main';
import { launchWith } from '../src/commands/run';

let sys: ReturnType<typeof tempSystem>;
let folder: string;
let shown: string;
const REQUEST = 'Build a FastAPI service in Python with pytest tests for the routers';

beforeEach(() => {
  sys = tempSystem();
  folder = realPathOf(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-agent-')));
  shown = '';
  fs.writeFileSync(path.join(folder, 'agent.mjs'), `import fs from 'node:fs';
const args = process.argv.slice(2);
const letter = /^Read the file (.+) and do what it asks\\.$/.exec(args.at(-1));
fs.writeFileSync(${JSON.stringify(path.join(folder, 'seen.json'))}, JSON.stringify({ args: args.slice(0, -1), message: letter ? fs.readFileSync(letter[1], 'utf8') : args.at(-1), letter: letter?.[1] }));
process.exit(7);
`);
  fs.writeFileSync(path.join(folder, 'goose.cmd'), `@"${process.execPath}" "%~dp0agent.mjs" %*\r\n`);
  fs.writeFileSync(path.join(folder, 'goose'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(folder, 'agent.mjs')}" "$@"\n`, { mode: 0o755 });
  vi.stubEnv('PATH', folder);
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => ((shown += text), true));
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => ((shown += text), true));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  fs.rmSync(folder, { recursive: true, force: true });
  sys.dispose();
});

const addSkill = () => upsertCapability(sys, { id: 't.fastapi-patterns', name: 'fastapi-patterns', description: 'Patterns for FastAPI services in Python: routers, dependencies, pytest tests.', kind: 'skill', domain: 'backend', entryFile: 'SKILL.md' } as any, { status: 'approved' });
const run = (args: string[], home = sys.home) => buildProgram().parseAsync(['node', 'synaptome', '--home', home, 'run', ...args]);
const seen = () => (fs.existsSync(path.join(folder, 'seen.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'seen.json'), 'utf8')) : null);

it('starts the agent with the request and the skill that fits it, and ends with its exit code', async () => {
  addSkill();
  await run(['goose', REQUEST]);
  expect(seen().args).toEqual(['run', '-s', '-t']);
  expect(seen().message.startsWith(`${REQUEST}\n\nNote from Synaptome`)).toBe(true);
  expect(seen().message).toMatch(/activate <id> --decision \d+ --host goose/);
  expect(seen().message).toContain('fastapi-patterns [t.fastapi-patterns]');
  expect(shown).toBe('Synaptome: chosen skill: fastapi-patterns\n');
  expect(process.exitCode).toBe(7);
  if (seen().letter) expect(fs.existsSync(path.dirname(seen().letter))).toBe(false);
});

it('starts the agent with the request alone when Synaptome cannot run, and says why', async () => {
  await run(['goose', REQUEST], path.join(folder, 'no-home'));
  expect(seen()).toEqual({ args: ['run', '-s', '-t'], message: REQUEST });
  expect(shown).toMatch(/^Synaptome did not run: .*missing.*synaptome doctor\n$/);
  expect(fs.existsSync(path.join(folder, 'no-home'))).toBe(false);
});

it('adds nothing when no skill fits', async () => {
  await run(['goose', 'Say hello']);
  expect(seen().message).toBe('Say hello');
  expect(shown).toBe('Synaptome: no skill needed\n');
});

it('shows what the agent would get and starts nothing with --dry-run', async () => {
  addSkill();
  await run(['goose', REQUEST, '--dry-run']);
  expect(seen()).toBeNull();
  expect(shown).toMatch(/^Synaptome: chosen skill: fastapi-patterns\n\ngoose run -s -t \$message\n\nBuild a FastAPI/);
});

it('explains why an agent cannot be started', async () => {
  const why = async (args: string[]) => run(args).then(() => 'started', (e) => `${e.message} | ${e.hint}`);
  expect(await why(['claude-code', 'x'])).toMatch(/asks Synaptome about every message by itself.*hosts connect claude-code --project \. --yes$/);
  expect(await why(['cursor', 'x'])).toMatch(/asks Synaptome about every message by itself.*hosts connect cursor --project \. --hook --yes$/);
  expect(await why(['zed', 'x'])).toMatch(/documents no way to be started with a request.*goose/);
  expect(await why(['nobody', 'x'])).toMatch(/No agent "nobody".*goose/);
  expect(await why(['copilot', 'x'])).toMatch(/GitHub Copilot CLI was not found on PATH/);
  expect(await why(['goose', '--', '--yolo'])).toMatch(/does not start with "-"/);
  expect(await why(['goose', ' '])).toMatch(/must be text/);
  expect(seen()).toBeNull();
});

it('hands over what a command line cannot carry in a file', () => {
  const program = path.join(folder, process.platform === 'win32' ? 'agent.exe' : 'goose');
  expect(launchWith(program, ['-x', '$message'], 'two\nlines "quoted"')).toEqual({ file: program, args: ['-x', 'two\nlines "quoted"'], options: {} });
  const long = 'word '.repeat(2000);
  const launch = launchWith(program, ['-x', '$message'], long);
  const file = /^Read the file (.+) and do what it asks\.$/.exec(launch.args[1])![1];
  expect(path.dirname(file)).toBe(launch.folder);
  expect(fs.readFileSync(file, 'utf8')).toBe(long);
  fs.rmSync(launch.folder!, { recursive: true });
});

it.runIf(process.platform === 'win32')('never lets a request change the command of a batch file', () => {
  const launch = launchWith(path.join(folder, 'goose.cmd'), ['-t', '$message'], 'hello" & calc.exe & "%PATH%');
  expect(launch.args.join(' ')).not.toContain('calc');
  expect(fs.readFileSync(path.join(launch.folder!, 'request.md'), 'utf8')).toBe('hello" & calc.exe & "%PATH%');
  fs.rmSync(launch.folder!, { recursive: true });
});

it('prints the whole output of a command that was shortened, or the part that is asked for', async () => {
  const text = 'one\ntwo\nthree\ntwo again\n';
  const key = keepOutput(sys.home, 'npm test', text)!;
  const output = async (...args: string[]) => {
    shown = '';
    await buildProgram().parseAsync(['node', 'synaptome', '--home', sys.home, 'output', ...args]);
    return shown;
  };
  expect(await output(key)).toBe(text);
  expect(await output(key, '--lines', '2-3')).toBe('two\nthree\n');
  expect(await output(key, '--lines', '3')).toBe('three\n');
  expect(await output(key, '--find', 'two')).toBe('2: two\n4: two again\n');
  expect(await output(key, '--lines', '3-4', '--find', 'two')).toBe('4: two again\n');
  await expect(output(key, '--lines', 'x')).rejects.toThrow('--lines must look like 40-80');
  await expect(output('0123456789abcdef')).rejects.toThrow('No output "0123456789abcdef" is kept');
});
