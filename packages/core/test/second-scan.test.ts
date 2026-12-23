import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Db, MIGRATIONS, appendSpool, collectHostEvents, defaultClaudeRoot, emit, ftsQuery, listCapabilities, migrate, notify, openSystem, overview, purgeHistory, recentEvents, resolveHome, setSetting, spoolDir, storageProblem, tempSystem,
  upsertCapability,
} from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => {
  vi.unstubAllEnvs();
  sys.dispose();
});
const skill = (id: string, description: string, body = '') => upsertCapability(sys, { id, name: id, description, kind: 'skill', domain: 'docs', tags: [], entryFile: 'SKILL.md' } as any, { status: 'approved', body });
const before23 = (db: Db) => {
  db.raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  for (const m of MIGRATIONS.filter((x) => x.version < 23)) {
    db.raw.exec(m.sql);
    db.run('INSERT INTO schema_migrations VALUES (?,?,?)', m.version, m.name, '2026-11-11T00:00:00Z');
  }
};

describe('the upgrade', () => {
  it('takes back trust that rested on a repository a registry entry only stated, and keeps the one its namespace proves', () => {
    const db = new Db(path.join(sys.home, 'registry.db'));
    before23(db);
    db.run("INSERT INTO sources (id, kind, title, official, created_at) VALUES ('mcp-registry','registry','r',1,'2026-11-11')");
    for (const [id, key] of [['stated', 'domain:evil.example'], ['proven', 'github:anthropics']]) {
      db.run("INSERT INTO candidates (id, source_id, external_id, kind, name, publisher, repo, publisher_key, publisher_verified, state, raw, first_seen_at, last_seen_at) VALUES (?,'mcp-registry',?,'mcp-server',?,'x','anthropics/x',?,1,'registered','{}','2026-11-11','2026-11-11')", id, id, id, key);
      db.run("INSERT INTO capabilities (id, schema_version, name, description, kind, domain, category, tags, origin, status, trust, candidate_id, record, created_at, updated_at) VALUES (?,1,?,'d','mcp-server','docs','x','[]','{}','approved','OFFICIAL_VERIFIED',?,'{}','2026-11-11','2026-11-11')", id, id, id);
    }
    migrate(db);
    expect(db.all('SELECT id, trust FROM capabilities ORDER BY id')).toEqual([{ id: 'proven', trust: 'OFFICIAL_VERIFIED' }, { id: 'stated', trust: 'UNKNOWN' }]);
    db.close();
  });

  it('makes words inside old text without spaces findable', () => {
    const db = new Db(path.join(sys.home, 'words.db'));
    before23(db);
    db.run("INSERT INTO capabilities_fts (rowid, id, name, description, tags, body) VALUES (1,'a','a','用于审查数据库代码的技能','','')");
    migrate(db);
    expect(db.all('SELECT id FROM capabilities_fts WHERE capabilities_fts MATCH ?', ftsQuery('数据库'))).toEqual([{ id: 'a' }]);
    db.close();
  });
});

it.each([['用于审查数据库代码的技能', '数据库'], ['スキルはデータベースを確認します', 'データベース'], ['ทักษะสำหรับตรวจสอบฐานข้อมูล', 'ฐานข้อมูล']])('a word inside a sentence without spaces is found: %s', (description, word) => {
  skill('c.words', description);
  skill('c.body', 'plain', description);
  expect(listCapabilities(sys, { q: word }).items.map((c) => c.id).sort()).toEqual(['c.body', 'c.words']);
});

describe('a database that cannot be used is closed again', () => {
  it('a file that is not a database can be removed right after the error', () => {
    const file = path.join(sys.home, 'other.db');
    fs.writeFileSync(file, 'not a database at all, only text '.repeat(40));
    const close = vi.spyOn(Object.getPrototypeOf(sys.db.raw), 'close');
    expect(() => new Db(file)).toThrow();
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
  });

  it('also when the home was moved and its records cannot be updated', () => {
    const home = path.join(sys.home, 'moved');
    const first = openSystem(home);
    first.db.run("CREATE TRIGGER no_change BEFORE UPDATE ON capabilities BEGIN SELECT RAISE(ABORT, 'refused'); END");
    upsertCapability(first, { id: 'a.b', name: 'b', description: 'd', kind: 'skill', domain: 'docs', tags: [], entryFile: 'SKILL.md' } as any, { snapshotPath: path.join(home, 'store', 'x'), contentHash: 'h' });
    first.close();
    const next = `${home}-2`;
    fs.renameSync(home, next);
    const close = vi.spyOn(Object.getPrototypeOf(sys.db.raw), 'close');
    expect(() => openSystem(next)).toThrow(/refused/);
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
  });
});

describe('places given in the environment', () => {
  it.each([['HOME', () => resolveHome()], ['CLAUDE_ROOT', () => defaultClaudeRoot()]])('SYNAPTOME_%s must be absolute, so it is the same place from every folder', (name, read) => {
    vi.stubEnv(`SYNAPTOME_${name}`, path.join('rel', 'x'));
    expect(read).toThrow(/must be an absolute path/);
    vi.stubEnv(`SYNAPTOME_${name}`, sys.home);
    expect(read()).toBe(sys.home);
  });
});

