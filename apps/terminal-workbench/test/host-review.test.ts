import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCapability, tempSystem } from '@synaptome/core';
import { createApi } from '@synaptome/service';
import { hostReviewActions } from '../src/kit';
import { view as grants } from '../src/views/grants';
import { view as integrations } from '../src/views/integrations';
import { scanText, view as sources } from '../src/views/sources';

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  const dir = path.join(claudeRoot, 'skills', 'notes');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: notes\ndescription: Write release notes from merged changes.\n---\n# Notes\n\n${'Lead with user impact. '.repeat(20)}`);
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

describe('TUI host review actions', () => {
  it('needs the typed confirmation and, for an unknown licence, a reason; then revokes with a reason', async () => {
    const api = createApi(sys, { claudeRoot, origin: 'tui' });
    await api.call('inventory.run');
    const id = 'local.notes';
    const act = (label: string) => hostReviewActions(getCapability(sys, id))!.find((a) => a.label.startsWith(label))!;
    const { fingerprint } = await api.call('hostReview.get', { id });

    expect(await act('Review').run(api, '')).toContain(`fingerprint ${fingerprint}`);
    await expect(act('Approve').run(api, 'wrongprefix0')).rejects.toThrow(/first 12 characters/);
    expect(await act('Approve').run(api, fingerprint.slice(0, 12))).toMatch(/licence .* needs your stated acceptance/);
    expect(getCapability(sys, id)!.status).toBe('registered');

    expect(await act('Approve').run(api, `${fingerprint.slice(0, 12)} my own personal skill, local use only`)).toMatch(/approved/);
    expect(getCapability(sys, id)!).toMatchObject({ status: 'approved' });
    expect((getCapability(sys, id)!.record as any).licenceAccepted).toMatchObject({ reason: 'my own personal skill, local use only', by: 'owner@tui' });

    expect(await act('Revoke').run(api, 'no longer needed')).toMatch(/revoked/);
    expect(getCapability(sys, id)!.status).toBe('registered');
  });
});

it('the source list is wide enough for the longest scan state', () => {
  const width = sources.columns.find((c) => c.title === 'Scanned')!.width;
  const states = [{ scanState: 'never-scanned' }, { scanState: 'failed-only', scans: 120 }, { scanState: 'partial-only', lastPartialAt: '2026-12-22T14:01:00.000Z' }, { scanState: 'complete', lastCompleteAt: '2026-12-22T14:01:00.000Z' }];
  for (const s of states) expect(scanText(s).length, scanText(s)).toBeLessThanOrEqual(width);
  expect(states.map(scanText).join()).toMatch(/partial only, 12-22/);
});

it('a grant shows its decisions, however many others came after them', async () => {
  const enter = (rule: string, capabilityId: string) => sys.db.run("INSERT INTO decision_ledger (at, capability_id, version, action, permission, rule, why, evidence, changes, undo, actor) VALUES ('2026-01-01T00:00:00.000Z', ?, '', 'approve', 'p', ?, 'w', '[]', '', '', 'policy')", capabilityId, rule);
  enter('g-1', 'acme.old');
  for (let i = 0; i < 205; i++) enter('g-2', `acme.n${i}`);
  const raw = { id: 'g-1', preset: 'static', permissions: [], publishers: [], riskClasses: [], usedToday: 0, dailyBudget: 1, expiresAt: '2099-01-01T00:00:00.000Z', state: 'active' };
  const text = JSON.stringify(await grants.inspect(createApi(sys, { claudeRoot, origin: 'tui' }), { id: 'g-1', cells: [], raw }));
  expect(text).toContain('acme.old');
  expect(text).not.toContain('acme.n');
});

it('the versions name a host that is out of date, and say when they cannot be read', async () => {
  const panel = { running: { version: '1', where: 'x' }, schema: { database: 1, code: 1, note: '' }, npm: {}, service: { state: 'stopped' }, lastUpgrade: null, projects: [], sessions: [], hosts: [{ host: 'codex', project: null, stale: 'written by another version' }] };
  const shown = async (versions: () => Promise<any>) => {
    const api = createApi(sys, { claudeRoot, origin: 'tui', versions });
    const items = await integrations.load(api, '');
    const row = items.find((i) => i.id.startsWith('version:'))!;
    return { list: JSON.stringify(items), detail: JSON.stringify(await integrations.inspect(api, row)) };
  };
  const stale = await shown(async () => panel);
  for (const text of [stale.list, stale.detail]) expect(text).toMatch(/codex.*written by another version/);
  const broken = await shown(async () => { throw new Error('the panel broke'); });
  for (const text of [broken.list, broken.detail]) expect(text).toContain('the panel broke');
});
