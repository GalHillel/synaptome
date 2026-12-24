import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import xterm from '/ready/screen/node_modules/@xterm/headless/lib-headless/xterm-headless.js';
import { startMockModel } from '../proof/mock-model.ts';

const [agent, part, only] = process.argv.slice(2);
const HOME = '/account';
const DATA = '/account/synaptome';
const PROGRAM = '/opt/synaptome';
const PROJECT = '/work';
const PORT = 8123;
const model = `http://127.0.0.1:${PORT}/v1`;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

const WIDE = 200_000;
const provider = { autoupdate: false, share: 'disabled', model: 'local/mock-model', small_model: 'local/mock-model', provider: { local: { npm: '@ai-sdk/openai-compatible', name: 'local', options: { baseURL: model, apiKey: 'none' }, models: { 'mock-model': { name: 'mock-model', tool_call: true, limit: { context: WIDE, output: 1000 } } } } } };
const openCode = (program, folder, file, task) => ({
  host: folder === 'kilo' ? 'kilo-code' : 'opencode',
  settings: () => write(`${HOME}/.config/${folder}/${file}.json`, JSON.stringify(provider)),
  narrow: (limit) => {
    const at = `${HOME}/.config/${folder}/${file}.json`;
    const all = JSON.parse(fs.readFileSync(at, 'utf8'));
    all.provider.local.models['mock-model'].limit.context = limit;
    write(at, JSON.stringify(all));
  },
  command: (text, resume) => [program, 'run', '--auto', ...(resume ? ['--continue'] : []), '-m', 'local/mock-model', text],
  task,
});
const ran = ([program, ...args]) => spawnSync(program, args, { cwd: PROJECT, env, encoding: 'utf8', timeout: 60_000 }).stdout;
const AGENTS = {
  opencode: openCode('opencode', 'opencode', 'opencode', (prompt) => [{ name: 'task', arguments: { description: 'helper', prompt, subagent_type: 'general' } }]),
  opencode2: { ...openCode('/opt/v2/bin/opencode', 'opencode', 'opencode', (prompt) => [{ name: 'subagent', arguments: { description: 'helper', prompt, agent: 'general' } }]), keptIn: `${HOME}/.local/share/opencode` },
  'kilo-code': openCode('kilo', 'kilo', 'kilo', (prompt) => [{ name: 'task', arguments: { description: 'helper', prompt, subagent_type: 'general' } }]),
  codex: {
    host: 'codex',
    ready: /Ask Codex|\? for shortcuts/,
    settings: () => write(`${HOME}/.codex/config.toml`, `model = "mock-model"\nmodel_context_window = ${WIDE}\nmodel_auto_compact_token_limit = ${WIDE}\nmodel_provider = "mock"\n\n[model_providers.mock]\nname = "mock"\nbase_url = "${model}"\nwire_api = "responses"\n\n[projects."${PROJECT}"]\ntrust_level = "trusted"\n`),
    narrow: (limit) => {
      const at = `${HOME}/.codex/config.toml`;
      write(at, fs.readFileSync(at, 'utf8').replace(/^model_auto_compact_token_limit = .*$/m, `model_auto_compact_token_limit = ${limit}`));
    },
    task: (message) => [{ namespace: 'multi_agent_v1', name: 'spawn_agent', arguments: { message } }],
    screen: (resume) => `codex ${resume ? 'resume --last ' : ''}--dangerously-bypass-hook-trust`,
  },
  'qwen-code': {
    host: 'qwen-code',
    ready: /Type your message/,
    footer: 4,
    load: [{ name: 'tool_search', arguments: { query: 'select:agent' } }],
    loaded: '^<functions>',
    task: (prompt) => [{ name: 'agent', arguments: { description: 'helper', prompt, subagent_type: 'general-purpose' } }],
    env: { OPENAI_API_KEY: 'none', OPENAI_BASE_URL: model, OPENAI_MODEL: 'mock-model' },
    settings: () => write(`${HOME}/.qwen/settings.json`, JSON.stringify({ security: { auth: { selectedType: 'openai' } }, telemetry: { enabled: false } })),
    narrow: (limit) => {
      const at = `${HOME}/.qwen/settings.json`;
      write(at, JSON.stringify({ ...JSON.parse(fs.readFileSync(at, 'utf8')), context: { autoCompactTokenLimit: limit } }));
    },
    screen: (resume) => `qwen ${resume ? '--continue ' : ''}--yolo`,
  },
  'gemini-cli': {
    host: 'gemini-cli',
    ready: /Type your message/,
    thinkMs: 500,
    env: { GEMINI_API_KEY: 'none', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${PORT}`, GEMINI_CLI_TRUST_WORKSPACE: 'true' },
    settings: () => write(`${HOME}/.gemini/settings.json`, JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } }, privacy: { usageStatisticsEnabled: false }, general: { enableAutoUpdate: false }, model: { name: 'gemini-2.5-pro', compressionThreshold: 0.5 } })),
    narrow: (limit) => {
      const at = `${HOME}/.gemini/settings.json`;
      const all = JSON.parse(fs.readFileSync(at, 'utf8'));
      all.model.compressionThreshold = limit === WIDE ? 0.5 : limit / 1_048_576;
      write(at, JSON.stringify(all));
    },
    task: (prompt) => [{ name: 'invoke_agent', arguments: { agent_name: 'codebase_investigator', prompt } }],
    screen: (resume) => `gemini ${resume ? '--resume latest ' : ''}--yolo`,
  },
  pi: {
    host: 'pi',
    ready: /mock-model/,
    footer: 5,
    env: { PI_OFFLINE: '1' },
    settings: () => {
      write(`${HOME}/.pi/agent/models.json`, JSON.stringify({ providers: { mock: { baseUrl: model, api: 'openai-completions', apiKey: 'none', models: [{ id: 'mock-model', contextWindow: WIDE }] } } }));
      write(`${HOME}/.pi/agent/settings.json`, JSON.stringify({ defaultProvider: 'mock', defaultModel: 'mock-model', compaction: { reserveTokens: 1000, keepRecentTokens: 500 } }));
    },
    narrow: (limit) => {
      const at = `${HOME}/.pi/agent/models.json`;
      const all = JSON.parse(fs.readFileSync(at, 'utf8'));
      all.providers.mock.models[0].contextWindow = limit;
      write(at, JSON.stringify(all));
    },
    screen: (resume) => `pi${resume ? ' --continue' : ''}`,
  },
  'kimi-code': {
    host: 'kimi-code',
    ready: /context: \d/,
    thinkMs: 4000,
    filler: 4000,
    room: 41_000,
    restless: true,
    confirm: /Trust and continue/,
    key: '\r',
    footer: 3,
    settings: () => write(`${HOME}/.kimi-code/config.toml`, `default_model = "mock"\n\n[providers.mock]\ntype = "openai"\nbase_url = "${model}"\napi_key = "none"\n\n[models.mock]\nprovider = "mock"\nmodel = "mock-model"\nmax_context_size = ${WIDE}\n\n[loop_control]\nreserved_context_size = 1000\ncompaction_trigger_ratio = 0.95\n`),
    narrow: (limit) => {
      const at = `${HOME}/.kimi-code/config.toml`;
      write(at, fs.readFileSync(at, 'utf8').replace(/^max_context_size = .*$/m, `max_context_size = ${limit}`));
    },
    task: (prompt) => [{ name: 'Agent', arguments: { description: 'helper', prompt, subagent_type: 'coder' } }],
    screen: (resume) => `kimi ${resume ? '--continue ' : ''}--auto`,
  },
  cline: {
    host: 'cline',
    ready: /Ask anything|What can I do/,
    confirm: /any other key to close/,
    key: 'x',
    restless: true,
    silent: true,
    env: { CLINE_TRUST_WORKSPACE: '1' },
    settings: () => ran(['cline', 'auth', '-p', 'openai-compatible', '-k', 'none', '-m', 'mock-model', '-b', model]),
    narrow: () => {},
    compact: '/compact',
    task: (task) => [{ name: 'spawn_agent', arguments: { systemPrompt: 'Help.', task } }],
    screen: (resume) => `cline -i --auto-approve true${resume ? ` --id ${JSON.parse(ran(['cline', 'history', '--json']))[0].sessionId}` : ''}`,
  },
};
const spec = AGENTS[agent];
const env = { PATH: process.env.PATH, HOME, TERM: 'dumb', NPM_CONFIG_FETCH_RETRIES: '0', XDG_CONFIG_HOME: `${HOME}/.config`, XDG_DATA_HOME: `${HOME}/.local/share`, XDG_CACHE_HOME: `${HOME}/.cache`, XDG_STATE_HOME: `${HOME}/.local/state`, ...spec.env };
const start = (command) => new Promise((resolve) => {
  const child = spawn(command[0], command.slice(1), { cwd: PROJECT, env, timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'] });
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (d) => { said[name] += d; });
  child.on('close', (status, signal) => resolve({ status, signal, ...said }));
});
const plain = (text) => text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?>=]*[a-zA-Z]/g, ' ').replace(/[ \t]+/g, ' ');
const shownIn = (output, line) => plain(output).split(/(?=Synaptome)/).find((x) => x.startsWith('Synaptome') && line.test(x.slice(0, 300)))?.trim().slice(0, 160) ?? '';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ROWS = 45;
const COLUMNS = 200;
let terminal = null;
async function until(test, longest) {
  const end = Date.now() + longest;
  while (Date.now() < end) {
    if (test()) return true;
    await pause(100);
  }
  return false;
}
async function closeTerminal() {
  terminal?.child.kill('SIGKILL');
  await until(() => !terminal || terminal.ended, 5000);
}
async function open(resume) {
  await closeTerminal();
  const child = spawn('script', ['-qfec', `stty rows ${ROWS} cols ${COLUMNS}; ${spec.screen(resume)}`, '/dev/null'], { cwd: PROJECT, env: { ...env, TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const screen = new xterm.Terminal({ rows: ROWS, cols: COLUMNS, scrollback: 5000, allowProposedApi: true });
  const mine = { child, screen, last: Date.now(), ended: false, quiet: (ms) => Date.now() - mine.last > ms };
  child.stdout.setEncoding('utf8').on('data', (d) => {
    mine.last = Date.now();
    screen.write(d);
  });
  screen.onData((d) => child.stdin.write(d));
  child.stdin.on('error', () => {});
  child.on('close', () => { mine.ended = true; });
  terminal = mine;
  const settled = (ms) => spec.restless || mine.quiet(ms);
  const asks = () => spec.confirm?.test(onScreen());
  await until(() => (asks() || spec.ready.test(onScreen())) && settled(1200), 90_000);
  if (spec.restless) await pause(1500);
  if (asks()) {
    await pause(1000);
    child.stdin.write(spec.key);
    await until(() => spec.ready.test(onScreen().split(spec.confirm).at(-1)) && settled(1200), 60_000);
  }
  if (spec.restless) await pause(1500);
}
function onScreen(after) {
  const { active } = terminal.screen.buffer;
  let text = '';
  for (let i = 0; i < active.length; i++) {
    const row = active.getLine(i);
    text += `${row.isWrapped ? '' : '\n'}${row.translateToString(true)}`;
  }
  return after ? text.split(after).slice(1).map((part) => part.split(/\[m\d+x\d+z\]/)[0]).join('\n') : text;
}
const nearMessage = (id) => onScreen(id) || (spec.footer ? onScreen().trimEnd().split('\n').slice(-spec.footer).join('\n') : '');
const answered = () => Date.now() - Date.parse(mock.requests.at(-1).at) > (spec.thinkMs ?? 0) + 900;
async function type(words, id, resume, line) {
  if (!resume || !terminal || terminal.ended || n % 4 === 0) await open(resume);
  terminal.child.stdin.write(`\x1b[200~${words.trim()}\x1b[201~`);
  await until(() => /Pasted/.test(onScreen()) || onScreen(id), 10_000);
  await until(() => terminal.quiet(400), 10_000);
  terminal.child.stdin.write('\r');
  await until(() => terminal.ended || (withMark(id).length && (spec.silent || shownIn(nearMessage(id), line)) && (spec.restless ? answered() : terminal.quiet(900))), 40_000);
  return { status: terminal.ended ? 1 : 0, stdout: nearMessage(id), stderr: '' };
}
const synaptome = async (...args) => {
  const r = await start(['node', `${PROGRAM}/synaptome.mjs`, '--home', DATA, ...args]);
  if (r.status !== 0) throw new Error(`synaptome ${args[0]}: ${r.stderr || r.stdout}`);
  return r.stdout;
};

const skill = (name, description, body) => write(`${HOME}/.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${description}\nlicense: MIT\n---\n\n# ${name}\n\n${body}\n`);
skill('database-migration', 'Write a safe SQL database migration for a table, with a way back. Use for schema changes, new columns, indexes and backfills.', '1. Read the current schema.\n2. Backfill in batches.\n3. Write the way back.');
skill('release-notes', 'Write release notes and a changelog for a new version from the list of commits.', '1. Group the commits by what changes for the user.\n2. Name breaking changes first.');
fs.mkdirSync(PROJECT, { recursive: true });
fs.cpSync('/opt/built', PROGRAM, { recursive: true });
for (const folder of ['opencode', 'kilo']) fs.cpSync(`/ready/${folder}`, `${HOME}/.config/${folder}`, { recursive: true });
spec.settings();
await synaptome('init');
await synaptome('inventory');
const { plan } = JSON.parse(await synaptome('--json', 'hosts', 'connect', spec.host, '--user', '--dry-run'));
await synaptome('hosts', 'connect', spec.host, '--user', '--yes', '--expect', plan.fingerprint);

const ASKS = [
  ['add a new column to the users table with a database migration', /database-migration/],
  ['write the release notes and the changelog for the new version from these commits', /release-notes/],
  ['צריך database migration שמוסיף עמודה לטבלת users', /database-migration/],
  ['escribe las release notes y el changelog de la nueva versión', /release-notes/],
];
const SIMPLE = [['thanks', /no skill needed/], ['תודה', /לא נדרש סקיל/]];
const GONE = /did not run: .* is gone/;
const mark = (n) => `[m${part}x${n}z]`;
const ask = (i) => ASKS[(i + Number(part)) % ASKS.length][0];
const skillFor = (i) => ASKS[(i + Number(part)) % ASKS.length][1];
const HELPERS = 4;
const inside = (i) => `[h${part}x${i}z]`;
const outside = (i) => `(case ${part}x${i}z)`;
const SUMMARY = ['Objective\n- Work on the users table.', 'Requirements\n- (none)', 'Decisions\n- (none)', 'Work State\n### Completed\n- (none)\n\n### Active\n- (none)\n\n### Blocked\n- (none)', 'Next Move\n1. (none)', 'Relevant Files\n(none)', 'Important Context\n- (none)'].map((x) => `## ${x}`).join('\n\n');
const answers = [
  { when: 'Return only the structured summary|CONTEXT CHECKPOINT COMPACTION|Create a\\s+handoff\\s+summary', text: SUMMARY, times: 9 },
  ...(spec.task ? Array.from({ length: HELPERS }, (_, i) => {
    const task = { tools: spec.task(`${ask(i)} ${inside(i)}`), times: 1 };
    const when = `case ${part}x${i}z`;
    return spec.load ? [{ when, tools: spec.load, times: 1 }, { when: spec.loaded, ...task }] : [{ when, ...task }];
  }).flat() : []),
];
const mock = await startMockModel({ port: PORT, host: '127.0.0.1', answers, thinkMs: spec.thinkMs });
const CONTEXT = 'Synaptome matched';
const withMark = (id) => mock.requests.filter((r) => JSON.stringify(r.body ?? '').includes(id)).map((r) => JSON.stringify(r.body));
const nextTo = (body, id, before = 0) => body.slice(Math.max(0, body.lastIndexOf(id) - before - 4000), body.lastIndexOf(id) + 4000).includes(CONTEXT);

function keptLine(id) {
  for (const f of fs.readdirSync(spec.keptIn, { recursive: true }).filter((x) => x.endsWith('.db'))) {
    const db = new DatabaseSync(path.join(spec.keptIn, f), { readOnly: true });
    try {
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
        for (const row of db.prepare(`SELECT * FROM "${name}"`).all()) {
          const text = Object.values(row).filter((v) => typeof v === 'string').join(' ');
          if (text.includes(id) && /"line":"Synaptome/.test(text)) return /"line":"(Synaptome[^"]*)"/.exec(text)[1];
        }
    } finally {
      db.close();
    }
  }
  return '';
}

let n = 0;
async function send(kind, text, line, { resume = false, context = true, also = async () => null } = {}) {
  const id = mark(++n);
  const words = `${text} ${id}`;
  const t0 = Date.now();
  const r = spec.screen ? await type(words, id, resume, line) : await start(spec.command(words, resume));
  const output = plain(`${r.stdout}${r.stderr}`);
  const bodies = withMark(id);
  const shown = spec.silent ? line !== GONE || bodies.some((b) => GONE.test(b)) : shownIn(spec.keptIn ? keptLine(id) : output, line);
  const why = r.status !== 0 ? `the agent ended with ${r.status ?? r.signal}`
    : !bodies.length ? 'the model got no request with this message'
    : !shown ? (spec.silent ? 'the agent was not told that Synaptome did not run' : 'the line of this message was not shown')
    : context !== bodies.some((b) => nextTo(b, id, words.length)) ? `the context was ${context ? 'missing' : 'added'}`
    : await also();
  console.log(`@@${JSON.stringify({ id, kind, ok: !why, why, ms: Date.now() - t0, line: spec.silent ? '' : shown, output: why ? (output.trim() || (spec.screen ? onScreen().replace(/\n\s*\n+/g, '\n') : '')).slice(-900) : undefined })}`);
}
const times = async (count, fn) => { for (let i = 0; i < count; i++) await fn(i); };

const KINDS = {
  new: () => times(18, (i) => send('new', ask(i), skillFor(i))),
  resumed: () => times(12, (i) => send('resumed', ask(i), skillFor(i), { resume: true })),
  simple: () => times(6, (i) => send('simple', ...SIMPLE[i % SIMPLE.length], { resume: i > 2, context: false })),
  locked: async () => {
    const holder = spawn('node', ['-e', `const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(${JSON.stringify(`${DATA}/synaptome.db`)});d.exec('BEGIN EXCLUSIVE');console.log('held');setInterval(()=>{},1000)`]);
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    await times(4, (i) => send('locked', ask(i), skillFor(i)));
    holder.kill();
    await new Promise((resolve) => holder.once('exit', resolve));
  },
  missing: async () => {
    fs.renameSync(PROGRAM, `${PROGRAM}.gone`);
    await times(4, (i) => send('missing', ask(i), GONE, { context: false }));
    fs.renameSync(`${PROGRAM}.gone`, PROGRAM);
  },
  helper: async () => {
    if (!spec.task) return;
    await send('new', ask(0), skillFor(0));
    await times(HELPERS, (i) => send('helper', `${ask(i)} ${outside(i)}`, skillFor(i), { resume: true, also: async () => (await until(() => withMark(inside(i)).some((b) => !b.includes(outside(i)) && nextTo(b, inside(i))), 10_000) ? null : 'the helper got no context') }));
  },
  compacted: async () => {
    await send('new', ask(0), skillFor(0));
    const used = Math.max(...withMark(mark(n)).map((body) => body.length)) / 4;
    spec.narrow(Math.round(used + (spec.room ?? 6000)));
    if (!spec.compact) await closeTerminal();
    const before = mock.requests.length;
    await send('compacted', `${ask(1)}\n${'The table holds one row for each user. '.repeat(spec.filler ?? 1100)}\n`, skillFor(1), { resume: true });
    if (spec.compact) {
      terminal.child.stdin.write(spec.compact);
      await until(() => terminal.quiet(400), 5000);
      terminal.child.stdin.write('\r');
      await until(() => summarized() && terminal.quiet(1500), 30_000);
    }
    function summarized() { return mock.requests.slice(before).some((q) => !q.body?.tools?.length || q.answer?.text === SUMMARY); }
    await send('compacted', ask(2), skillFor(2), { resume: true, also: async () => (summarized() ? null : 'the agent did not compact the session') });
    spec.narrow(WIDE);
  },
};
for (const [name, fn] of Object.entries(KINDS)) if (!only || only === name) await fn();
if (process.env.LAB_REQUESTS) fs.writeFileSync(process.env.LAB_REQUESTS, JSON.stringify(mock.requests));
console.log(`requests ${mock.requests.length}`);
await mock.close();
process.exit(0);
