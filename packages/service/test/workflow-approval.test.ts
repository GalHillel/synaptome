import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCapability, setSetting, tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { ACTION_PERMISSIONS, type ApiLike, defaultRunners, findWorkflow, getRun, runWorkflow, startRun } from '@synaptome/workflow';
import { createApi, decideWorkflowStep } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  fs.mkdirSync(path.join(claudeRoot, 'skills'));
  const files = [{ path: 'SKILL.md', content: '---\nname: notes\ndescription: Write release notes from merged changes\nlicense: MIT\n---\n# Notes\nLead with user impact.', size: 1 }];
  upsertCapability(sys, { id: 'a.notes', name: 'notes', description: 'Write release notes from merged changes', kind: 'skill', domain: 'docs', tags: ['documentation'], entryFile: 'SKILL.md', license: { spdx: 'MIT', compatible: 'yes', evidence: 'test' }, provenance: { verified: true, method: 'test' }, security: { tier: 'A' } }, { status: 'registered', ...writeSnapshot(sys, 'a.notes', files), body: files[0].content });
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

function acquireRunners() {
  const real = createApi(sys, { claudeRoot, origin: 'workflow' });
  const hash = getCapability(sys, 'a.notes')!.contentHash;
  const found: Record<string, unknown> = {
    'scan.run': { reports: [{ candidateIds: ['c-1'] }] },
    'candidates.evaluate': { capabilityId: 'a.notes', contentHash: hash, state: 'registered', tier: 'A', gate: { decision: 'needs-approval' } },
  };
  const api: ApiLike = { commands: real.commands, call: async (name: string, ...rest: any[]) => found[name] ?? (real.call as any)(name, ...rest) };
  return { real, runners: defaultRunners({ api }) };
}

describe('a capability approved inside a workflow', () => {
  it('is approved by the decision of the owner on that step, and installed', async () => {
    const { runners } = acquireRunners();
    const id = startRun(sys, findWorkflow(sys, 'capability.acquire')!.def, { need: 'release notes' });
    expect((await runWorkflow(sys, id, { runners })).status).toBe('waiting');
    decideWorkflowStep(sys, id, 'approve', { origin: 'owner-cli', approve: true });
    const r = await runWorkflow(sys, id, { runners });
    expect(r.status, JSON.stringify(getRun(sys, id)!.steps.map((s) => s.error))).toBe('succeeded');
    expect(getCapability(sys, 'a.notes')!.status).toBe('approved');
  });

  it('is never approved by a policy, by a step that asks for something else, or by a caller that only claims an approval', async () => {
    const { real, runners } = acquireRunners();
    setSetting(sys.db, 'workflow.policyApproves', ['configuration']);
    const id = startRun(sys, findWorkflow(sys, 'capability.acquire')!.def, { need: 'release notes' });
    await runWorkflow(sys, id, { runners });
    expect(() => decideWorkflowStep(sys, id, 'approve', { origin: 'web', approve: true })).toThrow(/owner's decision/);
    decideWorkflowStep(sys, id, 'approve', { origin: 'owner-cli', approve: true });
    const other = { id: 'a.notes', contentHash: getCapability(sys, 'a.notes')!.contentHash, acceptLicence: 'whatever' };
    await expect((real.call as any)('capabilities.approve', other, { runId: id, step: 'approve' })).rejects.toMatchObject({ code: 'owner-only' });
    await expect((real.call as any)('capabilities.approve', { id: 'a.notes', contentHash: other.contentHash }, { runId: id, step: 'audit' })).rejects.toMatchObject({ code: 'owner-only' });
    const web = createApi(sys, { claudeRoot, origin: 'web' });
    await expect((web.call as any)('capabilities.approve', { id: 'a.notes', contentHash: other.contentHash }, { runId: id, step: 'approve' })).rejects.toMatchObject({ code: 'owner-only' });
    expect(getCapability(sys, 'a.notes')!.status).toBe('registered');
  });
});

it('a step that needs two permissions is not approved when the policy covers one of them', async () => {
  setSetting(sys.db, 'workflow.approvalRequiredFor', ['installation', 'credentials']);
  const def = { id: 'test.two', title: 'Two', permissions: ['installation', 'credentials'], steps: [{ id: 'act', kind: 'api-call', permissions: ['installation', 'credentials'], with: { command: 'updates.check' } }] } as any;
  const id = startRun(sys, def, {});
  expect((await runWorkflow(sys, id, { runners: acquireRunners().runners })).status).toBe('waiting');
  setSetting(sys.db, 'workflow.policyApproves', ['installation']);
  expect(() => decideWorkflowStep(sys, id, 'act', { origin: 'web', approve: true })).toThrow(/owner/);
  setSetting(sys.db, 'workflow.policyApproves', ['installation', 'credentials']);
  expect(() => decideWorkflowStep(sys, id, 'act', { origin: 'web', approve: true })).not.toThrow();
});

it('every action of the API says which permissions a workflow needs for it', () => {
  const actions = Object.entries(createApi(sys, { claudeRoot }).commands).filter(([, c]) => c.kind === 'action').map(([n]) => n);
  expect(actions.filter((n) => !ACTION_PERMISSIONS[n])).toEqual([]);
  expect(Object.keys(ACTION_PERMISSIONS).filter((n) => !actions.includes(n))).toEqual([]);
});
