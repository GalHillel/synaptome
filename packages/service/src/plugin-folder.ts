import path from 'node:path';

const packageWith = (entry: object) => `${JSON.stringify({ name: 'synaptome', version: '1.0.0', private: true, type: 'module', ...entry }, null, 2)}\n`;

const LONGEST_MS = 20_000;
const CLINE_LONGEST_MS = 2500;

const asking = (longest: number) => `import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = path.basename(here);
const home = path.join(here, '..', '..');
const LONGEST_MS = Number(process.env.SYNAPTOME_PLUGIN_MS) || ${longest};

function nodeProgram() {
  const folders = (process.env.PATH ?? '').split(path.delimiter).map((folder) => folder.replace(/^"|"$/g, ''));
  const files = folders.filter((folder) => path.isAbsolute(folder)).map((folder) => path.join(folder, process.platform === 'win32' ? 'node.exe' : 'node'));
  return files.find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
}

function ask(text, session, folder) {
  return new Promise((resolve) => {
    const failed = (why) => resolve({ context: '', line: 'Synaptome did not run: ' + why });
    const program = nodeProgram();
    if (!program) return failed('Node.js was not found');
    let answer = '';
    let problem = '';
    const child = spawn(program, [path.join(home, 'launch.mjs'), '--home', home, 'hook', 'user-prompt', '--host', host], { timeout: LONGEST_MS, windowsHide: true });
    child.stdout.setEncoding('utf8').on('data', (part) => { answer += part; });
    child.stderr.setEncoding('utf8').on('data', (part) => { problem += part; });
    child.stdin.on('error', () => {});
    child.on('error', (error) => failed(error.message));
    child.on('close', (code, signal) => {
      if (signal) return failed('it gave no answer in ' + LONGEST_MS / 1000 + ' seconds');
      if (code) return failed(problem.trim().split('\\n').at(-1) || 'it ended with code ' + code);
      try {
        const said = answer.trim() ? JSON.parse(answer) : {};
        resolve({ context: said.hookSpecificOutput?.additionalContext ?? '', line: said.systemMessage ?? '' });
      } catch {
        failed('its answer could not be read');
      }
    });
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd: folder, prompt: text }));
  });
}
`;

const SERVER = `${asking(LONGEST_MS)}
const END_LENGTH = 200;

async function server({ client, directory }) {
  return {
    'chat.message': async ({ sessionID }, { message, parts }) => {
      const text = parts.filter((part) => part.type === 'text' && !part.synthetic).map((part) => part.text).join('\\n');
      if (!text.trim()) return;
      const { context, line } = await ask(text, sessionID, directory);
      if (context) parts.push({ id: parts.at(-1).id + 's', sessionID, messageID: message.id, type: 'text', text: context, synthetic: true });
      if (!line) return;
      if (process.argv.includes('run')) process.stderr.write(line + '\\n');
      else client.tui.showToast({ body: { message: line, variant: 'info', duration: 5000 } }).catch(() => {});
    },
  };
}

async function setup({ session, location }) {
  const newest = new Map();
  await session.hook('prompt', async (event) => {
    const text = event.prompt.text.trim();
    if (!text) return;
    const answer = await ask(event.prompt.text, event.sessionID, location.directory);
    event.metadata = { ...event.metadata, synaptome: answer };
    newest.set(event.sessionID, { end: text.slice(-END_LENGTH), context: answer.context });
  });
  await session.hook('context', (event) => {
    const add = (message, context) => { message.content = [...message.content, { type: 'text', text: '\\n\\n' + context }]; };
    const asked = event.messages.filter((message) => message.role === 'user');
    for (const message of asked) if (message.metadata?.synaptome?.context) add(message, message.metadata.synaptome.context);
    const { end, context } = newest.get(event.sessionID) ?? {};
    if (!context || asked.some((message) => message.metadata?.synaptome?.context === context)) return;
    const summary = asked.findLast((message) => message.content.some((part) => part.type === 'text' && part.text.includes(end)));
    if (summary) add(summary, context);
  });
}

export default { id: 'synaptome', server, setup };
`;

const TUI = `export default {
  id: 'synaptome',
  setup({ data, ui }) {
    return data.on('session.inbox.enqueued', (event) => {
      const line = event.data?.item?.payload?.metadata?.synaptome?.line;
      if (line) ui.toast.show({ message: line, variant: 'info', duration: 5000 });
    });
  },
};
`;

const PI = `${asking(LONGEST_MS)}
export default function synaptome(pi) {
  async function add(text, ctx) {
    if (!text.trim()) return undefined;
    const { context, line } = await ask(text, ctx.sessionManager.getSessionId(), ctx.cwd);
    if (line && ctx.hasUI) ctx.ui.setStatus('synaptome', line);
    else if (line) process.stderr.write(line + '\\n');
    return context ? { customType: 'synaptome', content: context, display: false } : undefined;
  }
  pi.on('before_agent_start', async ({ messageType, prompt }, ctx) => {
    const message = messageType === 'custom' ? undefined : await add(prompt, ctx);
    return message && { message };
  });
  pi.on('input', async ({ text, source, streamingBehavior }, ctx) => {
    if (!streamingBehavior || source === 'extension') return;
    const message = await add(text, ctx);
    if (message) pi.sendMessage(message, { deliverAs: streamingBehavior });
  });
}
`;

const CLINE = `${asking(CLINE_LONGEST_MS)}
let folder;

export default {
  name: 'synaptome',
  manifest: { capabilities: ['hooks'] },
  setup(_, ctx) {
    folder = ctx.cwd;
  },
  hooks: {
    async beforeRun({ snapshot }) {
      const asked = snapshot.messages.findLast((message) => message.role === 'user');
      const text = [asked?.content ?? []].flat().map((part) => part.text ?? (typeof part === 'string' ? part : '')).join('\\n').replace(/<\\/?user_input[^>]*>/g, '').trim();
      if (!text) return undefined;
      const { context, line } = await ask(text, snapshot.conversationId, folder);
      return context || line ? { appendContext: context || line } : undefined;
    },
  },
};
`;

const PLUGIN_FILE = 'index.js';
const oneFile = (text: string): [string, string][] => [['package.json', packageWith({ main: `./${PLUGIN_FILE}` })], [PLUGIN_FILE, text]];
const OPEN_CODE: [string, string][] = [['package.json', packageWith({ main: './server.js', exports: { '.': './server.js', './server': './server.js', './tui': './tui.js' } })], ['server.js', SERVER], ['tui.js', TUI]];
const FILES: Record<string, [string, string][]> = { opencode: OPEN_CODE, 'kilo-code': OPEN_CODE, pi: oneFile(PI), cline: oneFile(CLINE) };

export const pluginsIn = (home: string) => path.join(home, 'plugins');

export const pluginFiles = (home: string, host: string): [string, string][] =>
  (FILES[host] ?? []).map(([name, text]) => [path.join(pluginsIn(home), host, name), text]);
