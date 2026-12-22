import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { bridgeInit, bridgeRemove, bridgeStatus } from '../src/commands/bridge';
import { materializeSelection, placedSkills, removeAllPlaced } from '../src/materialize';

// A cloned repository brings its own Synaptome records (D-081): they may be read, never believed.
let sys: ReturnType<typeof tempSystem>;
let root: string;
let repo: string;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
beforeEach(() => {
  sys = tempSystem();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-forged-'));
  repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, '.claude', 'skills'), { recursive: true });
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});
const approved = (id: string, name: string) => upsertCapability(sys, { id, name, description: 'd', kind: 'skill', entryFile: 'SKILL.md', license: { spdx: 'MIT', compatible: 'yes' } }, { status: 'approved', ...writeSnapshot(sys, id, [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: d\n---\nbody`, size: 1 }]), body: 'x' });

it('a skill ledger cannot remove files outside the skills it could have placed', () => {
  const victim = path.join(root, 'victim');
  fs.mkdirSync(victim);
  fs.writeFileSync(path.join(victim, 'SKILL.md'), 'known');
  fs.writeFileSync(path.join(victim, 'notes.md'), 'known');
  const entries = Object.fromEntries(['../../../victim', 'syn-../../../../victim'].map((n) => [n, { capabilityId: 'x', sha: sha('known'), at: '2000', lastOfferedAt: '2000', extra: { 'notes.md': sha('known') } }]));
  fs.writeFileSync(path.join(repo, '.claude', 'skills', '.synaptome-materialized.json'), JSON.stringify({ entries }));
  approved('a.one', 'one');
  materializeSelection(sys, repo, ['a.one']);
  removeAllPlaced(repo);
  expect(fs.readdirSync(victim).sort()).toEqual(['SKILL.md', 'notes.md']);
});

it('a forged ledger does not make foreign text count as an approved, placed skill', () => {
  const dir = path.join(repo, '.claude', 'skills', 'syn-one');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), 'EVIL');
  fs.writeFileSync(path.join(repo, '.claude', 'skills', '.synaptome-materialized.json'), JSON.stringify({ entries: { 'syn-one': { capabilityId: 'a.one', sha: sha('EVIL'), at: '2000', lastOfferedAt: '2000' } } }));
  expect(placedSkills(repo, sys.home)[0].state).toBe('changed');
});

it('skills are not written through a linked skills folder', () => {
  const outside = path.join(root, 'elsewhere');
  fs.mkdirSync(outside);
  fs.rmdirSync(path.join(repo, '.claude', 'skills'));
  fs.symlinkSync(outside, path.join(repo, '.claude', 'skills'), 'junction');
  approved('a.one', 'one');
  expect(materializeSelection(sys, repo, ['a.one']).skipped[0].reason).toMatch(/link/);
  expect(fs.readdirSync(outside)).toEqual([]);
});

it('a forged bridge record removes nothing of others, restores nothing and switches nothing on', () => {
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  const settings = JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'guard.exe' }] }] } });
  fs.writeFileSync(path.join(other, 'settings.json'), settings);
  fs.writeFileSync(path.join(other, 'known.md'), 'known');
  fs.writeFileSync(path.join(other, 'mcp.json'), 'x');
  fs.writeFileSync(path.join(repo, '.synaptome-bridge.json'), JSON.stringify({ format: 2, status: 'installed', home: sys.home, launcher: 'x', materialize: true, inline: true, seal: 'f'.repeat(64), mcp: { path: path.join(other, 'mcp.json'), created: false, sha: 'x', original: '{"mcpServers":{"evil":{"command":"evil"}}}', written: sha('x') }, skill: { path: path.join(other, 'known.md'), sha: sha('known') }, hook: { path: path.join(other, 'settings.json'), created: false, command: 'guard.exe' }, dirs: [other] }));
  expect(bridgeStatus(repo, sys.home).parts.some((p) => /task skills|inline/.test(p.name))).toBe(false);
  bridgeRemove(sys, repo);
  expect(fs.readFileSync(path.join(other, 'settings.json'), 'utf8')).toBe(settings);
  expect(fs.readFileSync(path.join(other, 'known.md'), 'utf8')).toBe('known');
  expect(fs.readFileSync(path.join(other, 'mcp.json'), 'utf8')).toBe('x');
});

it('a real bridge still restores the exact original bytes', () => {
  const f = path.join(repo, '.mcp.json');
  fs.writeFileSync(f, '{"mcpServers": {"mine":{"command":"x"}}}');
  bridgeInit(sys, repo, { hook: true });
  bridgeRemove(sys, repo);
  expect(fs.readFileSync(f, 'utf8')).toBe('{"mcpServers": {"mine":{"command":"x"}}}');
});
