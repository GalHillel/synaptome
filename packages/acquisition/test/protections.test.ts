import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { createLocalClaudeConnector } from '@synaptome/connectors';
import { type DiscoveryConnector, type FetchedFile, getCapability, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { type Deps, approve, downgrade, evaluateAutonomy, evaluateCandidate, getInstallation, ingestInventory, install, listLedger, reject, setAutonomyProfile } from '../src/index';
import { ownerWithdrawal } from '../src/lineage';

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
const file = (p: string, content: string): FetchedFile => ({ path: p, content, size: content.length });
const guide = (name: string) => `---\nname: ${name}\ndescription: Write clear release notes from a list of merged changes. Use when the user asks for a changelog or release summary.\n---\n# Guide\n\n## Workflow\n1. Group the changes by the people who notice them.\n2. Explain each entry in plain language.\n\n## Example\nInput: three merged changes. Output: three short lines.\n`;

let sys: ReturnType<typeof tempSystem>;
let root: string;
let claudeRoot: string;
let deps: Deps;
let files: FetchedFile[];

beforeEach(() => {
  sys = tempSystem();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-protect-')));
  claudeRoot = path.join(root, 'claude');
  fs.mkdirSync(path.join(claudeRoot, 'skills'), { recursive: true });
  files = [file('SKILL.md', guide('notes')), file('LICENSE', MIT)];
  const connector: DiscoveryConnector = {
    id: 'fx', kind: 'fixture', title: 'Fixture', description: '', official: false,
    health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
    search: async () => ({ drafts: [{ externalId: 'acme/skills:notes', kind: 'skill', name: 'notes', description: 'Release notes helper', repo: 'acme/skills', path: 'notes', ref: 'main', publisher: 'acme' } as any] }),
    fetchPackage: async () => ({ files, skipped: [], provenance: { url: 'https://example.test/notes', method: 'fixture pinned ref', verified: true } }),
  };
  deps = { connectors: new ConnectorRegistry().register(connector).register(createLocalClaudeConnector({ claudeRoot })), adapters: buildAdapterRegistry({ claudeRoot }) };
  syncSources(sys, deps.connectors);
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

async function evaluate(): Promise<string> {
  const { candidateIds } = await scan(sys, deps.connectors.get('fx'), { mode: 'broad' });
  const found = candidateIds[0] ?? sys.db.get<{ id: string }>("SELECT id FROM candidates WHERE source_id='fx'")!.id;
  return (await evaluateCandidate(sys, deps, found)).capabilityId!;
}
async function approved(): Promise<string> {
  const id = await evaluate();
  if (getCapability(sys, id)!.status !== 'approved') approve(sys, deps, id, { acceptLicence: 'test fixture' });
  return id;
}
const sandbox = { host: 'claude-code', scope: 'sandbox' } as const;
const real = { host: 'claude-code', scope: 'real', confirmReal: true } as const;

it('an update that only changes where a dependency comes from counts as a material change', async () => {
  const needs = (spec: string) => file('package.json', JSON.stringify({ name: 'notes', version: '1.0.0', dependencies: { 'left-pad': spec } }));
  files = [...files, needs('1.0.0')];
  const id = await approved();
  files = [...files.slice(0, 2), needs('https://x.example/p.tgz')];
  await evaluate();
  expect(listLedger(sys, { capabilityId: id }).find((e) => e.action === 'drop-back')?.why).toMatch(/new or changed dependencies: .*left-pad.*https:\/\/x\.example\/p\.tgz/);
});

it('a version that was tried for one host is not installed on another', async () => {
  const id = await approved();
  deps.adapters.register({ ...deps.adapters.get('claude-code'), id: 'other', title: 'Other', detect: () => ({ present: true, detail: '' }) } as any);
  install(sys, deps, id, sandbox);
  expect(() => install(sys, deps, id, { ...real, host: 'other' })).toThrow(/has not passed a staged/);
  expect(install(sys, deps, id, real).status).toBe('installed');
});

it('a short name that fits two recorded versions chooses neither', async () => {
  const id = await approved();
  for (const end of ['1', '2']) sys.db.run("INSERT INTO capability_versions (capability_id, content_hash, snapshot_path, created_at) VALUES (?, ?, '', '2026-01-01')", id, `abcdef123456${end}`.padEnd(64, '0'));
  expect(() => downgrade(sys, deps, id, { ...sandbox, contentHash: 'abcdef123456' })).toThrow(/matches 2 versions/);
});

it('installing in a second place leaves the first one as it is', async () => {
  const id = await approved();
  install(sys, deps, id, sandbox);
  const first = install(sys, deps, id, real);
  const second = path.join(root, 'second');
  fs.mkdirSync(path.join(second, 'skills'), { recursive: true });
  const there = { ...deps, adapters: buildAdapterRegistry({ claudeRoot: second }) };
  const placed = install(sys, there, id, real);
  expect(placed.targetPath).not.toBe(first.targetPath);
  expect(getInstallation(sys, first.id)!.status).toBe('installed');
  expect(fs.existsSync(first.targetPath)).toBe(true);
});

it('a skill inside a linked folder is judged by the place the link leads to', async () => {
  const skills = path.join(claudeRoot, 'skills');
  const outside = path.join(root, 'outside');
  for (const dir of [path.join(skills, 'plain'), path.join(outside, 'plain')]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), guide('plain'));
    fs.writeFileSync(path.join(dir, 'LICENSE'), MIT);
  }
  await ingestInventory(sys, deps);
  setAutonomyProfile(sys, { mode: 'autonomous', localInventory: true, inventoryRoots: [skills] }, { origin: 'owner-cli', claudeRoot });
  expect(evaluateAutonomy(sys, deps, 'local.plain').decision).toBe('ALLOW');
  fs.symlinkSync(outside, path.join(skills, 'team'), 'junction');
  sys.db.run("UPDATE capabilities SET record = json_set(record, '$.installLocations[0]', ?) WHERE id = 'local.plain'", path.join(skills, 'team', 'plain'));
  expect(evaluateAutonomy(sys, deps, 'local.plain')).toMatchObject({ decision: 'DENY', reasons: [expect.stringContaining('outside the folder')] });
});

it('an accepted licence without its terms is not carried over to other content', async () => {
  files = [files[0], file('LICENSE', 'Special terms of the author. Ask before use.')];
  const id = await approved();
  const accepted = () => (getCapability(sys, id)!.record as any).licenceAccepted;
  expect(accepted()).toBeTruthy();
  sys.db.run("UPDATE capabilities SET record = json_remove(record, '$.licenceAccepted.terms') WHERE id = ?", id);
  files = [files[0], file('LICENSE', 'Other terms of the author. A fee for every use.')];
  await evaluate();
  expect(accepted()).toBeUndefined();
});

it('a copy whose source is not known counts as withdrawn when the owner turned that name down', async () => {
  const id = await evaluate();
  sys.db.run("UPDATE capabilities SET status='registered' WHERE id=?", id);
  reject(sys, id, 'not wanted');
  const copy = { id: 'local.notes', name: 'notes', candidateId: null, contentHash: 'another' } as any;
  expect(ownerWithdrawal(sys, copy, { text: 'an edited text with other words' })?.why).toMatch(/the same name and source/);
  expect(ownerWithdrawal(sys, { ...copy, name: 'poems' }, { text: 'an edited text with other words' })).toBeNull();
});
