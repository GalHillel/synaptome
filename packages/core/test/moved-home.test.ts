import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { getCapability, openSystem, snapshotProvider, upsertCapability, writeSnapshot } from '../src/index';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-move-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it.each([['moved', true], ['copied', false], ['from before locations were noted', false]])('a home that was %s serves its own files', (name, move) => {
  const a = path.join(root, `${name}-a`);
  const b = path.join(root, `${name}-b`);
  const sys = openSystem(a);
  const files = [{ path: 'SKILL.md', content: 'x', size: 1 }];
  upsertCapability(sys, { id: 'h.x', name: 'x', description: 'd', kind: 'skill' }, { status: 'approved', ...writeSnapshot(sys, 'h.x', files) });
  sys.db.run("INSERT INTO installations (id, capability_id, host, scope, target_path, content_hash, status, created_at, updated_at) VALUES ('i','h.x','claude-code','real',?,'h','removed','t','t')", `${a}-elsewhere`);
  sys.close();
  if (name.startsWith('from')) fs.rmSync(path.join(a, '.location'));
  if (move) fs.renameSync(a, b);
  else fs.cpSync(a, b, { recursive: true });
  const moved = openSystem(b);
  expect(getCapability(moved, 'h.x')!.snapshotPath!.startsWith(b)).toBe(true);
  expect(snapshotProvider(moved).read('h.x')!.files[0].content).toBe('x');
  expect(moved.db.get<any>('SELECT target_path p FROM installations')!.p).toBe(`${a}-elsewhere`);
  moved.close();
  if (!move) {
    const original = openSystem(a);
    expect(getCapability(original, 'h.x')!.snapshotPath!.startsWith(a)).toBe(true);
    original.close();
  }
});

it('a home that was noted with a closing separator still finds its files after a move', () => {
  const a = path.join(root, 'closed-a');
  const b = path.join(root, 'closed-b');
  const sys = openSystem(a);
  upsertCapability(sys, { id: 'h.x', name: 'x', description: 'd', kind: 'skill' }, { status: 'approved', ...writeSnapshot(sys, 'h.x', [{ path: 'SKILL.md', content: 'x', size: 1 }]) });
  sys.close();
  fs.writeFileSync(path.join(a, '.location'), `${a}${path.sep}`);
  fs.renameSync(a, b);
  const moved = openSystem(b);
  expect(snapshotProvider(moved).read('h.x')?.files[0].content).toBe('x');
  moved.close();
});
