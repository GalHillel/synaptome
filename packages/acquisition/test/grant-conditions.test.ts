import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCapability, setSetting, tempSystem, transitionCapability, writeSnapshot } from '@synaptome/core';
import { applyStandingPolicy, applySuspensions, computeStages, createGrant, grantCovering, listGrants, listLedger, recordStages, revokeGrant, riskClass, suspendCapability, undoDecision, writeLedger } from '../src/grants';
import { addFoundSkill } from './found-skill';

const id = 'acme.notes';
let sys: ReturnType<typeof tempSystem>;
beforeEach(() => { sys = tempSystem(); });
afterEach(() => sys.dispose());

const grant = (more = {}) => createGrant(sys, { preset: 'balanced', publishers: ['acme'], by: 'owner', ...more });
const change = (patch: Record<string, unknown>) => sys.db.run('UPDATE capabilities SET record=? WHERE id=?', JSON.stringify({ ...getCapability(sys, id)!.record, ...patch }), id);
const events = (type: string) => sys.db.all<{ payload: string }>('SELECT payload FROM events WHERE type=? ORDER BY id', type).map((e) => JSON.parse(e.payload));
const status = () => getCapability(sys, id)!.status;
const allow = (gatePassed = true) => applyStandingPolicy(sys, id, gatePassed, ['checked']);

describe('a standing grant', () => {
  it('is made only from a known preset, for named publishers and within its limits', () => {
    expect(() => grant({ preset: 'generous' })).toThrow('unknown preset "generous" (conservative, balanced)');
    expect(() => grant({ publishers: [' '] })).toThrow(/must name the publishers/);
    for (const days of [0, 366, Number.NaN]) expect(() => grant({ days })).toThrow(/within 1 to 365 days/);
    for (const dailyBudget of [0, 101, Number.NaN]) expect(() => grant({ dailyBudget })).toThrow(/1 to 100 automatic decisions/);
    expect(listGrants(sys)).toEqual([]);
    expect(grant({ days: 1, dailyBudget: 1 })).toMatchObject({ dailyBudget: 1 });
    expect(grant({ days: 365, dailyBudget: 100 })).toMatchObject({ dailyBudget: 100 });
  });

  it('that allows nothing needs no publisher', () => {
    expect(createGrant(sys, { preset: 'conservative', publishers: [], by: 'owner' })).toMatchObject({ permissions: [], publishers: [] });
  });

  it('is taken back once, with a reason, and both steps are in the event log', () => {
    const g = grant();
    expect(events('policy.grant-created')).toMatchObject([{ preset: 'balanced', publishers: ['acme'], by: 'owner' }]);
    expect(() => revokeGrant(sys, g.id, 'owner', ' ')).toThrow('a reason is required');
    expect(listGrants(sys)).toHaveLength(1);
    revokeGrant(sys, g.id, 'owner', 'no longer needed');
    expect(events('policy.grant-revoked')).toEqual([{ by: 'owner', reason: 'no longer needed' }]);
    expect(listGrants(sys)).toEqual([]);
    expect(listGrants(sys, { all: true })).toMatchObject([{ id: g.id, revokeReason: 'no longer needed' }]);
    expect(() => revokeGrant(sys, g.id, 'owner', 'again')).toThrow(`no active grant "${g.id}"`);
  });
});