it.each(['COM¹.md', 'lpt³', 'CONIN$', 'conout$.txt'])('%s is refused as a file name, because Windows keeps it for a device', (name) => {
  expect(storageProblem([name])).toMatch(/every system can store/);
});
it('names that only look like a device are stored', () => {
  expect(storageProblem(['common.md', 'conin.md', 'com¹0.md'])).toBeNull();
});

it('connecting a host is recorded as an action of Synaptome, a session as something observed', () => {
  emit(sys.db, 'host.connected', 'x', {});
  emit(sys.db, 'host.session-start', 's', {});
  expect(Object.fromEntries(recentEvents(sys.db, 5).map((e) => [e.type, e.provenance]))).toMatchObject({ 'host.connected': 'RECORDED', 'host.session-start': 'OBSERVED' });
});

it('an inventory event without details does not break the overview', () => {
  emit(sys.db, 'inventory.indexed');
  expect(overview(sys).inventory).toMatchObject({ indexed: 0, flagged: 0 });
});

it('a spool file that cannot be deleted is counted once, also after days', () => {
  appendSpool(sys.home, { ts: '2026-11-17T00:00:00.000Z', sid: 's1', host: 'codex', ev: 'prompt', offered: [] });
  const keep = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
    throw Object.assign(new Error('in use'), { code: 'EBUSY' });
  });
  try {
    expect(collectHostEvents(sys).records).toBe(1);
    const [name] = fs.readdirSync(spoolDir(sys.home)).filter((f) => f.startsWith('claimed-'));
    const old = name.replace(/^(claimed-\d+-)\d+/, `$1${Date.now() - 3 * 864e5}`);
    fs.renameSync(path.join(spoolDir(sys.home), name), path.join(spoolDir(sys.home), old));
    sys.db.run('UPDATE collected_spools SET name = ?, at = ?', old, new Date(Date.now() - 3 * 864e5).toISOString());
    expect(collectHostEvents(sys).records).toBe(0);
    expect(collectHostEvents(sys).records).toBe(0);
  } finally {
    keep.mockRestore();
  }
});

describe('a purge', () => {
  it('removes the approval requests of the runs it removes', () => {
    sys.db.run("INSERT INTO workflow_runs (id, workflow_id, definition, inputs, status, created_at, updated_at) VALUES ('r1', 'w', '{}', '{}', 'succeeded', '2026-01-01', '2026-01-01')");
    notify(sys, { level: 'action', kind: 'workflow.approval', subject: 'r1', title: 'Approve', body: 'input ACME-7731' });
    notify(sys, { level: 'action', kind: 'workflow.approval', subject: 'r2', title: 'Approve', body: 'other' });
    expect(purgeHistory(sys, { kinds: ['workflows'] }).removed).toMatchObject({ workflow_runs: 1, notifications: 1 });
    expect(sys.db.all('SELECT subject FROM notifications')).toEqual([{ subject: 'r2' }]);
  });

  it('with a date also reaches session records that still wait to be collected', () => {
    for (const at of ['2026-01-02', '2026-11-17']) appendSpool(sys.home, { ts: `${at}T00:00:00.000Z`, sid: at, host: 'codex', ev: 'prompt', offered: [] });
    purgeHistory(sys, { kinds: ['sessions'], before: '2026-06-01' });
    collectHostEvents(sys);
    expect(sys.db.all('SELECT session_id FROM host_events')).toEqual([{ session_id: '2026-11-17' }]);
  });

  it('keeps a kept task of several lines in the brief whole', () => {
    const task = 'Do this:\n- one\n- two';
    const add = (text: string, at: string) => sys.db.run("INSERT INTO route_decisions (task, origin, strategy, analysis, selected, excluded, gaps, created_at) VALUES (?, 'hook', 'e', '{}', '[]', '[]', '[]', ?)", text, at);
    add(task, '2026-11-17');
    add('old one', '2026-01-01');
    const dir = path.join(sys.paths.forge, 'x');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'BRIEF.md'), `# x\n\n## Tasks that hit this gap\n- old one\n- ${task}\n\n## Existing alternatives\n- none`);
    purgeHistory(sys, { kinds: ['routing'], before: '2026-06-01' });
    expect(fs.readFileSync(path.join(dir, 'BRIEF.md'), 'utf8')).toBe(`# x\n\n## Tasks that hit this gap\n- ${task}\n\n## Existing alternatives\n- none`);
  });
});

describe('settings with a form of their own', () => {
  const rule = { id: 'a', when: { publisher: 'x' }, effect: 'deny' };
  it.each([[[null, 5]], [[{ ...rule, effect: 'maybe' }]], [[{ ...rule, when: {} }]], [[{ ...rule, id: '' }]], ['x']])('policy.rules refuses %j', (value) => {
    expect(() => setSetting(sys.db, 'policy.rules', value)).toThrow();
  });
  it('good rules and an absolute project are stored', () => {
    setSetting(sys.db, 'policy.rules', [rule]);
    setSetting(sys.db, 'hosts.claudeProject', sys.home);
    setSetting(sys.db, 'hosts.claudeProject', '');
    expect(sys.settings().policy.rules).toEqual([rule]);
    expect(() => setSetting(sys.db, 'hosts.claudeProject', '../x')).toThrow(/absolute/);
  });
});
