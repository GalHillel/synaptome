import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const host = path.basename(here);
export const home = path.join(here, '..', '..');
const LONGEST = 20_000;
const LONGEST_MS = Number(process.env.SYNAPTOME_PLUGIN_MS) || LONGEST;
const MOST_FALLS = 2;
let falls = 0;
let kept;

function nodeProgram() {
  const folders = (process.env.PATH ?? '').split(path.delimiter).map((folder) => folder.replace(/^"|"$/g, ''));
  const files = folders.filter((folder) => path.isAbsolute(folder)).map((folder) => path.join(folder, process.platform === 'win32' ? 'node.exe' : 'node'));
  return files.find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

const programFor = (event) => [path.join(home, 'launch.mjs'), '--home', home, 'hook', event, '--host', host];
const readAnswer = (text) => (text?.trim() ? JSON.parse(text) : {});

export function keepOpen() {
  const program = process.env.SYNAPTOME_PLUGIN_STAYS === 'on' && !kept && falls < MOST_FALLS && nodeProgram();
  if (!program) return;
  const child = spawn(program, programFor('stay'), { cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const mine = { child, isReady: false, asked: 0, waiting: new Map() };
  const take = (line) => {
    const { ready, id, output } = JSON.parse(line);
    if (ready) mine.isReady = true;
    else mine.waiting.get(id)?.(output);
  };
  mine.fall = () => {
    if (kept !== mine) return;
    kept = undefined;
    falls++;
    child.kill('SIGKILL');
    for (const answered of mine.waiting.values()) answered();
  };
  let rest = '';
  child.stdout.setEncoding('utf8').on('data', (part) => {
    const lines = (rest + part).split('\n');
    rest = lines.pop();
    try {
      lines.forEach(take);
    } catch {
      mine.fall();
    }
  });
  child.stdin.on('error', mine.fall);
  child.on('error', mine.fall);
  child.on('close', mine.fall);
  for (const part of [child, child.stdin, child.stdout]) part.unref?.();
  kept = mine;
}

function askKept(event, input, longest) {
  const mine = kept;
  if (!mine?.isReady) return keepOpen();
  const id = ++mine.asked;
  return new Promise((resolve) => {
    const timer = setTimeout(mine.fall, longest);
    mine.waiting.set(id, (output) => {
      clearTimeout(timer);
      mine.waiting.delete(id);
      resolve(output);
    });
    mine.child.stdin.write(JSON.stringify({ id, event, input }) + '\n');
  });
}

export async function run(event, input, longest = LONGEST_MS) {
  const started = Date.now();
  const output = input.ended ? undefined : await askKept(event, input, longest / 2);
  if (output === undefined) return runOnce(event, input, longest - (Date.now() - started));
  return readAnswer(output);
}

function runOnce(event, input, longest) {
  return new Promise((resolve, reject) => {
    const failed = (why) => reject(new Error(why));
    const program = nodeProgram();
    if (!program) return failed('Node.js was not found');
    let answer = '';
    let problem = '';
    const child = spawn(program, programFor(event), { timeout: longest, windowsHide: true });
    child.stdout.setEncoding('utf8').on('data', (part) => { answer += part; });
    child.stderr.setEncoding('utf8').on('data', (part) => { problem += part; });
    child.stdin.on('error', () => {});
    child.on('error', (error) => failed(error.message));
    child.on('close', (code, signal) => {
      if (signal) return failed('it gave no answer in ' + Math.round(longest / 100) / 10 + ' seconds');
      if (code) return failed(problem.trim().split('\n').at(-1) || 'it ended with code ' + code);
      try {
        resolve(readAnswer(answer));
      } catch {
        failed('its answer could not be read');
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export async function ask(text, session, folder, compacted = false) {
  try {
    const said = await run('user-prompt', { hook_event_name: 'UserPromptSubmit', session_id: session, cwd: folder, prompt: text, ...(compacted ? { compacted } : {}) });
    return { context: said.hookSpecificOutput?.additionalContext ?? '', line: said.systemMessage ?? '' };
  } catch (error) {
    return { context: '', line: 'Synaptome did not run: ' + error.message };
  }
}
