import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { createLocalClaudeConnector } from '@synaptome/connectors';
import { getCapability, realPathOf, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, syncSources } from '@synaptome/discovery';
import { type Deps, adoptHostCapability, autonomyState, changeSetting, emergencyStop, ingestInventory, placementRefusal, reviewHostCapability, setAutonomyProfile } from '../src/index';
import { logAutonomy } from '../src/anchor';
import { writeLedger } from '../src/grants';

const origin = 'tui';
let sys: ReturnType<typeof tempSystem>;
let root: string;

beforeEach(() => {
  sys = tempSystem();
  root = realPathOf(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-autonomy-')));
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

const suspend = (times: number) => {
  for (let i = 0; i < times; i++) writeLedger(sys, { capabilityId: 'a.b', version: '1', action: 'suspend', permission: 'none', rule: 'test', why: 'it failed', evidence: [], changes: 'none', undo: 'none', actor: 'test' } as never);
};

describe('the state of autonomy', () => {
  it.each([['observe'], ['autonomous'], ['extended']])('after too many failures, %s decides at most what observing would', (mode) => {
    setAutonomyProfile(sys, { mode: mode as never, failuresToTrip: 2 }, { origin });
    expect(autonomyState(sys)).toMatchObject({ effective: mode, tripped: false });
    suspend(2);
    expect(autonomyState(sys)).toMatchObject({ effective: ['autonomous', 'extended'].includes(mode) ? 'observe' : mode, tripped: true, failures24h: 2, acting: false });
  });
});

describe('a change of the profile', () => {
  it('fills in the folder of the host only when the owner names none', () => {
    const named = path.join(root, 'named');
    fs.mkdirSync(named);
    const opts = { origin, claudeRoot: root };
    expect(setAutonomyProfile(sys, { localInventory: true, inventoryRoots: [named] }, opts).inventoryRoots).toEqual([named]);
    expect(setAutonomyProfile(sys, { localInventory: true }, opts).inventoryRoots).toEqual([named]);
    expect(setAutonomyProfile(sys, { localInventory: true, inventoryRoots: [] }, opts).inventoryRoots).toEqual([]);
    expect(setAutonomyProfile(sys, { localInventory: true }, opts).inventoryRoots).toEqual([root]);
  });

  it('refuses a mode it does not know by naming the modes, and a value that is no list', () => {
    expect(() => setAutonomyProfile(sys, { mode: 'always' as never }, { origin })).toThrow(/autonomy mode must be one of .*autonomous/);
    const before = sys.settings().autonomy;
    expect(() => setAutonomyProfile(sys, { inventoryRoots: 'everywhere' as never }, { origin })).toThrow(/inventoryRoots/);
    expect(sys.settings().autonomy).toEqual(before);
  });

  it.each([
    ['autonomy', { mode: 'autonomous' }],
    ['autonomy.mode', 'autonomous'],
  ])('through the setting %s is the same change, kept in the decision log and only for the owner', (key, value) => {
    expect(() => changeSetting(sys, key, value, { origin: 'mcp' })).toThrow(/only the owner changes it/);
    expect(sys.settings().autonomy.mode).not.toBe('autonomous');
    changeSetting(sys, key, value, { origin, claudeRoot: root });
    expect(sys.settings().autonomy.mode).toBe('autonomous');
    expect(sys.db.all("SELECT reasons FROM autonomy_log WHERE action='profile'")).toEqual([{ reasons: '["profile changed: mode"]' }]);
  });
});

describe('an emergency stop', () => {
  it.each([[undefined, 'emergency stop'], ['a strange install', 'a strange install']])('with the reason %s is logged as %s', (reason, logged) => {
    expect(emergencyStop(sys, { origin: 'mcp', reason })).toMatchObject({ effective: 'stopped', acting: false });
    expect(sys.db.all("SELECT reasons FROM autonomy_log WHERE action='stop'")).toEqual([{ reasons: JSON.stringify([logged]) }]);
  });
});

describe('placing a capability of the host', () => {
  let deps: Deps;
  const notes = () => getCapability(sys, 'local.notes')!;
  const refusal = () => placementRefusal(sys, notes());
  const decided = (decision: string, contentHash: string | null, reason = 'it asks for a shell') => logAutonomy(sys, { capabilityId: 'local.notes', action: 'authorize', decision, actor: 'policy:autonomy', origin: 'cli', reasons: [reason], evidence: contentHash ? { contentHash } : {} });

  beforeEach(async () => {
    fs.mkdirSync(path.join(root, 'skills', 'notes'), { recursive: true });
    fs.writeFileSync(path.join(root, 'skills', 'notes', 'SKILL.md'), '---\nname: notes\ndescription: Write clear release notes from a list of merged changes.\n---\n# Notes\n\nGroup the changes.\n');
    fs.writeFileSync(path.join(root, 'skills', 'notes', 'LICENSE'), 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software');
    deps = { connectors: new ConnectorRegistry().register(createLocalClaudeConnector({ claudeRoot: root })), adapters: buildAdapterRegistry({ claudeRoot: root }) };
    syncSources(sys, deps.connectors);
    await ingestInventory(sys, deps);
  });

  it('is refused before an approval once Synaptome acts alone, and allowed after it', () => {
    expect(refusal()).toBe(null);
    setAutonomyProfile(sys, { mode: 'autonomous' }, { origin });
    expect(refusal()).toBe('autonomous mode places only approved capabilities');
    adoptHostCapability(sys, deps, 'local.notes', { fingerprint: reviewHostCapability(sys, deps, 'local.notes').fingerprint, by: 'owner@terminal' });
    expect(notes().status).toBe('approved');
    expect(refusal()).toBe(null);
  });

  it('is refused by a deny rule also when Synaptome does not act alone', () => {
    setAutonomyProfile(sys, { mode: 'observe' }, { origin });
    setSetting(sys.db, 'policy.denyNamePatterns', ['notes']);
    expect(refusal()).toBe('a deny rule matches its publisher or name');
  });

  it('follows the last decision about the same files', () => {
    setAutonomyProfile(sys, { mode: 'observe' }, { origin });
    const same = notes().contentHash!;
    decided('QUARANTINE', null);
    expect(refusal()).toBe('quarantined by policy (it asks for a shell)');
    decided('QUARANTINE', 'other files');
    expect(refusal()).toBe(null);
    decided('QUARANTINE', same);
    expect(refusal()).toBe('quarantined by policy (it asks for a shell)');
    decided('DENY', null);
    expect(refusal()).toBe(null);
    decided('DENY', same, 'two findings');
    expect(refusal()).toBe('denied by policy (two findings)');
    decided('ALLOW', same);
    expect(refusal()).toBe(null);
  });
});
