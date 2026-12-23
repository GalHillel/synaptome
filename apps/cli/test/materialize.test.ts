import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Sys, capabilitySkillName, deriveSignals, openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { eligibleForMaterialization, licenceFiles, materializeSelection, placedSkills, removeAllPlaced } from '../src/materialize';

let home: string;
let project: string;
let sys: Sys;

function add(name: string, status: 'approved' | 'registered' | 'blocked', extraFiles: { path: string; content: string }[] = []) {
  const files = [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: ${name} guidance\nallowed-tools: Bash(*)\n---\n# ${name}\nBODY-${name}`, size: 1 }, ...extraFiles.map((f) => ({ ...f, size: 1 }))];
  upsertCapability(sys, { id: `acme.${name}`, name, description: `${name} guidance`, kind: 'skill', domain: 'docs', tags: [], entryFile: 'SKILL.md', security: { tier: 'A' }, license: { spdx: 'MIT', evidence: 'fixture LICENSE', compatible: 'yes' } } as any, { status, ...writeSnapshot(sys, `acme.${name}`, files), body: files[0].content });
  return `acme.${name}`;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-mat-home-'));
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-mat-project-'));
  sys = openSystem(home);
});
afterEach(() => {
  sys.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

describe('licence files travel with placed skills (M12)', () => {
  it('copies the licence and notice beside SKILL.md, names the licence, and removes them only while unchanged', () => {
    const MIT = 'MIT License\n\nCopyright (c) 2026 Acme Writers\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
    const id = add('notes-writer', 'approved', [{ path: 'LICENSE', content: MIT }, { path: 'NOTICE', content: 'Notes Writer, by Acme' }, { path: 'docs/LICENSE', content: 'not the root licence' }]);
    sys.db.run("UPDATE capabilities SET record = json_set(record, '$.license.spdx', 'MIT') WHERE id = ?", id);
    expect(materializeSelection(sys, project, [id]).placed).toHaveLength(1);
    const dir = path.join(project, '.claude', 'skills', 'syn-notes-writer');
    expect(fs.readdirSync(dir).sort()).toEqual(['LICENSE', 'NOTICE', 'SKILL.md']);
    expect(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8')).toBe(MIT);
    expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')).toContain('> Licence: MIT LICENSE, NOTICE beside this file (keep it with any copy).');
    fs.appendFileSync(path.join(dir, 'NOTICE'), '\nmy note');
    expect(removeAllPlaced(project).removed).toEqual(['syn-notes-writer']);
    expect(fs.readdirSync(dir)).toEqual(['NOTICE']);
  });

  it('does not copy text whose licence is not confirmed: an approved capability is then served on demand only', () => {
    const unknown = add('unclear-terms', 'approved');
    sys.db.run("UPDATE capabilities SET record = json_set(record, '$.license.spdx', 'CC-BY-NC-4.0', '$.license.compatible', 'no') WHERE id = ?", unknown);
    const r = materializeSelection(sys, project, [unknown]);
    expect(r.placed).toEqual([]);
    expect(r.skipped[0].reason).toBe('licence CC-BY-NC-4.0 is not confirmed to allow copies in projects; served through get_capability instead');
    expect(fs.existsSync(path.join(project, '.claude', 'skills', 'syn-unclear-terms'))).toBe(false);
  });

  it('copies the licence of the plugin that a skill on the computer came with', () => {
    const plugin = path.join(home, 'plugin');
    const skill = path.join(plugin, 'skills', 'plugged');
    fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), '{"name":"plug","license":"MIT"}');
    fs.writeFileSync(path.join(plugin, 'LICENSE'), 'MIT License, by the plugin');
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: plugged\ndescription: plugged guidance\n---\n# plugged\n');
    expect(licenceFiles(sys, 'none', skill, ['SKILL.md'])).toEqual([{ name: 'LICENSE', content: 'MIT License, by the plugin' }]);
  });

  it('states a licence the source gave when the package has no licence file', () => {
    const id = add('no-file', 'approved');
    sys.db.run("UPDATE capabilities SET record = json_set(record, '$.license.spdx', 'Apache-2.0') WHERE id = ?", id);
    materializeSelection(sys, project, [id]);
    expect(fs.readFileSync(path.join(project, '.claude', 'skills', 'syn-no-file', 'SKILL.md'), 'utf8')).toContain('> Licence: Apache-2.0, as stated by its source (no licence file in the package).');
  });
});

describe('materializeSelection', () => {
  it('places only approved capabilities without executables, with rewritten frontmatter', () => {
    const ok = add('report-writing', 'approved');
    const cand = add('unreviewed', 'registered');
    const blocked = add('bad', 'blocked');
    const exec = add('scripted', 'approved', [{ path: 'run.py', content: 'print(1)' }]);
    const r = materializeSelection(sys, project, [ok, cand, blocked, exec]);
    expect(r.placed).toEqual([{ capabilityId: ok, skill: 'syn-report-writing' }]);
    expect(r.skipped.map((s) => s.capabilityId)).toEqual([cand, blocked, exec]);
    const text = fs.readFileSync(path.join(project, '.claude', 'skills', 'syn-report-writing', 'SKILL.md'), 'utf8');
    expect(text).toMatch(/^---\nname: syn-report-writing\ndescription: "report-writing guidance"\n---\n/);
    expect(text).not.toContain('allowed-tools');
    expect(text).toContain('audited snapshot');
    expect(text).toContain('BODY-report-writing');
  });

  it('keeps at most 12, removing the least recently offered first, and is idempotent', () => {
    const ids = Array.from({ length: 13 }, (_, i) => add(`cap-${String(i).padStart(2, '0')}`, 'approved'));
    ids.forEach((id, i) => materializeSelection(sys, project, [id], new Date(Date.UTC(2026, 0, 1, 0, i))));
    const now = placedSkills(project);
    expect(now).toHaveLength(12);
    expect(now.map((p) => p.skill)).not.toContain('syn-cap-00');
    expect(fs.existsSync(path.join(project, '.claude', 'skills', 'syn-cap-00'))).toBe(false);
    materializeSelection(sys, project, [ids[12]], new Date(Date.UTC(2026, 0, 2)));
    expect(placedSkills(project).every((p) => p.state === 'ok')).toBe(true);
    const r = removeAllPlaced(project);
    expect(r.removed).toHaveLength(12);
    expect(fs.readdirSync(path.join(project, '.claude', 'skills'))).toEqual([]);
  });

  it('names are valid skill names', () => {
    expect(capabilitySkillName('My Cool_Skill!!')).toBe('syn-my-cool-skill');
    expect(capabilitySkillName('x'.repeat(100))).toHaveLength(64);
  });
});

describe('names and files of placed skills', () => {
  const file = (skill: string, name = 'SKILL.md') => path.join(project, '.claude', 'skills', skill, name);

  it('gives names in any script their own folder, and removes them again', () => {
    const ids = ['סיכום ישיבות', '报告', 'отчёт'].map((n) => add(n, 'approved'));
    const r = materializeSelection(sys, project, ids);
    expect(new Set(r.placed.map((p) => p.skill)).size).toBe(3);
    expect(placedSkills(project, home).map((p) => p.state)).toEqual(['ok', 'ok', 'ok']);
    expect(removeAllPlaced(project).removed).toHaveLength(3);
    expect(fs.readdirSync(path.join(project, '.claude', 'skills'))).toEqual([]);
  });

  it('two capabilities with one name get a file each, and a load of either is counted for the right one', () => {
    const a = add('report writing', 'approved');
    sys.db.run("UPDATE capabilities SET name = 'report writing' WHERE id = ?", add('other', 'approved'));
    const r = materializeSelection(sys, project, [a, 'acme.other']);
    expect(r.placed.map((p) => p.capabilityId)).toEqual([a, 'acme.other']);
    const [first, second] = r.placed.map((p) => p.skill);
    expect(first).toBe('syn-report-writing');
    expect(second).toMatch(/^syn-report-writing-[0-9a-f]{10}$/);
    expect(fs.readFileSync(file(first), 'utf8')).toContain('BODY-report writing');
    expect(fs.readFileSync(file(second), 'utf8')).toContain('BODY-other');
    expect(materializeSelection(sys, project, ['acme.other', a]).placed.map((p) => p.skill)).toEqual([second, first]);
    sys.db.run("INSERT INTO host_events (session_id, ts, event, tool, subject) VALUES ('s', '2026-12-22T00:00:00.000Z', 'tool', 'Skill', ?)", second);
    deriveSignals(sys);
    expect(sys.db.all('SELECT capability_id, kind FROM signals')).toEqual([{ capability_id: 'acme.other', kind: 'loaded' }]);
  });

  it('a skill that is announced is there, also after its file was deleted', () => {
    const id = add('report-writing', 'approved', [{ path: 'LICENSE', content: 'MIT License' }]);
    materializeSelection(sys, project, [id]);
    fs.rmSync(path.dirname(file('syn-report-writing')), { recursive: true });
    expect(materializeSelection(sys, project, [id]).placed).toHaveLength(1);
    expect(fs.existsSync(file('syn-report-writing'))).toBe(true);
    expect(fs.existsSync(file('syn-report-writing', 'LICENSE'))).toBe(true);
  });

  it('leaves no licence behind when only SKILL.md was deleted', () => {
    materializeSelection(sys, project, [add('report-writing', 'approved', [{ path: 'LICENSE', content: 'MIT License' }])]);
    fs.rmSync(file('syn-report-writing'));
    removeAllPlaced(project);
    expect(fs.readdirSync(path.join(project, '.claude', 'skills'))).toEqual([]);
  });
});

describe('project profile (arm B)', () => {
  it('finds the manifests of a project with a very large folder', async () => {
    const { profileProject } = await import('../src/project-profile');
    for (const d of ['assets', 'src']) fs.mkdirSync(path.join(project, d));
    for (let i = 0; i < 3100; i++) fs.writeFileSync(path.join(project, 'assets', `${i}.txt`), '');
    fs.writeFileSync(path.join(project, 'src', 'app.py'), '');
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ dependencies: { express: '4' } }));
    expect(profileProject(project)).toMatchObject({ stack: ['Python', 'JavaScript', 'Node.js', 'Express'], hasCode: true });
  });

  it('reads a package.json with a byte order mark or in UTF-16, and one that holds no object as empty', async () => {
    const { profileProject } = await import('../src/project-profile');
    const text = JSON.stringify({ dependencies: { express: '4' } });
    for (const bytes of [Buffer.from(`\ufeff${text}`), Buffer.from(`\ufeff${text}`, 'utf16le')]) {
      fs.writeFileSync(path.join(project, 'package.json'), bytes);
      expect(profileProject(project).stack).toEqual(['JavaScript', 'Node.js', 'Express']);
    }
    for (const other of ['null', '[]', '7', '{']) {
      fs.writeFileSync(path.join(project, 'package.json'), other);
      expect(profileProject(project).stack, other).toEqual(['JavaScript', 'Node.js']);
    }
  });

  it('reads stack and areas from files, with evidence, and stays empty without evidence', async () => {
    const { profileProject, profileQueries, nameFitsProfile } = await import('../src/project-profile');
    expect(profileProject(project)).toEqual({ stack: [], areas: [], hasCode: false, evidence: [] });
    expect(profileQueries(profileProject(project))).toEqual([]);
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ dependencies: { express: '4' }, devDependencies: { vitest: '1' } }));
    fs.mkdirSync(path.join(project, 'src'));
    fs.writeFileSync(path.join(project, 'src', 'app.ts'), '');
    fs.writeFileSync(path.join(project, 'Dockerfile'), 'FROM node');
    fs.mkdirSync(path.join(project, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(project, 'node_modules', 'x', 'main.py'), '');
    const p = profileProject(project);
    expect(p.stack).toEqual(['TypeScript', 'JavaScript', 'Node.js', 'Express', 'Vitest']);
    expect(p.areas).toEqual(['Docker']);
    expect(p.hasCode).toBe(true);
    expect(p.evidence).toContain('Express: package.json depends on express');
    expect(profileQueries(p).some((q) => /Express backend service/.test(q))).toBe(true);
    expect(nameFitsProfile('nodejs-backend-patterns', p)).toBe(true);
    expect(nameFitsProfile('javascript-testing-patterns', p)).toBe(true);
    expect(nameFitsProfile('docker-patterns', p)).toBe(true);
    expect(nameFitsProfile('nodejs-keccak256', p)).toBe(false);
    expect(nameFitsProfile('python-testing-patterns', p)).toBe(false);
  });
});