describe('the risk of a skill', () => {
  it('is unknown when there is no such skill', () => {
    expect(riskClass(sys, id)).toEqual({ cls: 'unknown', reasons: ['no capability'] });
  });

  it('is low for plain instructions', () => {
    addFoundSkill(sys, id);
    expect(riskClass(sys, id)).toEqual({ cls: 'instruction-only', reasons: [] });
  });

  it.each([
    ['its tier', { security: { tier: 'B', trust: 'REVIEWED_COMMUNITY' } }, 'executable', 'Tier B (scripts, hooks, MCP or install steps)'],
    ['a program', { executables: ['a.sh', 'b.sh'] }, 'unknown', '2 executable file(s)'],
    ['a closed licence', { license: { spdx: 'BUSL-1.1', compatible: 'no', evidence: 'LICENSE' } }, 'unknown', 'licence BUSL-1.1 not confirmed compatible'],
    ['no licence', { license: { spdx: '', compatible: 'unknown', evidence: 'none' } }, 'unknown', 'licence unknown not confirmed compatible'],
  ])('is higher because of %s, which it names', (_, patch, cls, reason) => {
    addFoundSkill(sys, id);
    change(patch);
    expect(riskClass(sys, id)).toEqual({ cls, reasons: [reason] });
  });

  it('is higher when its first lines ask for more than instructions', () => {
    addFoundSkill(sys, id);
    const snap = writeSnapshot(sys, id, [{ path: 'SKILL.md', content: '---\nname: notes\nhooks: run.sh\n---\n# Notes\n', size: 1 }]);
    sys.db.run('UPDATE capabilities SET content_hash=?, snapshot_path=? WHERE id=?', snap.contentHash, snap.snapshotPath, id);
    expect(riskClass(sys, id)).toEqual({ cls: 'unknown', reasons: ['frontmatter declares "hooks"', 'no audit of this version'] });
  });

  it('is higher for another kind, and for a version that was not audited', () => {
    addFoundSkill(sys, id);
    sys.db.run("UPDATE capabilities SET kind='mcp-server' WHERE id=?", id);
    sys.db.run('DELETE FROM audits');
    expect(riskClass(sys, id)).toEqual({ cls: 'unknown', reasons: ['no audit of this version', 'kind mcp-server is not instruction-only'] });
  });

  it('counts the findings of the last audit, but not a remark and not the style', () => {
    const { contentHash } = addFoundSkill(sys, id);
    const found = (...list: { category: string; severity: string; message: string }[]) => sys.db.run('UPDATE audits SET findings=? WHERE content_hash=?', JSON.stringify(list), contentHash);
    found({ category: 'network', severity: 'info', message: 'names an address' }, { category: 'quality', severity: 'high', message: 'has no title' });
    expect(riskClass(sys, id).cls).toBe('instruction-only');
    found({ category: 'network', severity: 'low', message: 'sends a request' });
    expect(riskClass(sys, id)).toEqual({ cls: 'unknown', reasons: ['network: sends a request'] });
  });
});

describe('what a grant covers', () => {
  beforeEach(() => { addFoundSkill(sys, id); });
  const covers = (permission: 'approve-static-skill' | 'auto-upgrade' = 'approve-static-skill') => grantCovering(sys, id, permission);

  it('is nothing without a grant, after it ended or for an unknown skill', () => {
    expect(covers()).toEqual({ grant: null, why: 'no standing grant includes approve-static-skill (the default is to ask)' });
    grant({ days: 1, now: new Date(Date.now() - 2 * 864e5) });
    createGrant(sys, { preset: 'conservative', publishers: ['acme'], by: 'owner' });
    expect(covers().why).toMatch(/^no standing grant includes/);
    expect(grantCovering(sys, 'no.such', 'auto-upgrade')).toEqual({ grant: null, why: 'no capability' });
  });

  it('is the code of the publisher it names', () => {
    const g = grant();
    expect(covers()).toMatchObject({ grant: { id: g.id }, why: `${g.id} (balanced) covers approve-static-skill for publisher acme, risk class instruction-only` });
  });

  it('is not the code of somebody else, also when a listing states the name of the publisher', () => {
    grant();
    sys.db.run("UPDATE candidates SET repo='mallory/skills', publisher_key='github:mallory'");
    expect(covers()).toEqual({ grant: null, why: 'no active grant names the publisher that holds this code (mallory; the listing says acme)' });
    sys.db.run("UPDATE candidates SET publisher='Mallory'");
    expect(covers().why).toBe('no active grant names the publisher that holds this code (mallory)');
    sys.db.run("UPDATE candidates SET repo=NULL, publisher_key=NULL, publisher='acme'");
    expect(covers()).toEqual({ grant: null, why: 'the publisher is only a name the listing states (acme); a grant covers code held by a named publisher' });
  });

  it('is not another kind and not a higher risk', () => {
    const g = grant();
    change({ executables: ['a.sh'] });
    expect(covers()).toEqual({ grant: null, why: `${g.id} covers instruction-only; this version is unknown (1 executable file(s))` });
    change({ executables: [] });
    sys.db.run("UPDATE capabilities SET kind='mcp-server' WHERE id=?", id);
    expect(covers()).toEqual({ grant: null, why: 'no active grant names the publisher that holds this code (acme)' });
  });

  it('is judged by the publisher of the record when the skill was found in no source', () => {
    const g = grant();
    sys.db.run('UPDATE capabilities SET candidate_id=NULL WHERE id=?', id);
    change({ publisher: 'Acme' });
    expect(covers().grant).toMatchObject({ id: g.id });
    change({ publisher: '' });
    expect(covers()).toMatchObject({ grant: null, why: expect.stringMatching(/^the publisher is only a name the listing states/) });
  });

  it('ends for the day at its budget, and an undone decision does not count', () => {
    const g = grant({ dailyBudget: 1 });
    const { ledgerId } = allow();
    expect(covers()).toEqual({ grant: null, why: `${g.id} reached its daily budget of 1` });
    undoDecision(sys, ledgerId!, 'owner');
    expect(covers().grant).toMatchObject({ id: g.id });
  });
});

