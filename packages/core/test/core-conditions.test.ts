import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type SpoolRecord, appendSpool, assertMayChangeSetting, assertOwner, classifyProviderFailure, cliOrigin, collectHostEvents, deriveSignals, env, getHostSession, isProtectedSetting, isSealed, isTightening, killProcessTree, listCandidates, listCapabilities, notify, processAlive, retryAfterMs, safeRel, sealRecord, shellArgument, snapshotProvider, tempSystem, tokenize, transitionCapability, upsertCapability, writeSnapshot } from '../src/index';
import { settingProblem } from '../src/setting-rules';

describe('who may change a setting', () => {
  it.each(['policy', 'policy.rules', 'autonomy.mode', 'hosts.targets', 'providers.models.openai', 'discovery', 'discovery.curatedLists', 'discovery.curatedLists.0', 'workflow', 'workflow.shell.allow', 'routing.meaning.enabled'])('%s belongs to the owner', (key) => {
    expect(isProtectedSetting(key)).toBe(true);
    expect(() => assertMayChangeSetting(key, 'x', 'y', 'dashboard')).toThrow(/only the owner/);
    for (const origin of ['owner-cli', 'tui']) expect(() => assertMayChangeSetting(key, 'x', 'y', origin)).not.toThrow();
  });

  it.each(['ui.theme', 'policyx', 'workflow.maxParallel', 'discovery.maxPerQuery', 'routing.maxCapabilities'])('%s is open to everyone', (key) => {
    expect(isProtectedSetting(key)).toBe(false);
    expect(() => assertMayChangeSetting(key, 'x', 'y', 'dashboard')).not.toThrow();
  });

  it.each(['__proto__', 'ui.__proto__.x', 'ui.constructor', 'prototype.ui'])('%s is no setting, not even for the owner', (key) => {
    expect(() => assertMayChangeSetting(key, 'x', 'y', 'owner-cli')).toThrow(/is not a setting/);
  });

  it.each([
    ['autonomy.emergencyStop', true, false, true], ['autonomy.emergencyStop', false, true, false], ['autonomy.emergencyStop', 1, false, false],
    ['autonomy.mode', 'observe', 'autonomous', false], ['autonomy.mode', 'off', 'observe', true], ['autonomy.mode', 'autonomous', 'extended', true], ['autonomy.mode', 'extended', 'autonomous', false],
    ['autonomy.mode', 'observe', 'off', false], ['autonomy.mode', 'none', 'extended', false], ['autonomy.mode', 0, 'extended', false], ['autonomy.mode', 'off', 'extended', false], ['autonomy.mode', ['off'], 'observe', false],
    ['autonomy.approvedOnly', true, false, true], ['autonomy.approvedOnly', false, true, false], ['policy.legacyAutoApprove', false, true, true], ['policy.legacyAutoApprove', true, false, false],
    ['routing.meaning.enabled', true, false, true], ['routing.meaning.enabled', false, true, false], ['discovery.disabledSources', ['npm'], 'npm', false], ['policy.autoInstall', 'off', 'sandbox', false],
  ] as const)('%s = %j, when it is %j, only narrows: %s', (key, value, current, narrows) => {
    expect(isTightening(key, value, current)).toBe(narrows);
  });

  it('a decision of the owner is not taken from elsewhere', () => {
    expect(() => assertOwner('cli', 'Approving')).toThrow(/Approving is the owner's decision/);
    expect(() => assertOwner('tui', 'Approving')).not.toThrow();
  });

  it('is the owner only at a terminal on both sides, and without --json', () => {
    const real = [process.stdin.isTTY, process.stdout.isTTY];
    const at = (input: boolean, output: boolean, json: boolean) => { process.stdin.isTTY = input; process.stdout.isTTY = output; return cliOrigin(json); };
    try {
      expect([at(true, true, false), at(true, true, true), at(false, true, false), at(true, false, false)]).toEqual(['owner-cli', 'cli', 'cli', 'cli']);
    } finally {
      [process.stdin.isTTY, process.stdout.isTTY] = real as [true, true];
    }
  });
});

describe('what a setting may hold', () => {
  const rule = { id: 'r', effect: 'deny', when: { publisher: 'x' } };
  it.each([
    ['policy.autoInstallThreshold', 50, 101], ['policy.autoInstallThreshold', 0, '50'], ['policy.autoInstallThreshold', 100, Number.POSITIVE_INFINITY], ['policy.autoInstallThreshold', 1.5, Number.NaN], ['workflow.maxParallel', 64, 65], ['workflow.maxParallel', 1, 2.5],
    ['providers.preferred', ['a'], 'a'], ['providers.preferred', [], ['']], ['providers.preferred', ['a'], [1]], ['providers.models.anthropic', 'm', ' '], ['providers.models.anthropic', 'm', 7],
    ['providers.prices', { m: { input: 1, output: 2 } }, { m: null }], ['providers.prices', {}, { m: 5 }], ['providers.prices', {}, { m: { input: 1 } }],
    ['providers.endpoints.openai', 'https://a.example', 'ftp://a.example'], ['providers.endpoints.openai', 'http://localhost:1', 'https://'], ['providers.endpoints.openai', 'https://a.example', 7],
    ['policy.rules', [rule], [null]], ['policy.rules', [rule], [[]]], ['policy.rules', [rule], ['x']], ['policy.rules', [rule], [{ ...rule, id: 7 }]], ['policy.rules', [rule], [{ ...rule, id: ' ' }]],
    ['policy.rules', [rule], [{ ...rule, when: null }]], ['policy.rules', [rule], [{ ...rule, when: ['x'] }]], ['policy.rules', [rule], [{ ...rule, when: 'x' }]], ['policy.rules', [rule], [{ ...rule, when: { a: 7 } }]], ['policy.rules', [rule], [{ ...rule, when: { a: ' ' } }]],
    ['autonomy.installRoots', [path.resolve('a')], ['a']], ['autonomy.installRoots', [], [7]], ['hosts.claudeProject', '', 'a'], ['hosts.claudeProject', path.resolve('a'), 7],
    ['discovery.curatedLists', ['a/b'], ['a']], ['discovery.curatedLists', ['a.b/c-d'], ['a/b/c']], ['discovery.curatedLists', [], [7]],
  ] as const)('%s takes %j and not %j', (key, good, bad) => {
    expect(settingProblem(key, good)).toBeNull();
    expect(settingProblem(key, bad)).toBeTruthy();
  });
});

describe('a failure of a model service', () => {
  it.each([
    [{ cancelled: true, timedOut: true }, 'cancelled', false], [{ timedOut: true, networkError: true }, 'timeout', true], [{ networkError: true, status: 500 }, 'network', true],
    [{ status: 500 }, 'server', true], [{ status: 402 }, 'quota', false], [{ status: 401 }, 'auth', false], [{ status: 403 }, 'auth', false], [{ status: 400, text: 'unauthorized' }, 'bad-request', false], [{ text: 'unauthorized' }, 'auth', false],
    [{ status: 429 }, 'rate-limited', true], [{ text: 'too many requests' }, 'rate-limited', true], [{ status: 404, text: 'too many requests' }, 'bad-request', false], [{ status: 404, text: 'rate limit per minute' }, 'bad-request', false],
    [{ status: 408 }, 'server', true], [{ status: 409 }, 'server', true], [{ status: 399 }, 'unknown', true], [{}, 'unknown', true], [{ text: 'weekly limit' }, 'rate-limited', false], [{ status: 429, text: 'usage limit, wait' }, 'rate-limited', false],
  ] as const)('%j is %s, tried again: %s', (failure, kind, retryable) => {
    expect(classifyProviderFailure(failure)).toMatchObject({ class: kind, retryable });
  });

  it('tells how long to wait only when the answer said so', () => {
    expect([null, '', 'soon', '-5'].map((v) => retryAfterMs(v))).toEqual([null, null, null, null]);
    expect(retryAfterMs('5')).toBe(5000);
    expect(retryAfterMs('999999')).toBe(3_600_000);
    expect(retryAfterMs(new Date(3000).toUTCString(), 1000)).toBe(2000);
    expect(retryAfterMs(new Date(1000).toUTCString(), 3000)).toBeNull();
    for (const failure of [{ status: 429 }, { status: 503 }, { status: 408 }]) {
      expect(classifyProviderFailure(failure)).not.toHaveProperty('retryAfterMs');
      expect(classifyProviderFailure({ ...failure, retryAfter: '7' }).retryAfterMs).toBe(7000);
    }
  });
});

describe('with a home', () => {
  let sys: ReturnType<typeof tempSystem>;
  beforeEach(() => void (sys = tempSystem()));
  afterEach(() => sys.dispose());
  const at = (n: number) => new Date(Date.parse('2026-01-01T00:00:00Z') + n * 1000).toISOString();
  const spool = (n: number, r: Partial<SpoolRecord>) => appendSpool(sys.home, { ts: at(n), host: 'codex', sid: 's', ...r } as SpoolRecord);

  it('events of a session are counted by what they are', () => {
    spool(1, { ev: 'session-start' } as any);
    spool(2, { ev: 'prompt', decision: 1, offered: ['a', 'b'], tokens: 30 } as any);
    spool(3, { ev: 'prompt' } as any);
    spool(4, { ev: 'tool', tool: 'Skill', subject: 'a' } as any);
    spool(5, { ev: 'tool', tool: 'Bash', subject: 'ls' } as any);
    spool(6, { ev: 'tool', tool: 'Skill' } as any);
    spool(7, { ev: 'tool-failed', tool: 'Bash', subject: 'ls' } as any);
    expect(collectHostEvents(sys)).toEqual({ files: 1, records: 7 });
    const session = () => sys.db.get<any>('SELECT * FROM host_sessions WHERE id = ?', 's');
    expect(session()).toMatchObject({ prompts: 2, routed: 1, offered: 2, tokens_offered: 30, loaded: 1, started_at: at(1), ended_at: null });
    spool(8, { ev: 'tool-failed', tool: 'Skill', subject: 'a' } as any);
    spool(9, { ev: 'session-end', reason: 'exit' } as any);
    collectHostEvents(sys);
    expect(session()).toMatchObject({ loaded: 0, ended_at: at(9), end_reason: 'exit' });
    expect(sys.db.all<any>("SELECT type FROM events WHERE type LIKE 'host.%' ORDER BY rowid").map((e) => e.type)).toEqual(['host.session-start', 'host.capability-loaded', 'host.capability-load-failed', 'host.session-end']);
    expect(sys.db.all<any>('SELECT detail FROM host_events ORDER BY rowid').map((e) => !!e.detail)).toEqual([false, true, false, false, false, false, false, false, true]);
    expect(getHostSession(sys, 's')).toBeTruthy();
  });

  it('a session that was seen before it started keeps its start, and a record without its parts is left out', () => {
    spool(1, { ev: 'prompt' } as any);
    spool(2, { ev: 'session-start' } as any);
    for (const missing of [{ sid: '' }, { ts: '' }, { ev: '' }]) spool(3, { ev: 'prompt', ...missing } as any);
    collectHostEvents(sys);
    expect(sys.db.get<any>('SELECT started_at, prompts FROM host_sessions')).toEqual({ started_at: at(2), prompts: 1 });
    expect(sys.db.get<any>('SELECT COUNT(*) n FROM host_events')!.n).toBe(2);
  });

  it('only files that hold events are read, and a home that is gone is not made again', () => {
    fs.mkdirSync(path.join(sys.home, 'spool'));
    for (const name of ['claimed-1-1.txt', 'other-1-1.jsonl']) fs.writeFileSync(path.join(sys.home, 'spool', name), '{}');
    expect(collectHostEvents(sys)).toEqual({ files: 0, records: 0 });
    expect(fs.readdirSync(path.join(sys.home, 'spool'))).toHaveLength(2);
    const gone = path.join(sys.home, 'gone');
    expect(appendSpool(gone, {} as any)).toBe(false);
    expect(fs.existsSync(gone)).toBe(false);
  });

  it('a mark holds for the same record in the same place, whatever the order of its fields', () => {
    const made = sealRecord(sys.home, sys.home, 'run', { a: { x: 1, y: [1, 2] }, b: null });
    const { a, b, seal } = made;
    expect(isSealed(sys.home, sys.home, 'run', { seal, b, a: { y: a.y, x: a.x } })).toBe(true);
    for (const other of [{ ...made, a: { x: 1, y: [2, 1] } }, { ...made, b: 0 }, { ...made, c: 1 }, { ...made, seal: seal.slice(1) }, { ...made, seal: '' }, { ...made, seal: 7 }, null]) expect(isSealed(sys.home, sys.home, 'run', other)).toBe(false);
    expect(isSealed(sys.home, sys.home, 'plan', made)).toBe(false);
    expect(isSealed(sys.home, os.tmpdir(), 'run', made)).toBe(false);
    const empty = path.join(sys.home, 'empty');
    fs.mkdirSync(empty);
    expect(isSealed(empty, sys.home, 'run', made)).toBe(false);
    expect(fs.readdirSync(empty)).toEqual([]);
  });

  it('a list of skills keeps to every condition that was asked', () => {
    const add = (name: string, more: object = {}, extras: object = {}) => upsertCapability(sys, { id: `acme.${name}`, name, description: `${name} helps with reports`, kind: 'skill', ...more } as any, { status: 'approved', ...extras } as any);
    add('alpha');
    add('beta', { kind: 'agent' });
    add('gamma', {}, { status: 'quarantined' });
    sys.db.run("INSERT INTO installations (id, capability_id, host, scope, target_path, content_hash, status, created_at, updated_at) VALUES ('i','acme.alpha','codex','real','x','h','installed','2026','2026')");
    const names = (f: object) => listCapabilities(sys, f).items.map((c) => c.name);
    expect(names({})).toEqual(['alpha', 'beta', 'gamma']);
    expect(names({ kind: 'agent' })).toEqual(['beta']);
    expect(names({ q: 'reports', kind: 'agent' })).toEqual(['beta']);
    expect(names({ q: 'reports', sort: 'name' })).toEqual(['alpha', 'beta', 'gamma']);
    expect(names({ q: 'the' })).toEqual([]);
    expect(names({ installed: true })).toEqual(['alpha']);
    expect(names({ installed: false })).toEqual(['beta', 'gamma']);
    expect(names({ host: 'codex' })).toEqual(['alpha']);
    expect(names({ host: 'other' })).toEqual([]);
    expect(names({ offerable: true })).toEqual(['alpha', 'beta']);
    expect(names({ q: 'nothing' })).toEqual([]);
    add('alpha', { description: 'now about invoices' });
    expect(names({ q: 'invoices' })).toEqual(['alpha']);
    expect(names({ q: 'reports' }).sort()).toEqual(['beta', 'gamma']);
  });

  const skill = (id: string, name: string, extras: object = {}) => upsertCapability(sys, { id, name, description: 'helps with reports', kind: 'skill' } as any, { status: 'approved', ...extras } as any);

  it('found items keep to every condition that was asked', () => {
    const add = (id: string, state: string, kind: string, source: string) => sys.db.run("INSERT INTO candidates (id, source_id, external_id, kind, name, state, first_seen_at, last_seen_at) VALUES (?,?,?,?,?,?,'2026','2026')", id, source, id, kind, id, state);
    add('a', 'discovered', 'skill', 'npm');
    add('b', 'quarantined', 'skill', 'github');
    add('c', 'discovered', 'agent', 'github');
    const ids = (f: object) => listCandidates(sys, { ...f, sort: 'name' }).items.map((c) => c.id);
    expect(ids({})).toEqual(['a', 'b', 'c']);
    expect(ids({ state: 'discovered' })).toEqual(['a', 'c']);
    expect(ids({ kind: 'skill' })).toEqual(['a', 'b']);
    expect(ids({ kind: 'skill', state: 'discovered' })).toEqual(['a']);
    expect(ids({ source: 'github', kind: 'agent' })).toEqual(['c']);
    expect(ids({ exceptSource: 'github' })).toEqual(['a']);
  });

  it('every stored version of a skill is written down once, and an update without files adds none', () => {
    const versions = () => sys.db.all<{ content_hash: string; version: string | null }>("SELECT content_hash, version FROM capability_versions WHERE capability_id = 'acme.x' ORDER BY rowid").map((r) => [r.content_hash, r.version]);
    skill('acme.x', 'x', { contentHash: 'one', snapshotPath: '/one', version: '1' });
    skill('acme.x', 'x', { contentHash: 'one', snapshotPath: '/one', version: '1' });
    skill('acme.x', 'x');
    skill('acme.x', 'x', { contentHash: 'loose' });
    skill('acme.x', 'x', { contentHash: 'two', snapshotPath: '/two', version: '2' });
    expect(versions()).toEqual([['one', '1'], ['two', '2']]);
    expect(sys.db.all<{ type: string }>("SELECT type FROM events WHERE subject = 'acme.x' AND type LIKE 'capability.%' ORDER BY id").map((e) => e.type)).toEqual(['capability.registered', ...Array(4).fill('capability.updated')]);
  });

  it('a package that no system can hold is not stored', () => {
    const file = (at: string) => ({ path: at, content: 'x', size: 1 });
    expect(() => writeSnapshot(sys, 'acme.x', [file('A.md'), file('a.md')])).toThrow(/Cannot store acme.x/);
    expect(fs.existsSync(sys.paths.store) ? fs.readdirSync(sys.paths.store) : []).toEqual([]);
  });

  it('a stored package that was changed is refused and is written again', () => {
    const files = [{ path: 'SKILL.md', content: 'body', size: 4 }];
    const { contentHash, snapshotPath } = writeSnapshot(sys, 'acme.x', files);
    skill('acme.x', 'x', { contentHash, snapshotPath });
    const store = snapshotProvider(sys);
    expect(store.read('acme.x')).toMatchObject({ contentHash });
    fs.writeFileSync(path.join(snapshotPath, 'SKILL.md'), 'other');
    expect(() => store.read('acme.x')).toThrow(/integrity failure for acme.x/);
    writeSnapshot(sys, 'acme.x', files);
    expect(store.read('acme.x')).toMatchObject({ contentHash });
    expect(store.read('acme.none')).toBeNull();
    fs.rmSync(snapshotPath, { recursive: true });
    expect(store.read('acme.x')).toBeNull();
  });

  it('a loaded skill is counted for the one that was offered, and never for a guess', () => {
    skill('acme.report', 'report');
    skill('other.report', 'report');
    skill('acme.single', 'single');
    const loaded = () => sys.db.all<{ session_id: string; capability_id: string }>("SELECT session_id, capability_id FROM signals WHERE kind = 'loaded' ORDER BY id").map((r) => [r.session_id, r.capability_id]);
    const tool = (sid: string, subject: string, name = 'Skill') => spool(2, { sid, ev: 'tool', tool: name, subject });
    tool('guess', 'syn-report');
    tool('one', 'syn-single');
    tool('foreign', 'single');
    tool('other-tool', 'syn-single', 'Bash');
    tool('asked', 'other.report', 'mcp__synaptome__get_capability');
    spool(1, { sid: 'offered', ev: 'prompt', offered: ['other.report'] });
    tool('offered', 'syn-report');
    collectHostEvents(sys);
    deriveSignals(sys);
    expect(loaded().sort()).toEqual([['asked', 'other.report'], ['offered', 'other.report'], ['one', 'acme.single']]);
  });

  it('the same notice is shown once while it is open, and again after it was read', () => {
    const raise = () => notify(sys, { level: 'action', kind: 'k', title: 'Look', dedupeKey: 'same' });
    const first = raise();
    expect(first).toBeGreaterThan(0);
    expect(raise()).toBeNull();
    sys.db.run("UPDATE notifications SET read_at = '2026' WHERE id = ?", first);
    expect(raise()).toBeGreaterThan(first!);
    expect(raise()).toBeNull();
  });

  it('a gap is closed by the approval of the skill that was made for it, and by no other', () => {
    for (const term of ['invoices', 'maps']) sys.db.run("INSERT INTO gaps (term, first_seen_at, last_seen_at) VALUES (?, '2026', '2026')", term);
    sys.db.run("INSERT INTO forge_candidates (id, gap, name, state, path, record, created_at, updated_at) VALUES ('f', 'invoices', 'billing', 'draft', '/f', '{}', '2026', '2026')");
    const open = () => sys.db.all<{ term: string }>("SELECT term FROM gaps WHERE status = 'open' ORDER BY term").map((g) => g.term);
    skill('acme.billing', 'billing', { status: 'registered' });
    skill('forge.billing', 'billing', { status: 'registered' });
    transitionCapability(sys, 'acme.billing', 'approved', { reason: 'read', by: 'owner' });
    expect(open()).toEqual(['invoices', 'maps']);
    transitionCapability(sys, 'forge.billing', 'approved', { reason: 'read', by: 'owner' });
    expect(open()).toEqual(['maps']);
  });
});

it.each(['', './', '/etc/x', '\\x', 'c:/x', 'C:x', '../x', 'a/../x', 'a//b', 'a/'])('the path %j never leaves a package', (p) => {
  expect(() => safeRel(p)).toThrow(/Unsafe path/);
});

it('a path of a package is written one way', () => {
  expect(safeRel('.\\docs\\a.md')).toBe('docs/a.md');
  expect(safeRel('a..b/.c')).toBe('a..b/.c');
});

it('words that carry nothing are not searched for', () => {
  expect(tokenize('The a x Reports, reports .net')).toEqual(['reports', 'net']);
});

it('only a real process number is asked about or stopped', () => {
  for (const pid of [null, undefined, 0, -1, -process.pid, 1.5, Number.NaN]) expect(processAlive(pid)).toBe(false);
  expect(processAlive(process.pid)).toBe(true);
  expect(killProcessTree({})).toBe(false);
  expect(killProcessTree({ pid: 0 })).toBe(false);
});

it('a value reaches a Windows program as one argument, or not at all', () => {
  expect(shellArgument('a b\\', 'win32')).toBe('"a b\\\\"');
  expect(shellArgument('a.b', 'win32')).toBe('a.b');
  expect(shellArgument('a "b" %c%', 'linux')).toBe('a "b" %c%');
  for (const bad of ['a "b"', '%PATH%', 'a\nb']) expect(() => shellArgument(bad, 'win32')).toThrow(/cannot be passed safely/);
});

it('an empty variable of the environment counts as not set, and the old name still works', () => {
  try {
    process.env.SYNAPTOME_ZZ_TEST = '';
    expect(env('ZZ_TEST')).toBeUndefined();
    process.env.DRELQAVO_ZZ_TEST = '';
    expect(env('ZZ_TEST')).toBeUndefined();
    process.env.DRELQAVO_ZZ_TEST = 'old';
    expect(env('ZZ_TEST')).toBe('old');
    process.env.SYNAPTOME_ZZ_TEST = 'new';
    expect(env('ZZ_TEST')).toBe('new');
  } finally {
    delete process.env.SYNAPTOME_ZZ_TEST;
    delete process.env.DRELQAVO_ZZ_TEST;
  }
});
