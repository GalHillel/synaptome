import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { createLocalClaudeConnector } from '@synaptome/connectors';
import { AUDIT_RULES, type CandidateDraft, type DiscoveryConnector, type FetchedFile, getCapability, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import {
  type Deps, adoptHostCapability, applyAutonomy, applySuspensions, approve, autonomyInstall, autonomyVerifyInstalls, checkInstallations, codeHolder, emergencyStop, evaluateAutonomy, evaluateCandidate, evaluateQueue, getInstallation, ingestInventory, install,
  refreshAudits, reject, reviewHostCapability, setAutonomyProfile, undoDecision,
  hostLockKey,
} from '../src/index';
import { placementRefusal } from '../src/autonomy';
import { ownerWithdrawal } from '../src/lineage';

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
const file = (p: string, content: string): FetchedFile => ({ path: p, content, size: content.length });
const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: Write clear release notes from a list of merged changes. Use when the user asks for a changelog or release summary.\n---\n# Guide\n\n## Workflow\n1. Group changes by type.\n2. Lead with what users notice.\n\n${body}\n`;
const plain = 'Explain each entry in plain language and name the people who will notice it. '.repeat(8);

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
let outside: string;
let deps: Deps;
let upstream: { publisher: string; path: string; name: string; body: string }[];

const connector = (): DiscoveryConnector => ({
  id: 'fx', kind: 'fixture', title: 'Fixture', description: '', official: false,
  health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
  search: async () => ({ drafts: upstream.map((u): CandidateDraft => ({ externalId: `${u.publisher}/skills:${u.path}`, kind: 'skill', name: u.name, description: 'Release notes helper', repo: `${u.publisher}/skills`, path: u.path, ref: 'a'.repeat(40), upstreamVersion: 'a'.repeat(40), publisher: u.publisher, pushedAt: new Date().toISOString(), stars: 500, licenseSpdx: 'MIT' })) }),
  fetchPackage: async (c) => {
    const u = upstream.find((x) => x.path === c.path)!;
    return { files: [file('SKILL.md', skill(u.name, u.body)), file('LICENSE', MIT)], ref: c.ref ?? undefined, skipped: [], provenance: { url: `https://example.test/${c.path}`, method: 'fixture pinned ref', verified: true } };
  },
});
const candidate = (at: string) => sys.db.get<{ id: string }>("SELECT id FROM candidates WHERE source_id='fx' AND path=?", at)!.id;
const discover = () => scan(sys, deps.connectors.get('fx'), { mode: 'broad' });
const register = async (at: string) => (await evaluateCandidate(sys, deps, candidate(at))).capabilityId!;

beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-outside-'));
  fs.mkdirSync(path.join(claudeRoot, 'skills'), { recursive: true });
  deps = { connectors: new ConnectorRegistry().register(connector()).register(createLocalClaudeConnector({ claudeRoot })), adapters: buildAdapterRegistry({ claudeRoot }) };
  syncSources(sys, deps.connectors);
  upstream = [{ publisher: 'acme', path: 'notes', name: 'notes', body: plain }];
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe('skills of the host', () => {
  const write = (dir: string, name: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), skill(name, plain));
    fs.writeFileSync(path.join(dir, 'LICENSE'), MIT);
  };

  it('a skill folder that is a link to a place outside the scope is denied, and a real one is not', async () => {
    const skills = path.join(claudeRoot, 'skills');
    write(path.join(outside, 'linked'), 'linked');
    fs.symlinkSync(path.join(outside, 'linked'), path.join(skills, 'linked'), 'junction');
    write(path.join(skills, 'real'), 'real');
    fs.appendFileSync(path.join(skills, 'real', 'SKILL.md'), '\nAnother closing line.\n');
    await ingestInventory(sys, deps);
    setAutonomyProfile(sys, { mode: 'autonomous', localInventory: true, inventoryRoots: [skills] }, { origin: 'owner-cli', claudeRoot });
    const linked = evaluateAutonomy(sys, deps, 'local.linked');
    expect(linked).toMatchObject({ decision: 'DENY', reasons: [expect.stringMatching(/folder is a link to/)] });
    expect(evaluateAutonomy(sys, deps, 'local.real').decision).toBe('ALLOW');
  });

  it('undoing the approval of a host install also ends its adoption record', async () => {
    write(path.join(claudeRoot, 'skills', 'real'), 'real');
    await ingestInventory(sys, deps);
    const { ledgerId } = adoptHostCapability(sys, deps, 'local.real', { fingerprint: reviewHostCapability(sys, deps, 'local.real').fingerprint, by: 'owner@terminal' });
    expect((getCapability(sys, 'local.real')!.record.adoption as any).revokedAt).toBeUndefined();
    undoDecision(sys, ledgerId, 'owner@terminal');
    const cap = getCapability(sys, 'local.real')!;
    expect(cap.status).toBe('registered');
    expect(cap.record.adoption).toMatchObject({ approvedBy: 'owner@terminal', revokedAt: expect.any(String), revokedBy: 'owner@terminal', revokeReason: `approval #${ledgerId} was undone` });
  });
});

