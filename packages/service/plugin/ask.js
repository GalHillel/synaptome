import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const host = path.basename(here);
export const home = path.join(here, '..', '..');
const LONGEST = 20_000;
const LONGEST_MS = Number(process.env.SYNAPTOME_PLUGIN_MS) || LONGEST;

function nodeProgram() {
  const folders = (process.env.PATH ?? '').split(path.delimiter).map((folder) => folder.replace(/^"|"$/g, ''));
  const files = folders.filter((folder) => path.isAbsolute(folder)).map((folder) => path.join(folder, process.platform === 'win32' ? 'node.exe' : 'node'));
  return files.find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

export function run(event, input, longest = LONGEST_MS) {
  return new Promise((resolve, reject) => {
    const failed = (why) => reject(new Error(why));
    const program = nodeProgram();
    if (!program) return failed('Node.js was not found');
    let answer = '';
    let problem = '';
    const child = spawn(program, [path.join(home, 'launch.mjs'), '--home', home, 'hook', event, '--host', host], { timeout: longest, windowsHide: true });
    child.stdout.setEncoding('utf8').on('data', (part) => { answer += part; });
    child.stderr.setEncoding('utf8').on('data', (part) => { problem += part; });
    child.stdin.on('error', () => {});
    child.on('error', (error) => failed(error.message));
    child.on('close', (code, signal) => {
      if (signal) return failed('it gave no answer in ' + longest / 1000 + ' seconds');
      if (code) return failed(problem.trim().split('\n').at(-1) || 'it ended with code ' + code);
      try {
        resolve(answer.trim() ? JSON.parse(answer) : {});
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
