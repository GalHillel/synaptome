import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Call, readOpenCode, readUsage, sumBy } from '../src/index';

const START = Date.UTC(2026, 11, 1);
let home: string;
let file: string;
let db: DatabaseSync;
let next = 0;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-opencode-'));
  file = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  next = 0;
  db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF;
    CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL, time_created INTEGER NOT NULL);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, data TEXT NOT NULL);`);
});
afterEach(() => {
  if (db.isOpen) db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const id = (kind: string) => `${kind}_${String(++next).padStart(7, '0')}`;
interface Used { input?: number; output?: number; reasoning?: number; read?: number; write?: number; cost?: number }
const tokens = ({ input = 10, output = 5, reasoning = 0, read = 100, write = 0 }: Used) => ({ input, output, reasoning, cache: { read, write } });
const insert = (table: string, row: Record<string, string | number | null>) =>
  db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
const session = (at = 0, parent: string | null = null) => {
  const name = id('ses');
  insert('session', { id: name, parent_id: parent, directory: '/work', title: 'a task', time_created: START + at });
  return name;
};
const message = (owner: string, at: number, steps: Used[], model = 'big') => {
  const name = id('msg');
  insert('message', { id: name, session_id: owner, time_created: START + at, data: JSON.stringify({ role: 'assistant', modelID: model, providerID: 'some', time: { created: START + at } }) });
  insert('part', { id: id('prt'), message_id: name, session_id: owner, time_created: START + at, data: JSON.stringify({ type: 'text', text: 'the words "step-finish" of an answer' }) });
  for (const used of steps) insert('part', { id: id('prt'), message_id: name, session_id: owner, time_created: START + at, data: JSON.stringify({ reason: 'stop', type: 'step-finish', tokens: tokens(used), cost: used.cost ?? 0.5 }) });
};
const newer = (owner: string, at: number, used: Used, model = 'big') =>
  insert('session_message', { id: id('msg'), session_id: owner, type: 'assistant', seq: next, time_created: START + at, data: JSON.stringify({ agent: 'build', model: { id: model, providerID: 'some' }, content: [], cost: used.cost ?? 0.5, tokens: tokens(used), time: { created: START + at } }) });
const outputs = (calls: Call[]) => calls.map((c) => c.output).sort((a, b) => a - b);

describe('calls in the database of OpenCode', () => {
  it('gives one call for each step, with reasoning as part of the output', () => {
    const owner = session();
    message(owner, 1000, [{ output: 5, reasoning: 20, write: 7 }, { output: 6 }]);
    const { calls, files, warnings } = readOpenCode([file]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      host: 'opencode', session: owner, project: '/work', at: new Date(START + 1000).toISOString(), model: 'big',
      input: 10, cacheRead: 100, cacheWrite: 7, longWrite: null, output: 25, reasoning: 20, helper: false, cost: 0.5,
    });
    expect([files, warnings]).toEqual([1, []]);
  });

  it('counts what a forked session copied only once, for the session that it was copied from', () => {
    const first = session(0);
    const fork = session(9000);
    for (const owner of [fork, first]) message(owner, 1000, [{ output: 5 }, { output: 5 }]);
    message(fork, 9500, [{ output: 8 }]);
    const { calls } = readOpenCode([file]);
    expect(outputs(calls)).toEqual([5, 5, 8]);
    expect(calls.filter((c) => c.session === first)).toHaveLength(2);
  });

  it('reads both forms of storage, and a call that is in both once', () => {
    const owner = session();
    newer(owner, 1000, { output: 5 });
    message(owner, 1000, [{ output: 5 }]);
    newer(owner, 2000, { output: 6 }, 'small');
    const { calls } = readOpenCode([file]);
    expect(outputs(calls)).toEqual([5, 6]);
    expect(calls.map((c) => c.model).sort()).toEqual(['big', 'small']);
  });

  it('marks the calls of helpers, and does not take a missing price for a free call', () => {
    const owner = session();
    message(session(5, owner), 1000, [{ cost: 0 }]);
    expect(readOpenCode([file]).calls).toMatchObject([{ helper: true, cost: null }]);
  });

  it('counts damaged rows, and leaves out a step that used nothing', () => {
    const owner = session();
    message(owner, 1000, [{ output: 5 }, { input: 0, output: 0, read: 0 }]);
    insert('part', { id: id('prt'), message_id: 'msg_0000002', session_id: owner, time_created: START, data: '{"type":"step-finish","tokens":' });
    message(owner, 2000, [{ output: -3 }]);
    expect(readOpenCode([file])).toMatchObject({ calls: [{ output: 5 }], skippedLines: 2 });
  });

  it('says when a database cannot be read or has another form, and changes nothing in it', () => {
    message(session(), 1000, [{}]);
    db.close();
    const before = fs.readFileSync(file);
    readOpenCode([file]);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    const other = path.join(home, 'other.db');
    const strange = new DatabaseSync(other);
    strange.exec('CREATE TABLE something (id TEXT)');
    strange.close();
    const broken = path.join(home, 'broken.db');
    fs.writeFileSync(broken, 'not a database');
    const { calls, warnings } = readOpenCode([other, broken]);
    expect(calls).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('other.db');
  });

  it('is found where the agent puts it, or where its settings say', async () => {
    message(session(), 1000, [{ output: 5 }]);
    db.close();
    expect((await readUsage({}, home)).calls).toMatchObject([{ host: 'opencode' }]);
    fs.renameSync(file, path.join(home, 'mine.db'));
    expect((await readUsage({}, home)).calls).toEqual([]);
    expect((await readUsage({ OPENCODE_DB: path.join(home, 'mine.db') }, home)).calls).toHaveLength(1);
    fs.mkdirSync(path.join(home, 'data', 'opencode'), { recursive: true });
    fs.renameSync(path.join(home, 'mine.db'), path.join(home, 'data', 'opencode', 'opencode-next.db'));
    expect((await readUsage({ XDG_DATA_HOME: path.join(home, 'data') }, home)).calls).toHaveLength(1);
  });
});

it('loses no call of 200 invented sessions with forks, helpers and both forms, and counts none twice', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const truth = new Map<string, { calls: number; tokens: number; unpriced: number; cents: number }>();
  const cents = (dollars: number) => Math.round(dollars * 10_000) / 100;
  let plain = 0;
  db.exec('BEGIN');
  const made: { name: string; at: number; rows: [number, Used[]][] }[] = [];
  for (let n = 0; n < 200; n++) {
    const from = n > 20 && random(4) === 0 ? made[random(made.length)]! : null;
    const at = n * 1_000_000;
    const name = session(at, !from && n > 5 && random(5) === 0 ? made[random(made.length)]!.name : null);
    const kept = from ? from.rows.slice(0, 1 + random(from.rows.length)) : [];
    const own: [number, Used[]][] = Array.from({ length: 1 + random(12) }, (_, i) => [at + 1 + i * 1000 + random(900), Array.from({ length: random(9) ? 1 : 2 }, () => ({ input: random(3000), output: 1 + random(900), reasoning: random(400), read: random(90_000), write: random(5000), cost: random(6) ? random(900) / 1000 : 0 }))]);
    const isNewer = !from && random(4) === 0;
    const rows = isNewer ? own.map(([when, [used]]): [number, Used[]] => [when, [used!]]) : [...kept, ...own];
    for (const [when, steps] of rows) {
      if (isNewer) newer(name, when, steps[0]!);
      else message(name, when, steps);
      plain += steps.length;
    }
    const mine = (isNewer ? rows : own).flatMap(([, steps]) => steps);
    truth.set(name, { calls: mine.length, tokens: mine.reduce((sum, u) => sum + u.input! + u.output! + u.reasoning! + u.read! + u.write!, 0), unpriced: mine.filter((u) => !u.cost).length, cents: cents(mine.reduce((sum, u) => sum + u.cost!, 0)) });
    if (!isNewer) made.push({ name, at, rows });
  }
  db.exec('COMMIT');
  const { calls } = readOpenCode([file]);
  const found = new Map(sumBy(calls, 'session').map((sum) => [sum.name.replace('opencode ', ''), { calls: sum.calls, tokens: sum.total, unpriced: sum.unpriced, cents: cents(sum.cost) }]));
  expect(found).toEqual(truth);
  expect(plain).toBeGreaterThan(calls.length * 1.1);
  expect(sumBy(calls, 'host')).toHaveLength(1);
});