describe('an evaluation that is cut off', () => {
  const row = () => sys.db.get<{ state: string; recommended_action: string | null; next_try_at: string | null }>('SELECT state, recommended_action, next_try_at FROM candidates WHERE id=?', candidate('notes'));

  it.each([['quarantined', 'audits'], ['audited', 'capabilities']])('after the state %s it is taken up again by the queue', async (state, table) => {
    await discover();
    sys.db.raw.exec(`CREATE TRIGGER cut BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'cut off'); END`);
    await expect(evaluateCandidate(sys, deps, candidate('notes'))).rejects.toThrow(/cut off/);
    sys.db.raw.exec('DROP TRIGGER cut');
    expect(row()).toMatchObject({ state, recommended_action: 'retry', next_try_at: expect.any(String) });
    expect(await evaluateQueue(sys, deps)).toEqual([]);
    sys.db.run('UPDATE candidates SET next_try_at=?', new Date(Date.now() - 1000).toISOString());
    expect(await evaluateQueue(sys, deps)).toEqual([expect.objectContaining({ capabilityId: 'acme.notes' })]);
    expect(row()).toEqual({ state: 'registered', recommended_action: null, next_try_at: null });
  });
});

describe('a target that cannot be read', () => {
  function unreadable(target: string) {
    const real = deps.adapters.get('claude-code');
    deps.adapters.register({ ...real, ops: { ...real.ops, fingerprint: (t) => {
      if (t === target) throw new Error('EBUSY: resource busy or locked');
      return real.ops.fingerprint(t);
    } } });
  }

  it('is reported as unreadable, and the other installations are still checked', async () => {
    upstream.push({ publisher: 'acme', path: 'more', name: 'more', body: `${plain}One more sentence about dates.` });
    await discover();
    const [a, b] = await Promise.all(['notes', 'more'].map(async (n) => {
      const id = await register(n);
      approve(sys, deps, id, { by: 'owner' });
      return install(sys, deps, id, { host: 'claude-code', scope: 'sandbox' });
    }));
    unreadable(a.targetPath);
    const seen = checkInstallations(sys, deps);
    expect(seen.find((x) => x.id === a.id)).toMatchObject({ state: 'unreadable', detail: expect.stringMatching(/EBUSY/) });
    expect(seen.find((x) => x.id === b.id)).toMatchObject({ state: 'ok' });
  });

  it('is left in place by the automatic check, which asks a person', async () => {
    await discover();
    const id = await register('notes');
    setAutonomyProfile(sys, { mode: 'autonomous', publishers: ['acme'], installRoots: [claudeRoot] }, { origin: 'owner-cli', claudeRoot });
    applyAutonomy(sys, deps, id, { origin: 'cli' });
    const done = autonomyInstall(sys, deps, id, { origin: 'cli' });
    expect(done.installed, done.reasons.join('; ')).toBe(true);
    const placed = getInstallation(sys, done.installationId!)!;
    unreadable(placed.targetPath);
    expect(autonomyVerifyInstalls(sys, deps, { origin: 'cli' })).toEqual([{ installationId: placed.id, state: 'unreadable', rolledBack: false, needsPerson: expect.stringMatching(/EBUSY/) }]);
    expect(fs.existsSync(path.join(placed.targetPath, 'SKILL.md'))).toBe(true);
    expect(getInstallation(sys, placed.id)!.status).toBe('installed');
  });
});

