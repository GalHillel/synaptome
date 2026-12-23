import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { autonomyState, changeSetting, setAutonomyProfile } from '../src/index';
import { writeLedger } from '../src/grants';

const origin = 'tui';
let sys: ReturnType<typeof tempSystem>;
let root: string;

beforeEach(() => {
  sys = tempSystem();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-autonomy-')));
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
