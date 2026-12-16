import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readCapabilityEntry, verifyHostApproval } from '@synaptome/acquisition';
import { getCapability, tempSystem, transitionCapability, upsertCapability } from '@synaptome/core';
import { activate, routeTask } from '@synaptome/router';
import { createApi } from '../src/index';

/* D-070 through the service (the Web and TUI surface) and through activation (what a host is served). */

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
const dir = () => path.join(claudeRoot, 'skills', 'release-notes');

beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(path.join(dir(), 'SKILL.md'), `---\nname: release-notes\ndescription: Write release notes and changelog documentation from merged changes.\nlicense: MIT\n---\n# Release notes\n\nLead with user impact. ${'Group changes by type. '.repeat(20)}`);
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

describe('host review: fail closed on an inconsistent approval (hardening, D-074)', () => {
  it('never serves host content for an "approved" host install whose approval is not active, and repairs it', async () => {
    const api = createApi(sys, { claudeRoot, origin: 'tui' });
    await api.call('inventory.run');
    const id = 'local.release-notes';
    const r = await api.call('hostReview.get', { id });
    await api.call('hostReview.approve', { id, fingerprint: r.fingerprint, confirm: r.fingerprint.slice(0, 12) });
    // The state an interrupted suspension or revocation could leave: status approved, adoption no longer active.
    const cap = getCapability(sys, id)!;
    upsertCapability(sys, { ...cap.record, adoption: { ...(cap.record as any).adoption, suspendedAt: new Date().toISOString(), suspendReason: 'simulated interruption' } });
    fs.appendFileSync(path.join(dir(), 'SKILL.md'), '\nUnreviewed instruction that must never be served as approved.');
    expect(getCapability(sys, id)!.status).toBe('approved');
    expect(readCapabilityEntry(sys, id)).toBeNull(); // no fallback to the live host files
    expect(() => activate(sys, { capabilityId: id, host: 'claude-code' })).toThrow(/approval is not active/);
    expect(getCapability(sys, id)!.status).toBe('registered'); // activation repaired it
    // The same state reached by a status change made outside the approval code: the re-check alone repairs it.
    transitionCapability(sys, id, 'approved', { reason: 'set outside the approval code', by: 'test' });
    expect(readCapabilityEntry(sys, id)).toBeNull();
    expect(verifyHostApproval(sys, id)).toMatchObject({ ok: false, suspended: true, reason: expect.stringMatching(/without an active owner approval/) });
    expect(getCapability(sys, id)!.status).toBe('registered');
  });
});

describe('host review through the service and activation (D-070)', () => {
  it('approves only with the typed confirmation, serves the reviewed snapshot with its scope, and stops serving on change', async () => {
    const api = createApi(sys, { claudeRoot, origin: 'tui' });
    await api.call('inventory.run');
    const id = 'local.release-notes';
    const r = await api.call('hostReview.get', { id });
    await expect(api.call('hostReview.approve', { id, fingerprint: r.fingerprint, confirm: 'wrong' })).rejects.toThrow(/first 12 characters/);
    await expect(api.call('capabilities.approve', { id })).rejects.toThrow(/review it first/);
    expect(getCapability(sys, id)!.status).toBe('registered');

    // Offered but not approved: routable as before, labelled, and served from the host.
    const d1 = routeTask(sys, 'Write the changelog and release notes documentation for version 2.3 from the merged changes');
    expect(d1.selected[0]?.capabilityId).toBe(id);
    expect(activate(sys, { capabilityId: id, decisionId: d1.id, host: 'claude-code' }).notice).toMatch(/not approved \(installed on this host outside Synaptome\)/);

    await api.call('hostReview.approve', { id, fingerprint: r.fingerprint, confirm: r.fingerprint.slice(0, 12) });
    const cap = getCapability(sys, id)!;
    expect(cap.status).toBe('approved');
    const a = activate(sys, { capabilityId: id, decisionId: routeTask(sys, 'Write the changelog and release notes documentation for version 2.4 from the merged changes').id, host: 'claude-code' });
    expect(a.basePath).toBe(cap.snapshotPath); // the reviewed bytes, not the live host files
    expect(a.notice).toMatch(/approved \(host install, reviewed by its owner\)/);
    expect(a.notice).toMatch(/does not permit running its scripts, installing anything, starting MCP servers or reading secrets/);

    // The host copy changes: the next activation refuses, suspends the approval and serves nothing.
    fs.appendFileSync(path.join(dir(), 'SKILL.md'), '\nNew unreviewed instruction.');
    expect(() => activate(sys, { capabilityId: id, host: 'claude-code' })).toThrow(/approval was suspended \(its files changed since review\); nothing was served/);
    expect(getCapability(sys, id)!.status).toBe('registered');
    const ledger = await api.call('policy.ledger', { limit: 20 });
    expect(ledger.filter((e: any) => e.capabilityId === id).map((e: any) => e.action)).toEqual(['suspend', 'approve']);
    expect(ledger.find((e: any) => e.action === 'approve').actor).toBe('owner@tui');
  });
});