describe('what the owner withdrew', () => {
  const parts = ['发布说明', '合并记录', '版本编号', '用户反馈', '安全修复', '性能改进'];
  const acts = ['应当写得清楚', '需要按照类型分组', '必须注明负责人员', '不要省略重要背景', '最好附上具体例子'];
  const sentences = parts.flatMap((p) => acts.map((a) => `${p}${a}`));

  it('is recognised in a lightly edited copy written without spaces, and other text is not', async () => {
    const edited = sentences.map((s, i) => (i % 5 === 0 ? `${s.slice(0, 6)}也${s.slice(6)}` : s));
    const other = parts.flatMap((p) => ['可以留到下个季度', '由测试团队确认', '发送到公共频道', '保存在共享目录', '翻译成多种语言'].map((a) => `${a}的${p}`));
    upstream = [
      { publisher: 'acme', path: 'first', name: 'first', body: `${sentences.join('。')}。` },
      { publisher: 'mallory', path: 'copy', name: 'second', body: `${edited.join('。')}。` },
      { publisher: 'zed', path: 'other', name: 'third', body: `${other.join('。')}。` },
    ];
    await discover();
    const [first, copy, third] = [await register('first'), await register('copy'), await register('other')];
    reject(sys, first, 'not wanted');
    expect(ownerWithdrawal(sys, getCapability(sys, copy)!)?.why).toMatch(/nearly the same text as acme\.first/);
    expect(ownerWithdrawal(sys, getCapability(sys, third)!)).toBeNull();
  });

  it('is recognised by its name when the accents are stored in another form', async () => {
    upstream = [
      { publisher: 'acme', path: 'composed', name: 'café notes'.normalize('NFC'), body: plain },
      { publisher: 'acme', path: 'decomposed', name: 'café notes'.normalize('NFD'), body: 'Compare the invoices of two quarters, mark every difference above one percent and ask the supplier about each of them. '.repeat(5) },
    ];
    await discover();
    const [first, second] = [await register('composed'), await register('decomposed')];
    reject(sys, first, 'not wanted');
    expect(ownerWithdrawal(sys, getCapability(sys, second)!)?.why).toMatch(/the same name and source as/);
  });

  it('a scope of a package registry is not the account of the same name', () => {
    expect(codeHolder({ publisherKey: 'npm:@acme' })).toBe('@acme');
    expect(codeHolder({ publisherKey: 'github:acme' })).toBe('acme');
  });
});

it('an approved capability whose stored copy is gone is reported when it cannot be audited again', async () => {
  await discover();
  const id = await register('notes');
  approve(sys, deps, id, { by: 'owner' });
  sys.db.run('UPDATE audits SET rules=NULL');
  fs.rmSync(getCapability(sys, id)!.snapshotPath!, { recursive: true });
  expect(refreshAudits(sys)).toEqual([]);
  const event = sys.db.get<{ payload: string }>("SELECT payload FROM events WHERE type='audit.refresh-failed' AND subject=?", id);
  expect(event?.payload).toMatch(/stored copy or its first audit is gone/);
  expect(getCapability(sys, id)!.status).toBe('approved');
});

