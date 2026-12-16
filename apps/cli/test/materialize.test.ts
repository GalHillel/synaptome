import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Sys, capabilitySkillName, openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { materializeSelection, placedSkills, removeAllPlaced, skillNameFor } from '../src/materialize';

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

describe('placed skill names', () => {
  it('match the names learning signals resolve loads by (core capabilitySkillName)', () => {
    for (const n of ['vitest-suite', 'React Patterns', 'API & SDK  Generator', '--x--', 'a'.repeat(80), 'Ünïcode Tools']) expect(skillNameFor(n)).toBe(capabilitySkillName(n));
  });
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
    // A person edits NOTICE: it stays; the unchanged files go.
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
    // Offering again rewrites nothing and keeps the count.
    materializeSelection(sys, project, [ids[12]], new Date(Date.UTC(2026, 0, 2)));
    expect(placedSkills(project).every((p) => p.state === 'ok')).toBe(true);
    const r = removeAllPlaced(project);
    expect(r.removed).toHaveLength(12);
    expect(fs.readdirSync(path.join(project, '.claude', 'skills'))).toEqual([]);
  });

  it('names are valid skill names', () => {
    expect(skillNameFor('My Cool_Skill!!')).toBe('syn-my-cool-skill');
    expect(skillNameFor('x'.repeat(100))).toHaveLength(64);
  });
});

describe('project profile (arm B)', () => {
  it('reads stack and areas from files, with evidence, and stays empty without evidence', async () => {
    const { profileProject, profileQueries, nameFitsProfile } = await import('../src/project-profile');
    expect(profileProject(project)).toEqual({ stack: [], areas: [], hasCode: false, evidence: [] });
    expect(profileQueries(profileProject(project))).toEqual([]);
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ dependencies: { express: '4' }, devDependencies: { vitest: '1' } }));
    fs.mkdirSync(path.join(project, 'src'));
    fs.writeFileSync(path.join(project, 'src', 'app.ts'), '');
    fs.writeFileSync(path.join(project, 'Dockerfile'), 'FROM node');
    fs.mkdirSync(path.join(project, 'node_modules', 'x'), { recursive: true });
    fs.writeFileSync(path.join(project, 'node_modules', 'x', 'main.py'), ''); // ignored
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
