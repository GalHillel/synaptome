import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCapability, tempSystem } from '@synaptome/core';
import { createApi } from '@synaptome/service';
import { hostReviewActions } from '../src/kit';

/* D-070 in the TUI: review, approve with the typed confirmation (and a licence reason when one is needed), revoke. */

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  const dir = path.join(claudeRoot, 'skills', 'notes');
  fs.mkdirSync(dir, { recursive: true });
  // No licence anywhere: approval needs the owner's stated acceptance.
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
