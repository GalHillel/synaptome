import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LEGACY, PRODUCT, type Sys, openSystem, setSetting, upsertCapability, writeSnapshot } from '@synaptome/core';
import { mcpSession, runDemo } from '../src/demo';

vi.setConfig({ testTimeout: 90_000 });
const BIN = path.resolve(import.meta.dirname, '../bin/synaptome.mjs');
let root: string;
let home: string;
const withSys = <T>(fn: (sys: Sys) => T, at = home): T => {
  const sys = openSystem(at)!;
  try {
    return fn(sys);
  } finally {
    sys.close();
  }
};
const syn = (args: string[], env: Record<string, string> = {}, at = home) => {
  const r = spawnSync(process.execPath, [BIN, '--home', at, '--json', ...args], { encoding: 'utf8', timeout: 60_000, input: '', env: { ...process.env, SYNAPTOME_CLAUDE_ROOT: path.join(root, 'no-claude'), ...env } });
  return { code: r.status, json: JSON.parse(r.stdout || 'null'), err: r.stderr };
};
const write = (name: string, text: string) => {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const candidate = (sys: Sys, id: string, source: string, rank = 1) =>
  sys.db.run("INSERT INTO candidates(id, source_id, external_id, kind, name, description, state, rank, first_seen_at, last_seen_at) VALUES (?,?,?,'skill',?,'made up','queued',?,?,?)", id, source, id, id, rank, new Date().toISOString(), new Date().toISOString());
const source = (sys: Sys, id: string) => sys.db.run("INSERT INTO sources(id, kind, title, created_at) VALUES (?,'fixture',?,?)", id, id, new Date().toISOString());

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-batch-'));
  home = path.join(root, 'home');
  withSys((sys) => {
    for (const name of ['first', 'second']) upsertCapability(sys, { id: `t.${name}`, name, description: `The ${name} one`, kind: 'skill', entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(sys, `t.${name}`, [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: The ${name} one\n---\nText\n`, size: 60 }]) });
  });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('an id nobody has', () => {
  it.each([[['workflow', 'history', 'nosuch']], [['evalset', 'show', 'nosuch.cap']], [['source', 'show', 'nosuch']], [['supersede', 'nosuch', '--by', 't.first']], [['supersede', 't.first', '--by', 'nosuch']]])('%j: exit 4', (args) => {
    const r = syn(args);
    expect(r.code).toBe(4);
    expect(r.json.error.message).toMatch(/nosuch/);
  });

  it('a capability without cases still shows an empty set', () => {
    expect(syn(['evalset', 'show', 't.first'])).toMatchObject({ code: 0, json: { cases: [] } });
  });
});

describe('a JSON file given on the command line', () => {
  const commands: [string, (file: string) => string[]][] = [
    ['policy rules', (f) => ['policy', 'set-rules', f]],
    ['a connector document', (f) => ['source', 'check-doc', f]],
    ['evaluation cases', (f) => ['evalset', 'import', 't.first', f]],
    ['a host manifest', (f) => ['hosts', 'add', f, '--check']],
    ['a workflow', (f) => ['workflow', 'validate', f]],
  ];
  it.each(commands)('%s: missing is exit 4, broken or of the wrong shape is exit 2, a byte order mark is fine', (_, args) => {
    expect(syn(args(path.join(root, 'missing.json')))).toMatchObject({ code: 4, json: { error: { message: expect.stringMatching(/missing\.json/) } } });
    expect(syn(args(write('broken.json', '{ "a": ')))).toMatchObject({ code: 2, json: { error: { message: expect.stringMatching(/broken\.json is not valid JSON/) } } });
    expect(syn(args(write('text.json', '"text"')))).toMatchObject({ code: 2, json: { error: { message: expect.stringMatching(/must hold a JSON/) } } });
    expect(syn(args(write('bom.json', '\uFEFF{ "a": ')))).toMatchObject({ code: 2 });
    for (const text of ['[]', '{}']) expect(JSON.stringify(syn(args(write('marked.json', `\uFEFF${text}`))).json)).not.toMatch(/is not valid JSON/);
  });
});

describe('a command that does several things', () => {
  it('evaluate --next reports a failure in the exit code and keeps the results', () => {
    const at = path.join(root, 'evaluate');
    withSys((sys) => {
      source(sys, 'github');
      for (const id of ['c-1', 'c-2']) {
        candidate(sys, id, 'github');
        sys.db.run("UPDATE candidates SET repo='example/skills', path='a', ref=? WHERE id=?", 'a'.repeat(40), id);
      }
    }, at);
    const r = syn(['evaluate', '--next', '2'], {}, at);
    expect(r.code).toBe(1);
    expect(r.json).toMatchObject({ ok: false, reports: Array(2).fill({ candidateId: expect.any(String), error: expect.stringContaining('must not use the network') }) });
  });

  it('evaluation cases need a capability that exists, and a held-out case never comes from the run that wrote the skill', () => {
    expect(syn(['evalset', 'add', 'no.such-thing', '--prompt', 'two', '--must', 'x']).code).toBe(4);
    expect(syn(['evalset', 'import', 'no.such-thing', write('one.json', JSON.stringify([{ prompt: 'two', must: ['x'] }]))]).code).toBe(4);
    const author = 'model:x:author:1';
    withSys((sys) => {
      upsertCapability(sys, { id: 'forge.notes-x', name: 'notes-x', description: 'Notes', kind: 'skill', entryFile: 'SKILL.md' }, { status: 'registered' });
      const now = new Date().toISOString();
      sys.db.run('INSERT INTO forge_candidates(id, name, state, path, record, created_at, updated_at) VALUES (?,?,?,?,?,?,?)', 'f-notes-x', 'notes-x', 'drafted', root, JSON.stringify({ generatedBy: author }), now, now);
    });
    for (const id of ['f-notes-x', 'forge.notes-x']) expect(syn(['evalset', 'add', id, '--prompt', 'two', '--must', 'x', '--author', author, '--split', 'heldout']).code, id).toBe(3);
    expect(syn(['evalset', 'add', 'forge.notes-x', '--prompt', 'two', '--must', 'x']).code).toBe(0);
  });

  it('the demo ends when its server does not answer or writes something else', async () => {
    const serve = (name: string, text: string) => write(`${name}.mjs`, text);
    const run = (file: string, calls: Parameters<typeof mcpSession>[1]) => {
      vi.stubEnv('SYNAPTOME_LAUNCHER', file);
      return mcpSession(home, calls, 1_500).finally(() => vi.unstubAllEnvs());
    };
    const silent = serve('silent', 'setInterval(() => {}, 1000);');
    const t0 = Date.now();
    await expect(run(silent, async (ask) => void (await ask('tools/list')))).rejects.toThrow(/no answer to tools\/list/);
    expect(Date.now() - t0).toBeLessThan(15_000);
    const chatty = serve('chatty', "import readline from 'node:readline';\nconsole.log('hello');\nreadline.createInterface({ input: process.stdin }).on('line', (l) => console.log(JSON.stringify({ id: JSON.parse(l).id, result: 'yes' })));");
    let answer = '';
    await run(chatty, async (ask) => void (answer = await ask('tools/list')));
    expect(answer).toBe('yes');
  }, 40_000);

  it('evalset import says no when a case was rejected', () => {
    const file = write('cases.json', JSON.stringify([{ prompt: 'Write it', must: ['yes'] }, { prompt: '', must: ['yes'] }]));
    const r = syn(['evalset', 'import', 't.first', file]);
    expect(r.code).toBe(1);
    expect(r.json).toMatchObject({ ok: false, added: 1, rejected: [expect.anything()] });
  });

  it('hosts disconnect --all goes on after one it cannot do', () => {
    const at = path.join(root, 'hosts');
    withSys(() => undefined, at);
    const env = { SYNAPTOME_HOST_HOME: path.join(root, 'person') };
    const projects = ['a', 'b', 'c'].map((n) => path.join(root, 'projects', n));
    for (const p of projects) {
      fs.mkdirSync(p, { recursive: true });
      expect(syn(['hosts', 'connect', 'opencode', '--project', p, '--yes'], env, at).code).toBe(0);
    }
    const settings = path.join(projects[1], 'opencode.json');
    fs.writeFileSync(settings, Buffer.concat([fs.readFileSync(settings), Buffer.from([0xff, 0xfe, 0x0a])]));
    const r = syn(['hosts', 'disconnect', '--all'], env, at);
    expect(r.code).toBe(1);
    expect(r.json.ok).toBe(false);
    expect(r.json.failed).toHaveLength(1);
    expect(r.json.failed[0].error).toMatch(/not UTF-8/);
    expect(r.json.disconnected).toHaveLength(2);
    expect(fs.existsSync(path.join(projects[2], 'opencode.json'))).toBe(false);
  });

  it('candidates counts all of them, not the rows it read', () => {
    const at = path.join(root, 'many');
    withSys((sys) => {
      source(sys, 'big');
      sys.db.tx(() => { for (let i = 0; i < 620; i++) candidate(sys, `m-${i}`, 'big', i); });
      if (!sys.db.get("SELECT 1 FROM sources WHERE id='local-claude'")) source(sys, 'local-claude');
      candidate(sys, 'mine', 'local-claude', 9999);
    }, at);
    for (const extra of [[], ['--queue']]) {
      const r = syn(['candidates', '-n', '5', ...extra], {}, at).json;
      expect(r.total).toBe(620);
      expect(r.items.map((c: { id: string }) => c.id)).toEqual(['m-619', 'm-618', 'm-617', 'm-616', 'm-615']);
    }
    expect(syn(['candidates', '--local', '-n', '1'], {}, at).json).toMatchObject({ total: 621, items: [{ id: 'mine' }] });
  });

  it('a dry run of a real install says what would stop it', () => {
    fs.mkdirSync(path.join(root, 'claude'), { recursive: true });
    const env = { SYNAPTOME_CLAUDE_ROOT: path.join(root, 'claude') };
    const dry = () => syn(['install', 't.first', '--real', '--dry-run'], env).json;
    expect(dry()).toMatchObject({ wouldProceed: false, blockedBy: expect.stringMatching(/staged/) });
    expect(syn(['install', 't.first'], env).code).toBe(0);
    expect(dry()).toMatchObject({ wouldProceed: true });
    withSys((sys) => setSetting(sys.db, 'hosts.realInstallBudget', 0));
    expect(dry()).toMatchObject({ wouldProceed: false, blockedBy: expect.stringMatching(/budget/i) });
    expect(fs.existsSync(path.join(root, 'claude', 'skills'))).toBe(false);
  });
});

it('the demo stops at once and says why when its server cannot run', async () => {
  const dir = path.join(root, 'demo');
  vi.stubEnv('SYNAPTOME_LAUNCHER', write('dead.mjs', "process.stderr.write('the port of call is closed'); process.exit(3);\n"));
  try {
    const t0 = Date.now();
    await expect(runDemo(() => undefined, { dir })).rejects.toThrow(/server ended \(exit code 3\): the port of call is closed/);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(fs.existsSync(dir)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});

describe('a filter with a word that is not a value', () => {
  it.each([
    [['candidates', '--state', 'nosuch']], [['candidates', '--kind', 'nosuch']], [['skills', 'list', '--status', 'nosuch']], [['skills', 'list', '--sort', 'nosuch']],
    [['installs', '--status', 'nosuch']], [['sources', 'candidates', '--status', 'nosuch']], [['workflow', 'runs', '--status', 'nosuch']], [['evalset', 'show', 't.first', '--split', 'nosuch']],
  ])('%j is refused with the values there are', (args) => {
    const r = syn(args);
    expect(r.code).toBe(2);
    expect(r.json.error.message).toMatch(/nosuch/);
    expect(r.json.error.hint).toMatch(/\w+, \w+/);
  });

  it('every value there is stays accepted', () => {
    for (const args of [['candidates', '--state', 'queued', '--kind', 'skill'], ['skills', 'list', '--status', 'approved', '--tier', 'C', '--origin', 'discovered', '--sort', 'updated'], ['installs', '--status', 'installed'], ['workflow', 'runs', '--status', 'waiting']]) expect(syn(args).code, args.join(' ')).toBe(0);
  });
});

it('a host whose repair failed is not reported as repaired', () => {
  const at = path.join(root, 'cut-off');
  withSys(() => undefined, at);
  const project = path.join(root, 'cut-off-project');
  fs.mkdirSync(project);
  expect(syn(['hosts', 'connect', 'cursor', '--project', project, '--yes'], {}, at).code).toBe(0);
  const dir = path.join(at, 'connections');
  const file = path.join(dir, fs.readdirSync(dir)[0]!);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...record, status: 'applying', journal: [{ file: path.join(root, 'elsewhere.txt'), before: null, afterSha: 'x' }] }));
  const r = syn(['hosts', 'repair'], {}, at);
  expect(r.json).toMatchObject({ ok: false, recovered: [{ error: expect.any(String) }] });
  expect(r.code).toBe(1);
});

it('a rollback of a migration with --dry-run changes nothing', () => {
  const from = path.join(root, 'earlier-home');
  const to = path.join(root, 'later-home');
  withSys(() => undefined, from);
  fs.renameSync(path.join(from, PRODUCT.dbFile), path.join(from, LEGACY.dbFile));
  expect(syn(['migrate', '--from', from, '--to', to]).code).toBe(0);
  const tried = syn(['migrate', '--to', to, '--rollback', '--dry-run']);
  expect(tried.json).toMatchObject({ status: 'dry-run', to, changed: false });
  expect(fs.existsSync(path.join(to, PRODUCT.dbFile))).toBe(true);
  expect(syn(['migrate', '--to', to, '--rollback']).json).toMatchObject({ status: 'rolled-back' });
  expect(fs.existsSync(to)).toBe(false);
});

it('what migrate prints carries no control character from a folder name', () => {
  const r = syn(['migrate', '--from', path.join(root, 'old\u009b31mhome'), '--to', path.join(root, 'new-home')]);
  expect(r.code).toBe(4);
  const plain = spawnSync(process.execPath, [BIN, 'migrate', '--from', path.join(root, 'old\u009b31mhome'), '--to', path.join(root, 'new-home')], { encoding: 'utf8' });
  const json = spawnSync(process.execPath, [BIN, '--json', 'migrate', '--from', path.join(root, 'old\u009b31mhome'), '--to', path.join(root, 'new-home')], { encoding: 'utf8' });
  expect(plain.stderr).toMatch(/^error: /);
  for (const text of [plain.stderr, json.stdout]) expect(text).not.toMatch(/[\u0080-\u009f]/);
});