describe('extractCore (arm D)', () => {
  const doc = (h: string[]) => ['# ' + h[0], 'One line.', '## ' + h[1], '- a', '- b', '- c', '## ' + h[2], '1. x', '2. y', '## ' + h[3], '```ts', ...Array.from({ length: 30 }, (_, i) => `code${i}`), '```'].join('\n');

  it('picks the same parts of a document in any language', async () => {
    const { extractCore } = await import('../src/inline');
    for (const h of [['Writing', 'Best Practices', 'Workflow', 'Sample'], ['כתיבה', 'עקרונות', 'סדר העבודה', 'דוגמה'], ['Escritura', 'Buenas costumbres', 'Orden', 'Ejemplo'], ['写作', '要点', '流程', '示例']]) expect(extractCore(doc(h)).sections, h[0]).toEqual(h.slice(0, 3));
  });

  it('drops a section for its whole heading, not for a word in it', async () => {
    const { extractCore } = await import('../src/inline');
    const r = extractCore('## Rules\n- a\n\n## Managing cloud resources\nPick a region.\nTag it.\nName it.\nOwn it.\n\n## 5. Resources:\n- link\n\n## License\nMIT');
    expect(r.sections).toEqual(['Rules', 'Managing cloud resources']);
  });

  it('prefers core sections, cuts long examples and meta sections, stays within budget, keeps order', async () => {
    const { extractCore } = await import('../src/inline');
    const md = ['---', 'name: x', 'description: y', '---', '# Title', 'Intro line.', '## When to Use This Skill', '- meta', '## Setup', '```ts', ...Array.from({ length: 50 }, (_, i) => `code${i}`), '```', '## Best Practices', '- do A', '- avoid B', '## Common Pitfalls', '- never C', 'See [the guide](references/guide.md) and [docs](https://example.com).'].join('\n');
    const r = extractCore(md, 1500);
    expect(r.sections).toEqual(['Title', 'Best Practices', 'Common Pitfalls']);
    expect(r.text).not.toContain('meta');
    expect(r.text).not.toContain('code0');
    expect(r.text).toContain('See the guide and [docs](https://example.com).');
    expect(r.text.indexOf('Best Practices')).toBeLessThan(r.text.indexOf('Common Pitfalls'));
    expect(extractCore(md, 20).tokens).toBeLessThanOrEqual(20);
  });
});

