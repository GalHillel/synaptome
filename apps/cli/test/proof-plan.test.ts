import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FROZEN, changedSince, signatures } from '../../../scripts/proof/freeze';
import { mixedTasks } from '../../../scripts/proof/mixed/index';
import { SETTINGS, mixedRound, pilot, pilotTasks, routine, sampledVersions } from '../../../scripts/proof/plan';

const PROOF = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'proof');
const count = <T>(list: T[], key: (item: T) => unknown) => Object.fromEntries([...Map.groupBy(list, key)].map(([k, v]) => [String(k), v.length]));

describe('the frozen plan of the proof', () => {
  it('uses the tasks, checks, settings and analysis that were signed', () => {
    expect(changedSince(JSON.parse(fs.readFileSync(FROZEN, 'utf8')))).toEqual([]);
  });

  it('notices a changed, a missing and an added file, and not the kind of line ends', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-frozen-'));
    for (const file of Object.keys(signatures())) {
      fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
      fs.writeFileSync(path.join(copy, file), fs.readFileSync(path.join(PROOF, file), 'utf8').replace(/\r?\n/g, '\r\n'));
    }
    const frozen = signatures();
    expect(changedSince(frozen, copy)).toEqual([]);
    fs.appendFileSync(path.join(copy, 'mixed', 'fix.ts'), '\n');
    expect(changedSince(frozen, copy)).toEqual(['mixed/fix.ts']);
    const { 'plan.ts': _, ...without } = frozen;
    expect(changedSince({ ...without, 'gone.ts': 'x' })).toEqual(['gone.ts', 'plan.ts']);
    fs.rmSync(copy, { recursive: true });
  });

  it('has a pilot of 48 sessions: twelve tasks, at least two of every type, once in each of four arms', () => {
    const sessions = pilot();
    const chosen = pilotTasks();
    expect([sessions.length, new Set(chosen).size]).toEqual([48, 12]);
    expect(count(sessions, (s) => `${s.environment} ${s.synaptome}`)).toEqual({ 'clean false': 12, 'clean true': 12, 'crowded false': 12, 'crowded true': 12 });
    expect(Object.values(count(chosen, (id) => mixedTasks.find((t) => t.id === id)!.type)).sort()).toEqual([2, 2, 2, 3, 3]);
    expect(pilot()).toEqual(sessions);
  });

  it('has rounds of 240 sessions in an order of their own, and the simple tasks in the first one only', () => {
    expect([1, 2, 3].map((round) => mixedRound(round).length)).toEqual([288, 240, 240]);
    expect(mixedRound(2).map((s) => s.task)).not.toEqual(mixedRound(3).map((s) => s.task));
    expect(new Set(mixedRound(1).slice(0, 40).map((s) => s.synaptome)).size).toBe(2);
  });

  it('runs all forty versions with Synaptome and ten of them without it, for one family also in the clean environment', () => {
    const plan = routine();
    expect(plan.filter((r) => r.synaptome).map((r) => r.versions.length)).toEqual([40, 40, 40, 40, 40, 40]);
    expect(plan.filter((r) => !r.synaptome).map((r) => r.versions.length)).toEqual([10, 10, 10, 10, 10, 10]);
    expect(plan.filter((r) => r.environment === 'clean').length).toBe(2);
    expect(sampledVersions('sales')).not.toEqual(sampledVersions('errors'));
    expect(SETTINGS.pilotStopsBelow).toBe(0.4);
  });
});
