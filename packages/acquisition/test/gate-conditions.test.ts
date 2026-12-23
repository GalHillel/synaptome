import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { getCapability, realPathOf, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { type Deps, type GateOutcome, promotionPolicy } from '../src/index';
import { addFoundSkill } from './found-skill';

const id = 'acme.notes';
const host = 'claude-code';
let sys: ReturnType<typeof tempSystem>;
let root: string;
let hash: string;

beforeEach(() => {
  sys = tempSystem();
  root = realPathOf(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-gate-')));
  hash = addFoundSkill(sys, id).contentHash;
  score(90);
  functional({ passed: 2, total: 2, detail: 'all' });
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

const plain = (): Deps => ({ connectors: new ConnectorRegistry(), adapters: buildAdapterRegistry({ claudeRoot: root }) });
const withAdapter = (patch: Record<string, unknown>): Deps => {
  const deps = plain();
  const adapter = deps.adapters.get(host);
  return { ...deps, adapters: { get: () => ({ ...adapter, ...patch }) } as never };
};
const gate = (deps = plain(), where = host) => promotionPolicy(sys, deps).evaluate(id, where) as GateOutcome;
const check = (name: string, deps?: Deps, where?: string) => {
  const { result, evidence } = gate(deps, where).checks.find((c) => c.id === name)!;
  return { result, evidence };
};
const change = (patch: Record<string, unknown>) => sys.db.run('UPDATE capabilities SET record=? WHERE id=?', JSON.stringify({ ...getCapability(sys, id)!.record, ...patch }), id);
const score = (total: number, unknowns: string[] = []) => sys.db.run("INSERT INTO scores (subject_id, total, dimensions, unknowns, weights, created_at) VALUES (?,?,'{}',?,'{}','x')", id, total, JSON.stringify(unknowns));
const functional = (summary: object) => sys.db.run("INSERT INTO eval_runs (subject_id, suite, runner, status, results, summary, created_at) VALUES (?,'functional','test','completed','[]',?,'x')", id, JSON.stringify(summary));
const found = (list: { severity: string; category: string }[], critical = 0) => sys.db.run('UPDATE audits SET findings=?, critical=? WHERE content_hash=?', JSON.stringify(list.map((f) => ({ message: `a ${f.category} problem`, file: 'SKILL.md', line: 3, ...f }))), critical, hash);
const installed = (capability: string, contentHash: string, at = host) => sys.db.run("INSERT INTO installations (id, capability_id, host, scope, target_path, content_hash, status, verified, created_at, updated_at) VALUES (?,?,?,'real','t',?,'installed',1,'x','x')", `i-${capability}-${contentHash.slice(0, 4)}-${at}`, capability, at, contentHash);

it('passes a plain skill in every check', () => {
  const g = gate();
  expect(g.checks.filter((c) => c.result !== 'pass')).toEqual([]);
  expect(g).toMatchObject({ passed: true, decision: 'auto-promote', blockers: [] });
  expect(g.checks.map((c) => c.id)).toEqual(['deny-rules', 'score', 'provenance', 'publisher', 'licence', 'security', 'tier', 'reviewed', 'permissions', 'platform', 'conflict', 'functional', 'rollback', 'dynamic-test', 'policy']);
});

it('answers only about a skill that is stored', () => {
  expect(() => promotionPolicy(sys, plain()).evaluate('no.such', host)).toThrow('No capability "no.such"');
});

describe('the score', () => {
  it('has to reach the limit of the owner, which counts as reached', () => {
    setSetting(sys.db, 'policy.autoInstallThreshold', 80);
    score(80);
    expect(check('score')).toEqual({ result: 'pass', evidence: 'score 80; unknown dimensions: none' });
    score(79, ['usage', 'age']);
    expect(check('score')).toEqual({ result: 'fail', evidence: 'score 79; unknown dimensions: usage, age' });
  });

  it('is unknown when none was stored', () => {
    sys.db.run('DELETE FROM scores');
    expect(check('score')).toEqual({ result: 'unknown', evidence: 'no score recorded' });
    expect(gate()).toMatchObject({ passed: false, decision: 'needs-approval' });
  });
});

describe('where it comes from', () => {
  it('has to be verified, and the answer names the method', () => {
    expect(check('provenance')).toEqual({ result: 'pass', evidence: 'fixture — https://example.test' });
    change({ provenance: { verified: false, method: 'a name in a list', url: '' } });
    expect(check('provenance')).toEqual({ result: 'fail', evidence: 'not verifiable (a name in a list)' });
    change({ provenance: { verified: false, method: '', url: '' } });
    expect(check('provenance').evidence).toBe('not verifiable (no method recorded)');
  });

  it.each([
    ['yes', 'pass', []],
    ['no', 'fail', ['licence X-1']],
    ['unknown', 'unknown', []],
  ])('with a licence that is allowed: %s', (compatible, result, blockers) => {
    change({ license: { spdx: compatible === 'unknown' ? '' : 'X-1', compatible, evidence: 'LICENSE' } });
    expect(check('licence')).toEqual({ result, evidence: `${compatible === 'unknown' ? 'unknown' : 'X-1'} — LICENSE` });
    expect(gate().blockers).toEqual(blockers);
  });
});

describe('the findings of the audit', () => {
  it.each([['high', 0, []], ['critical', 1, ['critical security finding']]])('of the severity %s fail the check', (severity, critical, blockers) => {
    found([{ severity, category: 'network' }], critical);
    expect(check('security')).toEqual({ result: 'fail', evidence: `${severity}: a network problem (SKILL.md:3)` });
    expect(gate().blockers).toEqual(blockers);
  });

  it('about the licence or of a low severity do not', () => {
    found([{ severity: 'high', category: 'licence' }, { severity: 'medium', category: 'network' }]);
    expect(check('security')).toEqual({ result: 'pass', evidence: expect.stringMatching(/^audit #\d+: none$/) });
  });

  it('are unknown for a text that was never audited and is not here any more', () => {
    sys.db.run('DELETE FROM audits');
    sys.db.run('UPDATE capabilities SET snapshot_path=NULL WHERE id=?', id);
    expect(check('security')).toEqual({ result: 'unknown', evidence: 'no audit recorded' });
    expect(check('reviewed')).toEqual({ result: 'unknown', evidence: 'no audit recorded' });
    expect(check('rollback')).toEqual({ result: 'fail', evidence: 'no verifiable snapshot' });
    expect(gate().passed).toBe(false);
  });
});

describe('what it can do', () => {
  it('beyond plain instructions needs a person', () => {
    change({ security: { tier: 'B', trust: 'REVIEWED_COMMUNITY' }, executables: ['a.sh'], permissions: { shell: true, network: true, read: false } });
    expect(check('tier')).toEqual({ result: 'fail', evidence: 'Tier B: 1 executable file(s); permissions shell, network' });
    expect(gate()).toMatchObject({ decision: 'needs-approval', blockers: [] });
    change({ permissions: {} });
    expect(check('tier').evidence).toBe('Tier B: 1 executable file(s); permissions none');
    expect(check('dynamic-test').result).not.toBe('pass');
  });

  it('in the highest tier is blocked', () => {
    change({ security: { tier: 'C', trust: 'REVIEWED_COMMUNITY' } });
    expect(check('tier')).toEqual({ result: 'fail', evidence: 'Tier C' });
    expect(gate()).toMatchObject({ decision: 'blocked', blockers: ['Tier C'] });
  });

  it('through its kind alone is never tested here', () => {
    for (const kind of ['mcp-server', 'hook', 'tool', 'extension', 'connector']) {
      sys.db.run('UPDATE capabilities SET kind=? WHERE id=?', kind, id);
      expect(check('dynamic-test').result).not.toBe('pass');
    }
  });

  it('is compared with the version that is installed for the same host', () => {
    const before = 'b'.repeat(64);
    change({ permissions: { shell: true } });
    expect(check('permissions')).toEqual({ result: 'fail', evidence: 'requests: shell' });
    installed(id, hash);
    expect(check('permissions')).toEqual({ result: 'fail', evidence: 'requests: shell' });
    sys.db.run('DELETE FROM installations');
    installed(id, before);
    sys.db.run('INSERT INTO audits (subject_type, subject_id, content_hash, tier, trust, findings, permissions, critical, created_at) SELECT subject_type, subject_id, ?, tier, trust, findings, ?, critical, created_at FROM audits LIMIT 1', before, '{"shell":true}');
    expect(check('permissions')).toEqual({ result: 'pass', evidence: 'no new permissions vs installed version' });
    change({ permissions: { shell: true, network: true } });
    expect(check('permissions')).toEqual({ result: 'fail', evidence: 'new permissions vs installed version: network' });
  });
});

describe('the host', () => {
  it('has to exist, be supported and take this kind', () => {
    expect(check('platform')).toMatchObject({ result: 'pass', evidence: expect.stringMatching(/ supports skill$/) });
    expect(check('platform', plain(), 'no-such-host')).toEqual({ result: 'fail', evidence: 'no adapter for host "no-such-host"' });
    expect(check('conflict', plain(), 'no-such-host')).toEqual({ result: 'unknown', evidence: 'cannot check without a supporting adapter' });
    expect(check('platform', withAdapter({ supportedKinds: ['hook'] }))).toMatchObject({ result: 'fail', evidence: expect.stringMatching(/does not support kind "skill"$/) });
    expect(check('conflict', withAdapter({ supportedKinds: ['hook'] })).result).toBe('unknown');
    expect(check('platform', withAdapter({ status: 'UNSUPPORTED' })).result).toBe('fail');
  });

  it('must not hold another skill of the same name', () => {
    addFoundSkill(sys, 'other.notes');
    installed('other.notes', 'c'.repeat(64), 'codex');
    expect(check('conflict')).toEqual({ result: 'pass', evidence: 'no installed capability shares its name or target' });
    installed('other.notes', 'c'.repeat(64));
    expect(check('conflict')).toEqual({ result: 'fail', evidence: `capability other.notes with the same name is already installed for ${host}` });
  });

  it('must not hold files of somebody else in that place, which is named first', () => {
    fs.mkdirSync(path.join(root, 'skills', 'notes'), { recursive: true });
    fs.writeFileSync(path.join(root, 'skills', 'notes', 'SKILL.md'), 'mine');
    addFoundSkill(sys, 'other.notes');
    installed('other.notes', 'c'.repeat(64));
    expect(check('conflict')).toEqual({ result: 'fail', evidence: `${path.join(root, 'skills', 'notes')} already exists and is not managed by Synaptome for this capability` });
  });

  it('that cannot be read leaves the question open', () => {
    const { ops } = plain().adapters.get(host);
    const broken = withAdapter({ ops: { ...ops, exists: () => { throw new Error('no access'); } } });
    expect(check('conflict', broken)).toEqual({ result: 'unknown', evidence: expect.stringMatching(/^could not look for a conflict at .*: no access$/) });
    expect(gate(broken).passed).toBe(false);
  });
});

describe('the functional tests', () => {
  it.each([
    [{ passed: 1, total: 2, detail: 'one failed' }, 'fail', '1/2: one failed'],
    [{ passed: 0, total: 0, detail: 'nothing ran' }, 'fail', '0/0: nothing ran'],
    [{ passed: 3, total: 3, detail: 'all' }, 'pass', '3/3: all'],
  ])('with the result %j', (summary, result, evidence) => {
    functional(summary);
    expect(check('functional')).toEqual({ result, evidence });
  });

  it('that never ran are unknown', () => {
    sys.db.run('DELETE FROM eval_runs');
    expect(check('functional')).toEqual({ result: 'unknown', evidence: 'no functional test run recorded' });
  });
});

it('needs a stored copy of exactly this text to go back to', () => {
  expect(check('rollback').result).toBe('pass');
  const file = path.join(getCapability(sys, id)!.snapshotPath!, 'SKILL.md');
  fs.chmodSync(file, 0o644);
  fs.appendFileSync(file, 'changed');
  expect(check('rollback')).toEqual({ result: 'fail', evidence: 'no verifiable snapshot' });
});
