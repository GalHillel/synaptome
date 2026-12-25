import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Db, PRODUCT, openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { loadHosts } from '@synaptome/hosts';
import { noteHook } from '../src/hook';
import { outsideFolder } from '../src/hook-state';
import { wordsIn, worthRouting } from '../src/hook-text';
import { statusLine } from '../src/hook-status';

vi.setConfig({ testTimeout: 60_000 });
const BIN = path.resolve(import.meta.dirname, '..', 'bin', `${PRODUCT.bin}.mjs`);
let base: string;
let home: string;
let env: Record<string, string | undefined>;

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-hook-test-'));
  home = path.join(base, 'home');
  fs.mkdirSync(path.join(base, 'tmp'));
  env = { ...process.env, SYNAPTOME_CLAUDE_ROOT: path.join(base, 'no-claude'), TMPDIR: path.join(base, 'tmp'), TEMP: path.join(base, 'tmp'), TMP: path.join(base, 'tmp') };
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

const hook = (args: string[], payload: unknown, extra: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [BIN, '--home', home, 'hook', ...args], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env: { ...env, ...extra } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const prompt = (session: string, text = 'Write integration tests for the payment webhook handler') => ({ session_id: session, hook_event_name: 'UserPromptSubmit', cwd: base, prompt: text });
const doctor = () => JSON.parse(spawnSync(process.execPath, [BIN, '--home', home, '--json', 'doctor', 'host', base], { encoding: 'utf8', env: { ...env } as any }).stdout);

describe('a prompt hook that cannot run', () => {
  it('tells the person why on every message, and never stops the prompt', () => {
    const first = hook(['user-prompt'], prompt('a'));
    expect(first.code).toBe(0);
    const said = JSON.parse(first.out);
    expect(said.systemMessage).toContain(home);
    expect(said.systemMessage).toMatch(/missing.*synaptome doctor/s);
    expect(said.hookSpecificOutput).toBeUndefined();
    expect(hook(['user-prompt'], prompt('a'))).toEqual(first);
    expect(JSON.parse(hook(['user-prompt'], prompt('a', 'כתוב בדיקות אינטגרציה לשרת התשלומים')).out).systemMessage).toBe('Synaptome לא רץ: הנתונים חסרים. synaptome doctor');
    expect(fs.existsSync(home)).toBe(false);
    expect(doctor().findings.find((f: any) => f.code === 'hook-failed')?.message).toMatch(/missing/);
  });

  it.each(loadHosts().hosts.filter((h) => h.hooks).map((h) => [h.id, (h.hooks!.user ?? h.hooks!.project)!.contract] as const))('never stops %s, whatever is broken', (id, contract) => {
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, 'synaptome.db'), 'not a database');
    const flag = { 'plain-stdout': ['--plain'], 'inject-steps': ['--steps'], 'after-tool': ['--later'] }[contract as string] ?? [];
    const { code, out } = hook(['user-prompt', '--host', id, ...flag], prompt('a'));
    expect(code).toBe(0);
    if (contract !== 'plain-stdout' && out.trim()) expect(JSON.parse(out).decision).toBeUndefined();
  });

  it('names a version that does not fit, also for hosts that read plain text', () => {
    openSystem(home)!.close();
    const db = new Db(path.join(home, PRODUCT.dbFile));
    db.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'later', '2030-01-01')");
    db.close();
    expect(JSON.parse(hook(['user-prompt'], prompt('a')).out).systemMessage).toMatch(/newer version/);
    expect(hook(['user-prompt', '--host', 'kiro', '--plain'], prompt('c')).out).toMatch(/^Synaptome .*newer version/);
    expect(hook(['user-prompt', '--host', 'kiro', '--plain'], prompt('c')).out).toBe('');
    expect(JSON.parse(hook(['user-prompt', '--host', 'devin'], prompt('d')).out)).toEqual({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: expect.stringMatching(/newer version/) } });
    expect(hook(['user-prompt', '--host', 'devin'], prompt('d')).out).toBe('');
  });

  it('says that the database is busy, and tells an agent without a line for the person only when it lasts', () => {
    openSystem(home)!.close();
    const db = new Db(path.join(home, PRODUCT.dbFile));
    db.raw.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('x', '1', '2030-01-01')");
    db.raw.exec('COMMIT');
    db.seize();
    const once = hook(['user-prompt'], prompt('a'));
    const plain = [1, 2].map(() => hook(['user-prompt', '--host', 'kiro', '--plain'], prompt('a')).out);
    db.close();
    expect(once.code).toBe(0);
    expect(JSON.parse(once.out)).toEqual({ systemMessage: 'Synaptome did not run: its database is busy. synaptome doctor' });
    expect(plain).toEqual(['', expect.stringMatching(/chose no skills for this request.*busy/)]);
  });
});

