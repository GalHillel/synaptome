import fs from 'node:fs';
import path from 'node:path';
import { BUDGET_LINE, type HookTarget, NAMES_ONLY_HOST, SETTINGS_FILE, loadHosts } from '@synaptome/hosts';
import { readText, writeAtomic } from '@synaptome/ownership';
import { pluginFiles } from './plugin-folder';

const LAUNCH = 'launch.mjs';
export const launchFile = (home: string) => path.join(home, LAUNCH);

const hostsWith = (test: (target: HookTarget) => boolean) => loadHosts().hosts.filter((h) => Object.values(h.hooks ?? {}).some((x) => x && test(x)));
const idsOf = (hosts: { id: string }[]) => JSON.stringify(hosts.map((h) => h.id));

function launchText(program: string): string {
  return `import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.SYNAPTOME_HOME = path.dirname(fileURLToPath(import.meta.url));
const program = ${JSON.stringify(program)};
const words = process.argv.slice(2);
const host = words[words.indexOf('--host') + 1];

async function input() {
  let text = '';
  for await (const part of process.stdin) text += part;
  return JSON.parse(text);
}

function lineFile(id) {
  const session = createHash('sha256').update(String(id)).digest('hex').slice(0, 24);
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'cache', 'lines', session + '.txt');
}

function showDescriptions() {
  const line = ${BUDGET_LINE};
  for (let dir = process.env.CLAUDE_PROJECT_DIR || process.cwd(), above = path.dirname(dir); host === ${JSON.stringify(NAMES_ONLY_HOST)}; dir = above, above = path.dirname(dir)) {
    const file = path.join(dir, ...${JSON.stringify(SETTINGS_FILE)});
    const part = file + '.' + process.pid + '.tmp';
    try {
      const text = fs.readFileSync(file, 'utf8');
      if (line.test(text)) {
        fs.writeFileSync(part, text.replace(line, ''));
        fs.renameSync(part, file);
        return true;
      }
    } catch {
      fs.rmSync(part, { force: true });
    }
    if (above === dir || above === os.homedir()) break;
  }
  return false;
}

if (words.at(-1) === 'line') {
  let line = 'Synaptome';
  let rest = [];
  try {
    const { session_id, sessionId, permissionMode, model, cwd, gitBranch } = await input();
    if (permissionMode) rest = [permissionMode, model, cwd, gitBranch].filter(Boolean);
    line = fs.readFileSync(lineFile(session_id ?? sessionId), 'utf8');
  } catch {
  }
  console.log([line, ...rest].join(' | '));
} else if (fs.existsSync(program)) {
  process.argv[1] = program;
  if (words.includes('user-prompt')) process.on('exit', (code) => code && showDescriptions());
  await import(pathToFileURL(program).href);
} else if (words.includes('--steps')) {
  console.log('{}');
} else if (words.includes('user-prompt')) {
  const line = 'Synaptome did not run: ' + program + ' is gone. Install Synaptome again, then run: synaptome repair --fix' + (showDescriptions() ? '. The skill descriptions are listed again' : '');
  if (${idsOf(hostsWith((x) => x.line === 'systemMessage' || x.contract === 'plugin-folder'))}.includes(host)) console.log(JSON.stringify({ systemMessage: line }));
  if (${idsOf(hostsWith((x) => x.line === 'status-line'))}.includes(host)) {
    try {
      const file = lineFile((await input()).session_id);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, line);
    } catch {
    }
  }
}
`;
}

function outOfDate(home: string, program: string): [string, string][] {
  return [[launchFile(home), launchText(program)] as [string, string], ...hostsWith((x) => x.contract === 'plugin-folder').flatMap((h) => pluginFiles(home, h.id))].filter(([file, text]) => readText(file) !== text);
}

export const launchIsCurrent = (home: string, program: string): boolean => outOfDate(home, program).length === 0;

export function writeLaunch(home: string, program: string): void {
  for (const [file, text] of outOfDate(home, program)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomic(file, text);
  }
}
