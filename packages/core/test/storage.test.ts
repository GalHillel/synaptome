import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS, Db, type EventRow, MIGRATIONS, DATABASE_VERSION, PRODUCT, assertMayChangeSetting, capabilitySkillName, emit, eventsSince, getCapability, getPath, getSettings, hashFiles, listCandidates, listCapabilities, migrate, notify, openSystem, readTree,
  recentEvents, setSetting, tempSystem, transitionCapability, upsertCapability, watchEvents, writeSnapshot,
} from '../src/index';

let sys: ReturnType<typeof tempSystem>;
let dir: string;
beforeEach(() => {
  sys = tempSystem();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-storage-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  sys.dispose();
  fs.rmSync(dir, { recursive: true, force: true });
});
const LAST = Math.max(...MIGRATIONS.map((m) => m.version));

function olderDatabase(): string {
  const file = path.join(dir, 'older.db');
  const db = new Db(file);
  migrate(db);
  db.raw.exec('CREATE TABLE rows_before (n INTEGER)');
  db.run('DELETE FROM schema_migrations WHERE version = ?', LAST);
  db.close();
  return file;
}

describe('upgrading the database', () => {
  it('two programs that start together both succeed, and each step runs once', () => {
    const file = path.join(dir, 'together.db');
    const a = new Db(file);
    const b = new Db(file);
    const tx = a.tx.bind(a);
    let second: number[] = [];
    vi.spyOn(a, 'tx').mockImplementationOnce((fn) => {
      second = migrate(b).applied;
      return tx(fn);
    });
    expect(migrate(a).applied).toEqual([]);
    expect(second).toHaveLength(MIGRATIONS.length);
    a.close();
    b.close();
  });

  it('the copy made before an upgrade holds rows that are still only in the log file', () => {
    const file = olderDatabase();
    const reader = new DatabaseSync(file);
    const writer = new Db(file);
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM rows_before').get();
    for (let i = 0; i < 20; i++) writer.run('INSERT INTO rows_before VALUES (?)', i);
    const backups = path.join(dir, 'backups');
    try {
      migrate(writer, backups);
    } catch {
    }
    reader.exec('COMMIT');
    reader.close();
    writer.close();
    const copies = fs.readdirSync(backups);
    expect(copies).toHaveLength(1);
    const copy = new DatabaseSync(path.join(backups, copies[0]), { readOnly: true });
    expect(copy.prepare('SELECT COUNT(*) n FROM rows_before').get()).toEqual({ n: 20 });
    copy.close();
  });

  it('a repository that a listing only named stops being the proof of who published it', () => {
    const file = path.join(dir, 'stated.db');
    const db = new Db(file);
    db.raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((x) => x.version < 23)) {
      db.raw.exec(m.sql);
      db.run('INSERT INTO schema_migrations VALUES (?,?,?)', m.version, m.name, '2026-11-11T00:00:00Z');
    }
    const add = (id: string, source: string, raw: unknown) => {
      db.run('INSERT INTO sources (id, kind, title, official, created_at) VALUES (?,?,?,0,?) ON CONFLICT DO NOTHING', source, 'registry', source, '2026-11-11');
      db.run("INSERT INTO candidates (id, source_id, external_id, kind, name, publisher, repo, publisher_key, publisher_verified, state, raw, first_seen_at, last_seen_at) VALUES (?,?,?,'mcp-server',?,'anthropics','anthropics/x','github:anthropics',1,'registered',?,'2026-11-11','2026-11-11')", id, source, id, id, JSON.stringify(raw));
      db.run("INSERT INTO capabilities (id, schema_version, name, description, kind, domain, category, tags, origin, status, trust, candidate_id, record, created_at, updated_at) VALUES (?,1,?,'d','mcp-server','docs','x','[]','{}','approved','OFFICIAL_VERIFIED',?,?,'2026-11-11','2026-11-11')", `cap.${id}`, id, id, JSON.stringify({ security: { trust: 'OFFICIAL_VERIFIED' } }));
    };
    add('named', 'npm', {});
    add('documented', 'my-list', { doc: 'my-list@1' });
    add('read', 'github', {});
    migrate(db);
    const row = (id: string) => db.get<Record<string, unknown>>("SELECT c.repo, c.publisher_key AS holder, json_extract(c.signals, '$.statedRepo') AS stated, k.trust, json_extract(k.record, '$.security.trust') AS recorded FROM candidates c JOIN capabilities k ON k.candidate_id = c.id WHERE c.id = ?", id);
    for (const id of ['named', 'documented']) expect(row(id), id).toEqual({ repo: null, holder: null, stated: 'anthropics/x', trust: 'UNKNOWN', recorded: 'UNKNOWN' });
    expect(row('read')).toMatchObject({ repo: 'anthropics/x', trust: 'OFFICIAL_VERIFIED', recorded: 'OFFICIAL_VERIFIED' });
    db.close();
  });

  it('the version that programs compare with is the one of the last step', () => {
    expect(DATABASE_VERSION).toBe(MIGRATIONS.at(-1)!.version);
    expect(MIGRATIONS.map((m) => m.version)).toEqual(MIGRATIONS.map((_, i) => i + 1));
  });

  it('the earlier meaning check leaves neither vectors nor settings behind, and other settings stay', () => {
    const db = new Db(path.join(dir, 'checked.db'));
    db.raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
    for (const m of MIGRATIONS.filter((x) => x.version < 25)) {
      db.raw.exec(m.sql);
      db.run('INSERT INTO schema_migrations VALUES (?,?,?)', m.version, m.name, '2026-11-11T00:00:00Z');
    }
    for (const key of ['routing.semanticGate', 'routing.semanticGate.enabled', 'routing.minConfidence']) db.run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', key, '0.6', '2026-11-11');
    expect(migrate(db).applied).toEqual(MIGRATIONS.map((m) => m.version).filter((version) => version >= 25));
    expect(db.all('SELECT key FROM settings')).toEqual([{ key: 'routing.minConfidence' }]);
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'capability_embeddings'")).toBeUndefined();
    db.close();
  });

  it('counts every change to a skill or to its vectors, and no other change', () => {
    const count = () => sys.db.get<{ n: number }>('SELECT n FROM skill_changes')!.n;
    const rises = (change: () => unknown) => {
      const before = count();
      change();
      return count() > before;
    };
    const add = () => upsertCapability(sys, { id: 't.notes', name: 'notes', description: 'Write notes', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved' });
    expect(rises(add)).toBe(true);
    expect(rises(() => sys.db.run("UPDATE capabilities SET status = 'blocked' WHERE id = 't.notes'"))).toBe(true);
    expect(rises(() => sys.db.run("INSERT INTO skill_meanings (capability_id, model, about, head, sentences, details, created_at) VALUES ('t.notes', 'm', 'a', x'00', 0, x'', '')"))).toBe(true);
    expect(rises(() => sys.db.run("UPDATE skill_meanings SET about = 'b'"))).toBe(true);
    expect(rises(() => sys.db.run("DELETE FROM skill_meanings"))).toBe(true);
    expect(rises(() => sys.db.run("DELETE FROM capabilities"))).toBe(true);
    expect(rises(() => setSetting(sys.db, 'routing.minConfidence', 0.6))).toBe(false);
  });

  it('opening waits for a program that holds the file for a moment', async () => {
    const file = path.join(dir, 'busy.db');
    new DatabaseSync(file).close();
    const ready = path.join(dir, 'ready');
    const held = new Promise((resolve) => execFile(process.execPath, ['-e', `const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(${JSON.stringify(file)});d.exec('CREATE TABLE t(a);BEGIN EXCLUSIVE');require('node:fs').writeFileSync(${JSON.stringify(ready)},'');setTimeout(()=>{d.exec('COMMIT');d.close()},700)`], resolve));
    while (!fs.existsSync(ready)) await new Promise((r) => setTimeout(r, 10));
    const db = new Db(file);
    expect(db.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' });
    db.close();
    await held;
  }, 20_000);

  it('a statement that already ended the transaction keeps its own error', () => {
    sys.db.raw.exec('CREATE TABLE one (id INTEGER PRIMARY KEY); INSERT INTO one VALUES (1)');
    expect(() => sys.db.tx(() => sys.db.run('INSERT OR ROLLBACK INTO one VALUES (1)'))).toThrow(/UNIQUE constraint/);
  });

  it('a step that fails inside a transaction takes back only its own changes', () => {
    sys.db.raw.exec('CREATE TABLE steps (n INTEGER)');
    const add = (n: number) => sys.db.run('INSERT INTO steps VALUES (?)', n);
    sys.db.tx(() => {
      add(1);
      expect(() => sys.db.tx(() => {
        add(2);
        sys.db.tx(() => add(3));
        throw new Error('not this one');
      })).toThrow('not this one');
      sys.db.tx(() => add(4));
    });
    expect(sys.db.all<{ n: number }>('SELECT n FROM steps').map((r) => r.n)).toEqual([1, 4]);
    expect(sys.db.raw.isTransaction).toBe(false);
  });
});

describe('settings', () => {
  it('the last value set wins, whether it was set alone or with its group', () => {
    setSetting(sys.db, 'providers.privacy', 'local-only');
    setSetting(sys.db, 'providers', { ...getSettings(sys.db).providers, privacy: 'any' });
    expect(getSettings(sys.db).providers.privacy).toBe('any');
    setSetting(sys.db, 'providers', { ...getSettings(sys.db).providers, privacy: 'local-only' });
    expect(getSettings(sys.db).providers.privacy).toBe('local-only');
    setSetting(sys.db, 'providers.privacy', 'any');
    setSetting(sys.db, 'providers', { ...getSettings(sys.db).providers, privacy: 'any' });
    setSetting(sys.db, 'providers.privacy', 'local-only');
    expect(getSettings(sys.db).providers.privacy).toBe('local-only');
    setSetting(sys.db, 'providers.models', { ollama: 'a' });
    setSetting(sys.db, 'providers.models', { openai: 'b' });
    expect(getSettings(sys.db).providers.models).toEqual({ ...DEFAULT_SETTINGS.providers.models, openai: 'b' });
  });

  it.each([
    ['providers.privacy', 'local'], ['policy.autoInstall', 'yes'], ['policy.autoInstallThreshold', Number.NaN], ['policy.autoInstallThreshold', 900], ['autonomy.mode', 'everything'], ['ui.theme', 'blue'],
    ['workflow.maxParallel', 0], ['workflow.maxParallel', 1.5], ['workflow.defaultTimeoutMs', 3_000_000_000], ['service.backupsKept', -1], ['policy.denyPublishers', [1]], ['discovery.schedule.broad', 'sometimes'], ['providers.endpoints', { ollama: 'file:///etc' }],
    ['providers', { privacy: 'local' }], ['providers', { privcy: 'any' }],
  ])('refuses %s = %j', (key, value) => {
    const before = getSettings(sys.db);
    expect(() => setSetting(sys.db, key, value)).toThrow(/[Ss]etting/);
    expect(getSettings(sys.db)).toEqual(before);
  });

  it.each(['constructor.name', '__proto__.constructor.name', 'policy.constructor.name', 'toString'])('a name every object has is not a setting: %s', (key) => {
    expect(getPath(DEFAULT_SETTINGS, key)).toBeUndefined();
    expect(() => setSetting(sys.db, key, 'x')).toThrow(/Unknown setting/);
    expect(getSettings(sys.db)).toEqual(DEFAULT_SETTINGS);
  });

  it('adding a list to read sources from is the owner\'s, like admitting a source', () => {
    const lists = [...DEFAULT_SETTINGS.discovery.curatedLists, 'someone/else'];
    expect(() => assertMayChangeSetting('discovery.curatedLists', lists, DEFAULT_SETTINGS.discovery.curatedLists, 'cli')).toThrow(/only the owner/);
    expect(() => assertMayChangeSetting('discovery.curatedLists', lists, DEFAULT_SETTINGS.discovery.curatedLists, 'owner-cli')).not.toThrow();
  });

  it('every default is an allowed value', () => {
    for (const [group, value] of Object.entries(DEFAULT_SETTINGS)) expect(() => setSetting(sys.db, group, structuredClone(value)), group).not.toThrow();
  });
});

describe('moving a home', () => {
  it.each(['plain', 'בית', 'home 😀 name'])('the stored paths follow it: %s', (name) => {
    const before = path.join(dir, name);
    const after = path.join(dir, `${name} moved`);
    const first = openSystem(before);
    upsertCapability(first, { id: 'a.b', name: 'b', description: 'd', kind: 'skill' } as any, writeSnapshot(first, 'a.b', [{ path: 'SKILL.md', content: 'text', size: 4 }]));
    first.close();
    fs.renameSync(before, after);
    const second = openSystem(after);
    const stored = getCapability(second, 'a.b')!.snapshotPath!;
    second.close();
    expect(path.relative(path.join(after, 'store'), stored)).not.toMatch(/^\.\./);
    expect(fs.existsSync(path.join(stored, 'SKILL.md'))).toBe(true);
  });
});

describe('watching events', () => {
  it('rows whose delivery failed are delivered again', async () => {
    const got: string[] = [];
    let failed = false;
    const stop = watchEvents(sys.db, (rows: EventRow[]) => {
      if (!failed) {
        failed = true;
        throw new Error('receiver was not ready');
      }
      got.push(...rows.map((r) => r.type));
    }, { intervalMs: 20 });
    emit(sys.db, 'test.first', null, {});
    for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(got).toEqual(['test.first']);
  });

  it('one batch that always fails does not hold back the ones after it', async () => {
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    const got: string[] = [];
    const stop = watchEvents(sys.db, (rows) => {
      if (rows.some((r) => r.type === 'test.bad')) throw new Error('cannot');
      got.push(...rows.map((r) => r.type));
    }, { intervalMs: 10 });
    emit(sys.db, 'test.bad', null, {});
    for (let i = 0; i < 100 && !warn.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 10));
    emit(sys.db, 'test.good', null, {});
    for (let i = 0; i < 100 && !got.length; i++) await new Promise((r) => setTimeout(r, 10));
    stop();
    expect(got).toEqual(['test.good']);
    expect(String(warn.mock.calls[0][0])).toMatch(/skipped/);
  });
});

describe('registry', () => {
  it('a block made by another program just before an update is not undone by it', () => {
    upsertCapability(sys, { id: 'a.b', name: 'b', kind: 'skill' }, { status: 'approved' });
    const other = new Db(sys.paths.db);
    const tx = sys.db.tx.bind(sys.db);
    vi.spyOn(sys.db, 'tx').mockImplementationOnce((fn) => {
      transitionCapability({ ...sys, db: other }, 'a.b', 'blocked', { reason: 'found a problem', by: 'owner' });
      return tx(fn);
    });
    expect(() => upsertCapability(sys, { id: 'a.b', name: 'b', kind: 'skill' }, { status: 'approved' })).toThrow();
    expect(getCapability(sys, 'a.b')!.status).toBe('blocked');
    other.close();
  });

  it('a damaged or half-written snapshot is written again', () => {
    const files = [{ path: 'SKILL.md', content: 'whole', size: 5 }, { path: 'notes/a.md', content: 'a', size: 1 }];
    const { snapshotPath, contentHash } = writeSnapshot(sys, 'a.b', files);
    fs.writeFileSync(path.join(snapshotPath, 'SKILL.md'), 'wh');
    fs.rmSync(path.join(snapshotPath, 'notes'), { recursive: true });
    expect(writeSnapshot(sys, 'a.b', files).snapshotPath).toBe(snapshotPath);
    expect(hashFiles(readTree(snapshotPath))).toBe(contentHash);
    expect(fs.readdirSync(path.dirname(snapshotPath))).toHaveLength(1);
    expect(fs.existsSync(path.join(snapshotPath, PRODUCT.manifestFile))).toBe(true);
  });

  it('search takes the signs people type literally', () => {
    upsertCapability(sys, { id: 'a.cpp', name: 'cpp-guide', kind: 'skill', description: 'Modern C++ patterns' });
    upsertCapability(sys, { id: 'a.c', name: 'cooking', kind: 'skill', description: 'Cakes, creams and 100% cocoa' });
    expect(listCapabilities(sys, { q: 'c++' }).items.map((c) => c.id)).toEqual(['a.cpp']);
    for (const [id, description] of [['k.1', '100% cocoa'], ['k.2', 'plain']])
      sys.db.run("INSERT INTO candidates (id, source_id, external_id, kind, name, description, state, first_seen_at, last_seen_at) VALUES (?,'s',?,'skill',?,?,'discovered','t','t')", id, id, id, description);
    expect(listCandidates(sys, { q: '%' }).items.map((c) => c.id)).toEqual(['k.1']);
    expect(listCandidates(sys, { q: '_' }).items).toEqual([]);
    emit(sys.db, 'testXone', null, {});
    expect(recentEvents(sys.db, 10, 'test_')).toEqual([]);
  });

  it('names in other scripts and long names each get their own folder name', () => {
    const names = ['סקירת קוד', 'בדיקות', '数据库', 'x'.repeat(100), `${'x'.repeat(100)}y`];
    const folders = names.map((n) => capabilitySkillName(n));
    expect(new Set(folders).size).toBe(names.length);
    for (const f of folders) expect(f).toMatch(/^syn-[a-z0-9][a-z0-9-]{0,59}$/);
    expect(capabilitySkillName('My Cool_Skill!!')).toBe('syn-my-cool-skill');
  });
});

it('two programs raising the same notice at once leave one', () => {
  const other = new Db(sys.paths.db);
  other.raw.exec('PRAGMA busy_timeout=0');
  const notice = { level: 'info', kind: 'test', title: 'same', dedupeKey: 'k' } as const;
  const get = sys.db.get.bind(sys.db);
  let tried = false;
  vi.spyOn(sys.db, 'get').mockImplementation(((sql: string, ...p: unknown[]) => {
    const r = get(sql, ...p);
    if (/dedupe_key/.test(sql) && !tried) {
      tried = true;
      try {
        notify({ ...sys, db: other }, notice);
      } catch {
      }
    }
    return r;
  }) as any);
  notify(sys, notice);
  other.close();
  expect(tried).toBe(true);
  expect(sys.db.all('SELECT id FROM notifications')).toHaveLength(1);
  expect(eventsSince(sys.db, 0, 50).filter((e) => e.type === 'notification.raised')).toHaveLength(1);
});