describe('a prompt hook that fails while it chooses', () => {
  it('hands over what it chose when only the measurement cannot be stored', () => {
    const sys = openSystem(home)!;
    upsertCapability(sys, { id: 't.webhook-tests', name: 'webhook-tests', description: 'Write integration tests for payment webhook handlers.', kind: 'skill', domain: 'testing', entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(sys, 't.webhook-tests', [{ path: 'SKILL.md', size: 0, content: '---\nname: webhook-tests\ndescription: Write integration tests for payment webhook handlers.\n---\n\nWrite them.' }]) });
    sys.close();
    expect(JSON.parse(hook(['user-prompt'], prompt('a')).out).hookSpecificOutput.additionalContext).toContain('t.webhook-tests');
    const db = new Db(path.join(home, PRODUCT.dbFile));
    db.raw.exec("CREATE TRIGGER no_update BEFORE UPDATE ON route_decisions BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
    db.close();
    expect(JSON.parse(hook(['user-prompt'], prompt('b')).out).hookSpecificOutput.additionalContext).toContain('t.webhook-tests');
    expect(fs.readFileSync(path.join(home, 'logs', 'hook.log'), 'utf8')).toMatch(/problem .*not measured.*disk is full/);
  });

  it('hands over what it chose while another process keeps the database locked', () => {
    const sys = openSystem(home)!;
    upsertCapability(sys, { id: 't.webhook-tests', name: 'webhook-tests', description: 'Write integration tests for payment webhook handlers.', kind: 'skill', domain: 'testing', entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(sys, 't.webhook-tests', [{ path: 'SKILL.md', size: 0, content: '---\nname: webhook-tests\ndescription: Write integration tests for payment webhook handlers.\n---\n\nWrite them.' }]) });
    sys.close();
    const db = new Db(path.join(home, PRODUCT.dbFile));
    db.raw.exec('BEGIN IMMEDIATE');
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('x', '1', '2030-01-01')");
    const told = [hook(['user-prompt'], prompt('a')), hook(['user-prompt'], prompt('a'))].map((r) => JSON.parse(r.out).hookSpecificOutput.additionalContext);
    db.raw.exec('ROLLBACK');
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM route_decisions')!.n).toBe(0);
    db.close();
    for (const text of told) {
      expect(text).toContain('t.webhook-tests');
      expect(text).not.toMatch(/decision/);
    }
    expect(fs.readFileSync(path.join(home, 'logs', 'hook.log'), 'utf8')).toMatch(/problem .*decision was not stored.*locked/);
  });

  it('says that the database is busy when it stays locked and nothing was chosen', () => {
    openSystem(home)!.close();
    const db = new Db(path.join(home, PRODUCT.dbFile));
    db.raw.exec('BEGIN IMMEDIATE');
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('x', '1', '2030-01-01')");
    const once = hook(['user-prompt'], prompt('a'));
    db.raw.exec('ROLLBACK');
    db.close();
    expect(once.code).toBe(0);
    expect(JSON.parse(once.out)).toEqual({ systemMessage: 'Synaptome did not run: its database is busy. synaptome doctor' });
  });

  it('names any other error on every message', () => {
    openSystem(home)!.close();
    const db = new Db(path.join(home, PRODUCT.dbFile));
    db.raw.exec('PRAGMA foreign_keys=OFF; DROP TABLE route_decisions');
    db.close();
    expect(JSON.parse(hook(['user-prompt'], prompt('a')).out).systemMessage).toMatch(/route_decisions.*synaptome doctor/s);
    expect(JSON.parse(hook(['user-prompt'], prompt('a')).out).systemMessage).toMatch(/route_decisions/);
    expect(hook(['user-prompt', '--host', 'kiro', '--plain'], prompt('b')).out).toMatch(/^Synaptome .*route_decisions/);
  });
});

describe('what the hook reads', () => {
  it('says that a request could not be read, and logs each one', () => {
    openSystem(home)!.close();
    expect(JSON.parse(hook(['user-prompt'], '{"prompt": "never fin').out).systemMessage).toMatch(/did not run.*could not be read.*synaptome doctor/s);
    for (const input of ['', 'null']) expect(hook(['user-prompt'], input)).toMatchObject({ code: 0, out: expect.stringMatching(/could not be read/), err: '' });
    expect(hook(['observe'], 'no json')).toEqual({ code: 0, out: '', err: '' });
    expect(fs.readFileSync(path.join(home, 'logs', 'hook.log'), 'utf8').match(/problem .*could not be read/g)).toHaveLength(4);
  });

  it('keeps letters that are split between two reads', async () => {
    openSystem(home)!.close();
    const project = path.join(base, 'פרויקט');
    const bytes = Buffer.from(JSON.stringify({ session_id: 's', hook_event_name: 'SessionStart', cwd: project }));
    const cut = bytes.indexOf(Buffer.from('פ')) + 1;
    const child = spawn(process.execPath, [BIN, '--home', home, 'hook', 'observe'], { env: env as any, stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin.write(bytes.subarray(0, cut));
    await new Promise((r) => setTimeout(r, 1500));
    child.stdin.end(bytes.subarray(cut));
    await new Promise((r) => child.on('close', r));
    const spool = fs.readdirSync(path.join(home, 'spool'), { recursive: true }).map(String).map((f) => path.join(home, 'spool', f)).filter((f) => fs.statSync(f).isFile());
    expect(spool.map((f) => fs.readFileSync(f, 'utf8')).join('')).toContain(JSON.stringify(project).slice(1, -1));
  });

  it('does not wait for a host that keeps its side open', async () => {
    openSystem(home)!.close();
    const run = async (text: string) => {
      const child = spawn(process.execPath, [BIN, '--home', home, 'hook', 'user-prompt'], { env: { ...env, SYNAPTOME_HOOK_INPUT_MS: '1000' } as any, stdio: ['pipe', 'ignore', 'ignore'] });
      child.stdin.write(text);
      const code = await Promise.race([new Promise((r) => child.on('close', r)), new Promise((r) => setTimeout(() => r('still waiting'), 15_000))]);
      child.kill();
      return code;
    };
    expect(await run(JSON.stringify(prompt('a', 'thanks')))).toBe(0);
    expect(await run('{"prompt": "never fin')).toBe(0);
  });

  it('routes short tasks in scripts that need fewer letters, and still skips short replies', () => {
    for (const t of ['בנה לי אתר', '写一个网站', 'ウェブサイトを作って', '웹사이트 만들어줘', 'build a site for me']) expect(worthRouting(t), t).toBe(true);
    for (const t of ['/etc/nginx/nginx.conf returns a 502', '/src/app.ts is slow, make it faster', '// this comment is wrong, fix it']) expect(worthRouting(t), t).toBe(true);
    for (const t of ['/review the last change', '/team:plan-phase 3', '/mcp__docs__search a long question', 'thanks', 'yes please', 'ok', 'תודה', 'כן', '好的', '/compact', '/בנה לי אתר']) expect(worthRouting(t), t).toBe(false);
  });

  it('counts the words of a task that is written without spaces', () => {
    expect(wordsIn('build a site for me')).toBe(5);
    expect(wordsIn('בנה לי אתר')).toBe(3);
    expect(wordsIn('웹사이트 만들어줘')).toBe(2);
    expect(wordsIn('写'.repeat(500))).toBe(250);
  });

  it('takes the options that connected hosts pass, in a source checkout too', () => {
    openSystem(home)!.close();
    expect(hook(['user-prompt', '--host', 'codex', '--plain'], prompt('a', 'thanks'))).toEqual({ code: 0, out: '', err: '' });
    expect(hook(['status-line', '--wrap', Buffer.from('echo theirs').toString('base64url')], { session_id: 'z' }).out).toMatch(/^theirs │ Synaptome/);
  });
});

describe('the hook log', () => {
  it('keeps every line when several hooks write at once, and stays small', async () => {
    fs.mkdirSync(home, { recursive: true });
    await Promise.all(Array.from({ length: 40 }, (_, i) => noteHook(home, 'problem', `failure ${i}`)));
    const file = path.join(home, 'logs', 'hook.log');
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(40);
    fs.appendFileSync(file, `${'x'.repeat(400)}\n`.repeat(1000));
    await noteHook(home, 'problem', 'the last one');
    const text = fs.readFileSync(file, 'utf8');
    expect(text.length).toBeLessThan(200_000);
    expect(text).toMatch(/the last one\n$/);
  });

  it('shows a problem in the status line, and not a decision', async () => {
    openSystem(home)!.close();
    await noteHook(home, 'note', 'not placed as project skills: acme.one (audit tier C)');
    expect(statusLine(home, null)).not.toMatch(/problem/);
    await noteHook(home, 'problem', 'placing project skills failed: disk full');
    expect(statusLine(home, null)).toMatch(/hook problem · run: synaptome doctor host/);
    const findings = doctor().findings;
    expect(findings.find((f: any) => f.code === 'hook-failed').message).toContain('disk full');
    expect(findings.find((f: any) => f.code === 'hook-note').message).toContain('audit tier C');
  });
});

describe('a status line of the person', () => {
  const wrapped = (command: string) => hook(['status-line', '--wrap', Buffer.from(command).toString('base64url')], { session_id: 'z' }).out.trimEnd().split('\n');

  it('runs in the shell it was written for and keeps every line', () => {
    openSystem(home)!.close();
    const lines = wrapped('printf "%s\\n" "$((1 + 1)) first" second');
    expect(lines[0]).toMatch(/^2 first │ Synaptome/);
    expect(lines[1]).toBe('second');
  });

  it('is reported when it fails', () => {
    openSystem(home)!.close();
    expect(wrapped('echo broken >&2; exit 3')[0]).toMatch(/^Synaptome/);
    expect(fs.readFileSync(path.join(home, 'logs', 'hook.log'), 'utf8')).toMatch(/note your status line .*broken/);
  });
});

it('the shared folder of the hook is not used when it is a link', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-shared-'));
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
  try {
    const dir = outsideFolder()!;
    expect(path.dirname(dir)).toBe(temp);
    fs.rmdirSync(dir);
    const target = path.join(temp, 'target');
    fs.mkdirSync(target);
    fs.symlinkSync(target, dir, 'junction');
    expect(outsideFolder()).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
