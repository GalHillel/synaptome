import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Deps } from '@synaptome/acquisition';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { LOCKFILE, applyBootstrap, bootstrapFromLock, planBootstrap, rollbackBootstrap } from '../src/bootstrap';
import { bridgeInit, bridgeRemove, bridgeUpdate } from '../src/commands/bridge';
import { materializeSelection, placedSkills, removeWithdrawnPlaced } from '../src/materialize';

let sys: ReturnType<typeof tempSystem>;
let base: string;
let project: string;
let deps: Deps;

beforeEach(() => {
  sys = tempSystem();
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-crlf-')));
  project = path.join(base, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ devDependencies: { vitest: '2.0.0' } }));
  fs.writeFileSync(path.join(project, '.mcp.json'), '{\n    "mcpServers": { "theirs": { "command": "node" } }\n}\n');
  vi.stubEnv('SYNAPTOME_CLAUDE_ROOT', path.join(base, 'claude'));
  vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'synaptome.mjs'));
  deps = { connectors: new ConnectorRegistry(), adapters: buildAdapterRegistry({ claudeRoot: path.join(base, 'claude') }) };
  approve('approved');
});
afterEach(() => {
  vi.unstubAllEnvs();
  sys.dispose();
  fs.rmSync(base, { recursive: true, force: true });
});

function approve(status: 'approved' | 'rejected') {
  const files = [{ path: 'SKILL.md', content: '---\nname: vitest-testing\ndescription: Write and fix Vitest unit tests\n---\n# Vitest\nRead the test first.', size: 1 }, { path: 'LICENSE', content: 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software\n', size: 1 }];
  upsertCapability(sys, { id: 'acme.vitest-testing', name: 'vitest-testing', description: 'Write and fix Vitest unit tests', kind: 'skill', domain: 'engineering', tags: ['vitest', 'testing'], entryFile: 'SKILL.md', security: { tier: 'A' }, license: { spdx: 'MIT', evidence: 'LICENSE', compatible: 'yes' } } as any, { status, ...writeSnapshot(sys, 'acme.vitest-testing', files), body: files[0].content });
}

function checkOutAgain(dir: string) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) checkOutAgain(p);
    else fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/\r?\n/g, '\r\n'));
  }
}
const tree = () => (fs.readdirSync(project, { recursive: true }) as string[]).sort();

it('disconnecting takes everything back after the line endings of the project changed', () => {
  const before = fs.readFileSync(path.join(project, '.mcp.json'), 'utf8');
  bridgeInit(sys, project, { hook: true, mcp: true });
  checkOutAgain(project);
  expect(bridgeUpdate(sys, project).kept).toEqual([]);
  checkOutAgain(project);
  expect(bridgeRemove(sys, project).kept).toEqual([]);
  expect(tree()).toEqual(['.mcp.json', 'package.json']);
  expect(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8')).toBe(before);
});

it('a skill that was withdrawn leaves the project also when its line endings changed', () => {
  materializeSelection(sys, project, ['acme.vitest-testing']);
  checkOutAgain(project);
  expect(placedSkills(project, sys.home)[0].state).toBe('ok');
  expect(materializeSelection(sys, project, ['acme.vitest-testing']).skipped).toEqual([]);
  checkOutAgain(project);
  approve('rejected');
  expect(removeWithdrawnPlaced(sys, project)).toEqual({ removed: ['syn-vitest-testing'], kept: [] });
  expect(fs.existsSync(path.join(project, '.claude', 'skills', 'syn-vitest-testing'))).toBe(false);
});

it('a text that really changed is still kept', () => {
  materializeSelection(sys, project, ['acme.vitest-testing']);
  const file = path.join(project, '.claude', 'skills', 'syn-vitest-testing', 'SKILL.md');
  fs.appendFileSync(file, '\r\nmine\r\n');
  approve('rejected');
  const said = { removed: [], kept: [{ capabilityId: 'acme.vitest-testing', reason: expect.stringMatching(/withdrawn.*edited/) }] };
  expect([removeWithdrawnPlaced(sys, project), removeWithdrawnPlaced(sys, project)]).toEqual([said, said]);
  expect(fs.readFileSync(file, 'utf8')).toContain('mine');
});

it('the lockfile is still known after its line endings changed', async () => {
  const before = tree();
  applyBootstrap(sys, deps, planBootstrap(sys, project));
  const lock = path.join(project, LOCKFILE);
  checkOutAgain(project);
  expect(() => applyBootstrap(sys, deps, planBootstrap(sys, project))).not.toThrow();
  checkOutAgain(project);
  expect((await bootstrapFromLock(sys, deps, project, lock)).problems).toEqual([]);
  expect(rollbackBootstrap(sys, project).kept).toEqual([]);
  expect(tree()).toEqual(before);
});