describe('an approval by a grant', () => {
  beforeEach(() => { addFoundSkill(sys, id); });

  it('is written with its rule, its reason and the way back', () => {
    const g = grant();
    const done = allow();
    expect(done).toMatchObject({ approved: true });
    expect(status()).toBe('approved');
    expect(listLedger(sys, { capabilityId: id })).toMatchObject([{ id: done.ledgerId, action: 'approve', rule: g.id, evidence: ['checked'], undo: `synaptome policy undo ${done.ledgerId}`, actor: 'policy', undoneAt: null }]);
    expect(events('policy.decision')).toEqual([{ ledgerId: done.ledgerId, action: 'approve', rule: g.id }]);
    expect(sys.db.get<{ status: string }>("SELECT status FROM stage_results WHERE capability_id=? AND stage='auto-approved'", id)).toEqual({ status: 'granted' });
  });

  it('needs a known skill that waits, a passed gate, a grant and no emergency stop', () => {
    expect(applyStandingPolicy(sys, 'no.such', true, [])).toEqual({ approved: false, why: 'no capability' });
    expect(allow()).toMatchObject({ approved: false, why: expect.stringMatching(/^no standing grant includes/) });
    grant();
    expect(allow(false)).toEqual({ approved: false, why: 'the promotion gate did not pass every check' });
    setSetting(sys.db, 'autonomy.emergencyStop', true);
    expect(allow()).toEqual({ approved: false, why: 'the emergency stop is on' });
    setSetting(sys.db, 'autonomy.emergencyStop', false);
    expect(status()).toBe('registered');
    expect(allow().approved).toBe(true);
    expect(allow()).toEqual({ approved: false, why: 'status approved: only a person can change it' });
  });

  it('is undone once, and only while it is the one in force', () => {
    grant();
    const first = allow().ledgerId!;
    expect(() => undoDecision(sys, 999, 'owner')).toThrow('no decision #999');
    expect(undoDecision(sys, first, 'owner')).toMatchObject({ id: first, undoneAt: expect.any(String) });
    expect(status()).toBe('registered');
    expect(() => undoDecision(sys, first, 'owner')).toThrow(`decision #${first} was already undone`);
    const other = writeLedger(sys, { capabilityId: id, version: '1', action: 'suspend', permission: null, rule: 'r', why: 'w', evidence: [], changes: '', undo: '', actor: 'a' });
    expect(() => undoDecision(sys, other, 'owner')).toThrow(`decision #${other} (suspend) has nothing to undo`);
  });

  it('takes the same text back wherever it was approved automatically, and leaves what a person approved', () => {
    for (const other of ['bolt.notes', 'coil.notes']) addFoundSkill(sys, other);
    grant({ publishers: ['acme', 'bolt'] });
    const first = allow().ledgerId!;
    expect(applyStandingPolicy(sys, 'bolt.notes', true, []).approved).toBe(true);
    transitionCapability(sys, 'coil.notes', 'approved', { reason: 'read it', by: 'owner' });
    undoDecision(sys, first, 'owner');
    expect(['acme.notes', 'bolt.notes', 'coil.notes'].map((x) => getCapability(sys, x)!.status)).toEqual(['registered', 'registered', 'approved']);
  });

  it('is undone for a skill that a person took back before, and keeps the earlier reason', () => {
    grant();
    const first = allow().ledgerId!;
    const adoption = { by: 'policy', revokedAt: '2030-01-01T00:00:00.000Z', revokeReason: 'earlier' };
    change({ adoption });
    sys.db.run("UPDATE capabilities SET status='registered' WHERE id=?", id);
    undoDecision(sys, first, 'owner');
    expect(getCapability(sys, id)!.record.adoption).toEqual(adoption);
  });

  it('is undone also when its skill or its place in the history is gone', () => {
    grant();
    const first = allow().ledgerId!;
    sys.db.run('DELETE FROM capability_transitions');
    expect(undoDecision(sys, first, 'owner').undoneAt).not.toBeNull();
    const second = writeLedger(sys, { capabilityId: 'no.such', version: '1', action: 'approve', permission: null, rule: 'r', why: 'w', evidence: [], changes: '', undo: '', actor: 'a' });
    expect(undoDecision(sys, second, 'owner').undoneAt).not.toBeNull();
  });

  it('that a later approval replaced is not undone', () => {
    grant();
    const first = allow().ledgerId!;
    suspendCapability(sys, id, 'a look at it');
    sys.db.run("UPDATE capabilities SET status='approved' WHERE id=?", id);
    sys.db.run("INSERT INTO capability_transitions (capability_id, from_status, to_status, reason, actor, at) VALUES (?, 'registered', 'approved', 'read it', 'owner', '2030-01-02T00:00:00.000Z')", id);
    expect(() => undoDecision(sys, first, 'owner')).toThrow(/is no longer in force: acme\.notes was approved again on 2030-01-02 by owner/);
    expect(status()).toBe('approved');
  });
});