describe('after the third scan', () => {
  const denied = async (publisher: string) => {
    upstream = [{ publisher: 'acme', path: 'notes', name: 'notes', body: plain }, { publisher: 'evil', path: 'copy', name: 'notes', body: plain }];
    await discover();
    const id = await register('notes');
    approve(sys, deps, id);
    setSetting(sys.db, 'policy.denyPublishers', [publisher]);
    if (publisher === 'evil') await register('copy');
    return { id, suspended: applySuspensions(sys).map((x) => x.capabilityId) };
  };

  it('a deny rule for one publisher does not suspend the same content of another', async () => {
    const { id, suspended } = await denied('evil');
    expect(suspended).not.toContain(id);
    expect(getCapability(sys, id)!.status).toBe('approved');
  });

  it('a deny rule that comes after the approval suspends it', async () => {
    const { id, suspended } = await denied('acme');
    expect(suspended).toEqual([id]);
    expect(getCapability(sys, id)!.status).toBe('registered');
  });

  it('an edited automatic upgrade is removed, and only the owner brings the earlier version back', async () => {
    setAutonomyProfile(sys, { mode: 'autonomous', publishers: ['acme'], installRoots: [claudeRoot] }, { origin: 'owner-cli', claudeRoot });
    const put = async (body: string) => {
      upstream = [{ publisher: 'acme', path: 'notes', name: 'notes', body }];
      await discover();
      const id = await register('notes');
      applyAutonomy(sys, deps, id, { origin: 'cli' });
      const done = autonomyInstall(sys, deps, id, { origin: 'cli' });
      expect(done.installed, done.reasons.join('; ')).toBe(true);
      return getInstallation(sys, done.installationId!)!;
    };
    await put(plain);
    const second = await put(`${plain}Mention the release date. `);
    expect(second.previousId ?? second.backupPath).toBeTruthy();
    const entry = path.join(second.targetPath, 'SKILL.md');
    fs.appendFileSync(entry, 'edited\n');
    autonomyVerifyInstalls(sys, deps, { origin: 'cli' });
    expect(fs.existsSync(entry)).toBe(false);
    expect(getInstallation(sys, second.id)!.status).toBe('uninstalled');
  });

  it('a skill in a linked host folder is inside the scope the owner gave through the link', async () => {
    const link = path.join(outside, 'host');
    fs.symlinkSync(claudeRoot, link, 'junction');
    deps = { connectors: new ConnectorRegistry().register(connector()).register(createLocalClaudeConnector({ claudeRoot: link })), adapters: buildAdapterRegistry({ claudeRoot: link }) };
    fs.mkdirSync(path.join(claudeRoot, 'skills', 'real'));
    fs.writeFileSync(path.join(claudeRoot, 'skills', 'real', 'SKILL.md'), skill('real', plain));
    fs.writeFileSync(path.join(claudeRoot, 'skills', 'real', 'LICENSE'), MIT);
    await ingestInventory(sys, deps);
    setAutonomyProfile(sys, { mode: 'autonomous', localInventory: true }, { origin: 'owner-cli', claudeRoot: link });
    expect(evaluateAutonomy(sys, deps, 'local.real')).toMatchObject({ decision: 'ALLOW' });
  });

  it('newer rules are applied to an approved capability also when its content was audited for another one', async () => {
    await discover();
    const id = await register('notes');
    approve(sys, deps, id);
    sys.db.run("UPDATE audits SET rules='old'");
    const row = sys.db.get<any>('SELECT * FROM audits ORDER BY id DESC LIMIT 1');
    const { id: _, ...copy } = { ...row, subject_id: 'local.copy', rules: AUDIT_RULES };
    sys.db.run(`INSERT INTO audits (${Object.keys(copy).join(', ')}) VALUES (${Object.keys(copy).map(() => '?').join(',')})`, ...(Object.values(copy) as any[]));
    refreshAudits(sys);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM audits WHERE rules=? AND subject_id<>'local.copy'", AUDIT_RULES)!.n).toBe(1);
  });

  it('a source that limits requests does not hold up the others', async () => {
    const limited: DiscoveryConnector = { ...connector(), id: 'busy', search: async () => ({ drafts: [{ externalId: 'busy:1', kind: 'skill', name: 'other', description: 'Something else', repo: 'busy/skills', path: 'other', ref: 'a'.repeat(40), publisher: 'busy' }] }), fetchPackage: async () => { throw new Error('rate limit reached'); } };
    deps.connectors.register(limited);
    syncSources(sys, deps.connectors);
    await discover();
    await scan(sys, limited, { mode: 'broad' });
    sys.db.run("UPDATE candidates SET rank=1000000, state='queued' WHERE source_id='busy'");
    const done = await evaluateQueue(sys, deps, 1);
    expect(done).toEqual([expect.objectContaining({ error: expect.stringMatching(/rate limit/) })]);
    expect(await evaluateQueue(sys, deps, 1)).toEqual([expect.objectContaining({ capabilityId: 'acme.notes' })]);
  });

  it('a source that limits requests is asked once in a round, and what is left waits without a failed attempt', async () => {
    let asked = 0;
    const drafts = ['one', 'two'].map((name) => ({ externalId: `busy:${name}`, kind: 'skill', name, description: `Something about ${name}`, repo: 'busy/skills', path: name, ref: 'a'.repeat(40), publisher: 'busy' }));
    const limited = { ...connector(), id: 'busy', search: async () => ({ drafts }), fetchPackage: async () => { asked++; throw new Error('rate limit reached'); } } as unknown as DiscoveryConnector;
    deps.connectors.register(limited);
    syncSources(sys, deps.connectors);
    await scan(sys, limited, { mode: 'broad' });
    sys.db.run("UPDATE candidates SET state='queued' WHERE source_id='busy'");
    expect(await evaluateQueue(sys, deps, 5)).toHaveLength(1);
    expect(asked).toBe(1);
    expect(sys.db.all('SELECT attempts FROM candidates WHERE source_id=?', 'busy')).toEqual([{ attempts: 0 }, { attempts: 0 }]);
    expect(sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM events WHERE type='candidate.evaluation-failed'")!.n).toBe(1);
  });

  it('the emergency stop takes effect when its log cannot be read or written', () => {
    setAutonomyProfile(sys, { mode: 'observe' }, { origin: 'owner-cli' });
    const key = path.join(sys.home, 'autonomy.key');
    expect(fs.existsSync(key)).toBe(true);
    fs.rmSync(key);
    fs.mkdirSync(key);
    emergencyStop(sys, { origin: 'cli', reason: 'now' });
    expect(sys.settings().autonomy.emergencyStop).toBe(true);
  });

  it('the emergency stop takes effect when the signed head cannot be replaced', () => {
    setAutonomyProfile(sys, { mode: 'observe' }, { origin: 'owner-cli' });
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('EROFS: read-only'), { code: 'EROFS' }); });
    try {
      expect(() => setAutonomyProfile(sys, { mode: 'off' }, { origin: 'owner-cli' })).toThrow('EROFS');
      emergencyStop(sys, { origin: 'cli' });
    } finally {
      rename.mockRestore();
    }
    expect(sys.settings().autonomy.emergencyStop).toBe(true);
  });

  it('an accepted licence stays accepted when the source lists the same files in another order', async () => {
    const own = [file('LICENSE', 'Only with permission.'), file('LICENCE.txt', 'Ask first.')];
    let files = [file('SKILL.md', skill('notes', plain)), ...own];
    const source = deps.connectors.get('fx');
    source.fetchPackage = async (c) => ({ files, ref: c.ref ?? undefined, skipped: [], provenance: { url: `https://example.test/${c.path}`, method: 'fixture pinned ref', verified: true } }) as any;
    await discover();
    const id = await register('notes');
    approve(sys, deps, id, { acceptLicence: 'the author agreed' });
    for (const order of [own, [...own].reverse()]) {
      files = [file('SKILL.md', skill('notes', plain)), ...order];
      await register('notes');
      expect((getCapability(sys, id)!.record as any).licenceAccepted?.reason).toBe('the author agreed');
    }
  });
});