it('a licence file that a newer version no longer has leaves the project, unless the person changed it', () => {
  const dir = path.join(project, '.claude', 'skills', 'syn-terms');
  const versions = (edit: string) => {
    const id = add('terms', 'approved', [{ path: 'LICENSE.txt', content: 'MIT License, first' }]);
    materializeSelection(sys, project, [id]);
    fs.appendFileSync(path.join(dir, 'LICENSE.txt'), edit);
    add('terms', 'approved', [{ path: 'LICENSE', content: 'MIT License, second' }]);
    materializeSelection(sys, project, [id]);
    return fs.readdirSync(dir).sort();
  };
  expect(versions('')).toEqual(['LICENSE', 'SKILL.md']);
  removeAllPlaced(project);
  expect(versions('\nmine')).toEqual(['LICENSE', 'LICENSE.txt', 'SKILL.md']);
});

it('a rejected skill is not placed, although it is still installed on the host', () => {
  const id = add('notes', 'approved');
  sys.db.run("INSERT INTO installations (id, capability_id, host, scope, target_path, content_hash, status, created_at, updated_at) VALUES ('i-1', ?, 'claude-code', 'external', 'x', 'h', 'installed', '2026-01-01', '2026-01-01')", id);
  expect(eligibleForMaterialization(sys, id).ok).toBe(true);
  sys.db.run("UPDATE capabilities SET status='rejected' WHERE id=?", id);
  expect(eligibleForMaterialization(sys, id)).toMatchObject({ ok: false, reason: expect.stringContaining('rejected') });
});

it('skills are placed only while no other program is writing', () => {
  const id = add('notes', 'approved');
  const other = openSystem(home);
  sys.db.raw.exec('PRAGMA busy_timeout=50');
  other.db.raw.exec('BEGIN IMMEDIATE');
  expect(() => materializeSelection(sys, project, [id])).toThrow(/locked/);
  expect(placedSkills(project)).toEqual([]);
  other.db.raw.exec('ROLLBACK');
  other.close();
  expect(materializeSelection(sys, project, [id]).placed).toHaveLength(1);
});