describe('a suspension', () => {
  beforeEach(() => {
    addFoundSkill(sys, id);
    grant();
    allow();
  });

  it('is only for an approved skill', () => {
    expect(suspendCapability(sys, 'no.such', 'r')).toBe(false);
    expect(suspendCapability(sys, id, 'r')).toBe(true);
    expect(suspendCapability(sys, id, 'r')).toBe(false);
    expect(listLedger(sys, { rule: 'automatic suspension' })).toHaveLength(1);
  });

  it('does not touch a skill without a reason', () => {
    expect(applySuspensions(sys)).toEqual([]);
    expect(status()).toBe('approved');
  });

  it.each([['deprecated'], ['deleted']])('follows a source that lists it as %s', (upstream) => {
    sys.db.run('UPDATE candidates SET upstream_status=?, upstream_status_at=?', upstream, '2020-01-01');
    expect(applySuspensions(sys)).toEqual([{ capabilityId: id, reason: `the source lists it as ${upstream}` }]);
    expect(status()).toBe('registered');
  });

  it('does not follow a listing as active', () => {
    sys.db.run("UPDATE candidates SET upstream_status='active', upstream_status_at='2030-01-01'");
    expect(applySuspensions(sys)).toEqual([]);
  });

  it('gives the listing as the reason also when its code moved, and the move alone until somebody saw it', () => {
    const move = (acknowledgedAt?: string) => sys.db.run('UPDATE candidates SET signals=?', JSON.stringify({ publisherChange: { from: { repo: 'acme/skills' }, to: { repo: 'other/skills' }, acknowledgedAt } }));
    move('2026-01-01');
    expect(applySuspensions(sys)).toEqual([]);
    move();
    sys.db.run("UPDATE candidates SET upstream_status='deleted'");
    expect(applySuspensions(sys)).toEqual([{ capabilityId: id, reason: 'the source lists it as deleted' }]);
    sys.db.run("UPDATE candidates SET upstream_status='active'");
    sys.db.run("UPDATE capabilities SET status='approved' WHERE id=?", id);
    expect(applySuspensions(sys)).toEqual([{ capabilityId: id, reason: 'the upstream moved from acme/skills to other/skills' }]);
  });

  it('follows a deny rule of the owner', () => {
    setSetting(sys.db, 'policy.denyNamePatterns', ['notes']);
    expect(applySuspensions(sys)).toEqual([{ capabilityId: id, reason: 'a deny rule matches its publisher or name' }]);
  });
});

it('an unknown skill has no stages', () => {
  expect(computeStages(sys, 'no.such')).toEqual([]);
  expect(recordStages(sys, 'no.such')).toEqual([]);
  expect(sys.db.get('SELECT COUNT(*) n FROM stage_results')).toEqual({ n: 0 });
});