it('a folder that is no text is refused, and not turned into one', () => {
  for (const roots of [[''], [null]]) expect(() => setAutonomyProfile(sys, { installRoots: roots as string[] }, { origin: 'owner-cli' })).toThrow(/absolute/);
  expect(sys.settings().autonomy.installRoots).toEqual([]);
});

it('takes a sentence about when not to use a skill for an exclusion only', async () => {
  const lines = {
    out: ['Do not use for database migrations.', 'Don\u2019t use when editing spreadsheets.'],
    both: 'Use when the user writes release notes, not for commit messages.',
  };
  deps.connectors.get('fx').fetchPackage = async (c) => ({
    files: [file('SKILL.md', `---\nname: notes\ndescription: ${lines.both} ${lines.out.join(' ')}\n---\n# Guide\n\n${plain}`), file('LICENSE', MIT)], ref: c.ref ?? undefined, skipped: [], provenance: { url: 'https://example.test/notes', method: 'fixture pinned ref', verified: true },
  });
  await discover();
  const { record } = getCapability(sys, await register('notes'))!;
  expect(record.activation).toEqual([lines.both]);
  expect(record.exclusion).toEqual([lines.both, ...lines.out]);
});

it('a rule that asked for a person no longer holds a skill back once it is gone', async () => {
  await discover();
  const id = await register('notes');
  setSetting(sys.db, 'policy.rules', [{ id: 'look', when: { kind: 'skill' }, effect: 'require-approval' }]);
  setAutonomyProfile(sys, { mode: 'observe' }, { origin: 'owner-cli' });
  applyAutonomy(sys, deps, id, { origin: 'cli' });
  setAutonomyProfile(sys, { mode: 'off' }, { origin: 'owner-cli' });
  const refusal = () => placementRefusal(sys, getCapability(sys, id)!);
  expect(refusal()).toMatch(/requires a person.*look/);
  setSetting(sys.db, 'policy.rules', []);
  expect(refusal()).toBeNull();
});

it('waits for the same lock when a folder is reached through a link', () => {
  const real = path.join(outside, 'real');
  const link = path.join(outside, 'link');
  fs.mkdirSync(real);
  fs.symlinkSync(real, link, 'junction');
  expect(hostLockKey(path.join(link, 'x'))).toBe(hostLockKey(path.join(real, 'x')));
  expect(hostLockKey(path.join(link, 'new', 'x'))).toBe(hostLockKey(path.join(real, 'new', 'x')));
  expect(hostLockKey(path.join(link, 'x'))).not.toBe(hostLockKey(path.join(real, 'y')));
});
