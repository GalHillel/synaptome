import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Deps, createGrant, evaluateCandidate } from '@synaptome/acquisition';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { type CandidateDraft, type DiscoveryConnector, type FetchedFile, type Sys, openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { LOCKFILE, applyBootstrap, bootstrapFromLock, localPath, planBootstrap, portablePath, rollbackBootstrap } from '../src/bootstrap';
import { bridgeInit } from '../src/commands/bridge';

vi.setConfig({ testTimeout: 60_000 });
const tmp: string[] = [];
const mk = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmp.push(d);
  return d;
};
let sys: Sys;
let deps: Deps;
const write = (dir: string, files: Record<string, string>) => {
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), c);
  }
  return dir;
};
/** Every file of a project with its hash: the rollback must return exactly this. */
const snapshot = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        out[`${path.relative(dir, p)}/`] = 'dir';
        walk(p);
      } else out[path.relative(dir, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
};
function add(name: string, description: string, tags: string[], status: 'approved' | 'registered' = 'approved', extra: { path: string; content: string }[] = []) {
  const files = [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\nBODY-${name}`, size: 1 }, ...extra.map((f) => ({ ...f, size: 1 }))];
  upsertCapability(sys, { id: `acme.${name}`, name, description, kind: 'skill', domain: 'engineering', tags, entryFile: 'SKILL.md', security: { tier: extra.length ? 'B' : 'A' }, executables: extra.map((e) => e.path), license: { spdx: 'MIT', evidence: 'fixture LICENSE', compatible: 'yes' } } as any, { status, ...writeSnapshot(sys, `acme.${name}`, files), body: files[0].content });
  return `acme.${name}`;
}

const PROJECTS: Record<string, Record<string, string>> = {
  nextjs: { 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', react: '19.0.0' }, devDependencies: { typescript: '5.6.0' } }), 'app/page.tsx': 'export default function Page() { return null }' },
  node: { 'package.json': JSON.stringify({ dependencies: { express: '4.0.0' }, devDependencies: { vitest: '2.0.0' } }), 'src/server.js': 'module.exports = {}' },
  python: { 'requirements.txt': 'fastapi==0.110\npytest==8.0\n', 'app/main.py': 'print(1)\n' },
  terraform: { 'main.tf': 'resource "null_resource" "x" {}\n' },
  monorepo: { 'packages/web/package.json': JSON.stringify({ dependencies: { react: '19.0.0' } }), 'packages/web/src/App.jsx': 'export {}', 'services/api/requirements.txt': 'fastapi\n', 'services/api/main.py': 'x = 1\n' },
  empty: {},
};

beforeEach(() => {
  sys = openSystem(mk('synaptome-bs-home-'))!;
  const claudeRoot = mk('synaptome-bs-claude-');
  deps = { connectors: new ConnectorRegistry(), adapters: buildAdapterRegistry({ claudeRoot }) };
  add('react-patterns', 'React component patterns and best practices', ['react', 'frontend']);
  add('nextjs-best-practices', 'Next.js app router best practices', ['nextjs', 'next', 'react']);
  add('vitest-testing', 'Write and fix Vitest unit tests', ['vitest', 'testing', 'javascript']);
  add('express-api', 'Express REST API design', ['express', 'node', 'api']);
  add('fastapi-backend', 'FastAPI backend services', ['fastapi', 'python']);
  add('terraform-modules', 'Reusable Terraform modules', ['terraform', 'infrastructure']);
  add('python-testing', 'pytest testing guidance for Python', ['python', 'pytest', 'testing']);
  add('react-tooling', 'React build tooling with scripts', ['react'], 'approved', [{ path: 'scripts/build.sh', content: 'echo hi' }]);
});
afterEach(() => {
  sys.close();
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const bootstrapped = (name: string) => {
  const dir = write(mk(`synaptome-bs-${name}-`), PROJECTS[name] ?? {});
  const before = snapshot(dir);
  const plan = planBootstrap(sys, dir);
  const res = applyBootstrap(sys, deps, plan);
  return { dir, before, plan, res, lock: JSON.parse(fs.readFileSync(path.join(dir, LOCKFILE), 'utf8')) };
};
const placed = (dir: string) => (fs.existsSync(path.join(dir, '.claude', 'skills')) ? fs.readdirSync(path.join(dir, '.claude', 'skills')).filter((s) => s.startsWith('syn-')).sort() : []);

describe('bootstrap: fixture projects (M7)', () => {
  it('1-5: Next.js, Node, Python, Terraform and a monorepo each get the capabilities their files show, pinned in a lockfile, within the context budget', () => {
    const expected: Record<string, string[]> = {
      nextjs: ['syn-nextjs-best-practices', 'syn-react-patterns'],
      node: ['syn-express-api', 'syn-vitest-testing'],
      python: ['syn-fastapi-backend', 'syn-python-testing'],
      terraform: ['syn-terraform-modules'],
      monorepo: ['syn-fastapi-backend', 'syn-react-patterns'],
    };
    for (const [name, skills] of Object.entries(expected)) {
      const { dir, plan, lock } = bootstrapped(name);
      for (const s of skills) expect(placed(dir), name).toContain(s);
      expect(placed(dir), name).not.toContain('syn-react-tooling'); // executables never ride in a bundle
      expect(lock.items.every((i: any) => /^[0-9a-f]{64}$/.test(i.contentHash) && i.approvedBy)).toBe(true);
      expect(plan.contextTokens, name).toBeLessThanOrEqual(1500);
      expect(fs.existsSync(path.join(dir, '.synaptome-bridge.json'))).toBe(true);
    }
  });

  it('6: an empty project gets no capability (the profile never guesses)', () => {
    const { dir, plan, lock } = bootstrapped('empty');
    expect(plan.items).toEqual([]);
    expect(lock.items).toEqual([]);
    expect(placed(dir)).toEqual([]);
    expect(plan.notes.join(' ')).toMatch(/never guesses/);
  });

  it('7: an existing .mcp.json keeps its servers byte for byte, through bootstrap and rollback', () => {
    const dir = write(mk('synaptome-bs-mcp-'), { ...PROJECTS.node, '.mcp.json': JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }, null, 2) });
    const before = snapshot(dir);
    applyBootstrap(sys, deps, planBootstrap(sys, dir));
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8')).mcpServers.github).toEqual({ command: 'gh-mcp' });
    rollbackBootstrap(sys, dir);
    expect(snapshot(dir)).toEqual(before);
  });

  it('8: a project skill with the same name is a conflict: left out, untouched', () => {
    const dir = write(mk('synaptome-bs-conflict-'), { ...PROJECTS.node, '.claude/skills/vitest-testing/SKILL.md': 'mine' });
    const plan = planBootstrap(sys, dir);
    expect(plan.excluded).toContainEqual({ name: 'vitest-testing', reason: 'the project already has a skill with this name' });
    applyBootstrap(sys, deps, plan);
    expect(fs.readFileSync(path.join(dir, '.claude/skills/vitest-testing/SKILL.md'), 'utf8')).toBe('mine');
    expect(placed(dir)).not.toContain('syn-vitest-testing');
  });

  it('9: Ruflo owning the prompt hook: coexistence (observer hooks only, no second router), recorded in the lockfile', () => {
    const settings = { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'npx ruflo@latest hooks route --task "$PROMPT"' }] }] } };
    const dir = write(mk('synaptome-bs-ruflo-'), { ...PROJECTS.node, '.claude/settings.json': JSON.stringify(settings, null, 2) });
    const before = fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8');
    const plan = planBootstrap(sys, dir);
    expect(plan.useHook).toBe(false);
    applyBootstrap(sys, deps, plan);
    const local = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.local.json'), 'utf8'));
    expect(local.hooks.UserPromptSubmit).toBeUndefined(); // no second router
    expect(Object.keys(local.hooks).length).toBeGreaterThan(0); // observer hooks
    expect(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')).toBe(before); // Ruflo's file untouched
    expect(JSON.parse(fs.readFileSync(path.join(dir, LOCKFILE), 'utf8')).coexistence[0]).toMatch(/owns the prompt hook/);
  });

  it('10: an interrupted run (bridge written, nothing else) completes on the next run; a foreign lockfile stops everything unchanged', () => {
    const dir = write(mk('synaptome-bs-int-'), PROJECTS.node);
    const before = snapshot(dir);
    bridgeInit(sys, dir, { hook: true, observe: true }); // the run stopped here
    const r = applyBootstrap(sys, deps, planBootstrap(sys, dir));
    expect(r.placed.length).toBeGreaterThan(0);
    rollbackBootstrap(sys, dir);
    expect(snapshot(dir)).toEqual(before);
    const foreign = write(mk('synaptome-bs-foreign-'), { ...PROJECTS.node, [LOCKFILE]: '{"mine": true}' });
    const snap = snapshot(foreign);
    expect(() => applyBootstrap(sys, deps, planBootstrap(sys, foreign))).toThrow(/was not written by/);
    expect(snapshot(foreign)).toEqual(snap);
  });

  it('11: files edited after bootstrap are kept by the rollback; everything else is removed', () => {
    const { dir } = bootstrapped('node');
    const edited = path.join(dir, '.claude', 'skills', 'syn-vitest-testing', 'SKILL.md');
    fs.appendFileSync(edited, '\nmy own note');
    const r = rollbackBootstrap(sys, dir);
    expect(fs.readFileSync(edited, 'utf8')).toMatch(/my own note/);
    expect(r.kept.join(' ')).toMatch(/syn-vitest-testing/);
    expect(fs.existsSync(path.join(dir, LOCKFILE))).toBe(false);
  });

  it('12: a repeat run changes nothing', () => {
    const { dir } = bootstrapped('python');
    const once = snapshot(dir);
    applyBootstrap(sys, deps, planBootstrap(sys, dir));
    expect(snapshot(dir)).toEqual(once);
  });

  it('13: rollback returns the project byte for byte to what it was', () => {
    for (const name of ['nextjs', 'node', 'python', 'terraform', 'monorepo', 'empty']) {
      const { dir, before } = bootstrapped(name);
      rollbackBootstrap(sys, dir);
      expect(snapshot(dir), name).toEqual(before);
    }
  });
});

describe('lockfile portability', () => {
  it('never writes a path under the home folder: it becomes ~/…, and is expanded again where the lockfile is reproduced', () => {
    const local = path.join(os.homedir(), '.claude', 'skills', 'express-api');
    expect(portablePath(local)).toBe('~/.claude/skills/express-api');
    expect(localPath('~/.claude/skills/express-api')).toBe(local);
    expect(portablePath('acme/skills:vitest')).toBe('acme/skills:vitest'); // not a path: unchanged
    expect(portablePath(null)).toBeNull();
    // A capability indexed from a local folder (the local Claude Code inventory records its folder as the source).
    const dir = write(mk('synaptome-bs-portable-'), PROJECTS.node);
    const plan = planBootstrap(sys, dir);
    expect(plan.items.length).toBeGreaterThan(0);
    plan.items[0].source = { sourceId: 'local-claude', externalId: local, repo: null, ref: null, path: local, kind: 'skill', name: plan.items[0].name, publisher: 'local' };
    applyBootstrap(sys, deps, plan);
    const text = fs.readFileSync(path.join(dir, LOCKFILE), 'utf8');
    expect(text).not.toContain(JSON.stringify(os.homedir()).slice(1, -1));
    expect(text).not.toContain(os.homedir().split(path.sep).join('/'));
    expect(JSON.parse(text).items[0].source).toMatchObject({ externalId: '~/.claude/skills/express-api', path: '~/.claude/skills/express-api' });
  });
});

describe('bootstrap --from-lock (M7)', () => {
  const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
  const skill = `---\nname: vitest-unit-testing\ndescription: Write and fix Vitest unit tests for JavaScript and TypeScript projects. Use when tests fail.\n---\n# vitest-unit-testing\n\n## Workflow\n1. Read the failing test.\n2. Fix the code, not the test.\n\n${'Guidance that explains the reasoning in plain language. '.repeat(14)}`;
  const files: FetchedFile[] = [{ path: 'SKILL.md', content: skill, size: skill.length }, { path: 'LICENSE', content: MIT, size: MIT.length }];
  const fx = (): DiscoveryConnector => ({
    id: 'fx', kind: 'fixture', title: 'Fixture', description: '', official: false,
    health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
    search: async () => ({ drafts: [{ externalId: 'acme/skills:vitest-unit-testing', kind: 'skill', name: 'vitest-unit-testing', description: 'Vitest unit testing', repo: 'acme/skills', path: 'vitest-unit-testing', ref: 'a'.repeat(40), upstreamVersion: 'a'.repeat(40), publisher: 'acme', licenseSpdx: 'MIT', stars: 500, pushedAt: new Date().toISOString() } as CandidateDraft] }),
    fetchPackage: async (c) => ({ files, ref: c.ref ?? 'a'.repeat(40), skipped: [], provenance: { url: 'https://example.test', method: 'fixture pinned ref', verified: true } }),
  });

  it('a second, empty home reproduces the same skills, byte for byte, from the lockfile', async () => {
    const depsA: Deps = { connectors: new ConnectorRegistry().register(fx()), adapters: deps.adapters };
    syncSources(sys, depsA.connectors);
    createGrant(sys, { preset: 'balanced', publishers: ['acme'], by: 'test' });
    await scan(sys, depsA.connectors.get('fx'), { mode: 'broad' });
    const candId = sys.db.get<{ id: string }>("SELECT id FROM candidates WHERE source_id='fx'")!.id;
    await evaluateCandidate(sys, depsA, candId);
    const a = write(mk('synaptome-bs-lock-a-'), PROJECTS.node);
    applyBootstrap(sys, depsA, planBootstrap(sys, a));
    expect(placed(a)).toContain('syn-vitest-unit-testing');
    // A second profile: its own home, nothing in its registry.
    const sysB = openSystem(mk('synaptome-bs-home-b-'))!;
    try {
      const depsB: Deps = { connectors: new ConnectorRegistry().register(fx()), adapters: deps.adapters };
      createGrant(sysB, { preset: 'balanced', publishers: ['acme'], by: 'test' });
      const b = write(mk('synaptome-bs-lock-b-'), PROJECTS.node);
      // The person reproducing the lockfile confirms the locked bundle once (home B's own policy decides otherwise).
      // D-077 (review 2, H1): from a non-owner origin nothing outside policy is placed...
      const agent = await bootstrapFromLock(sysB, depsB, write(mk('synaptome-bs-lock-c-'), PROJECTS.node), path.join(a, LOCKFILE), { approve: true, origin: 'cli' });
      expect(agent.placed).toEqual([]);
      // ...while the person at a terminal (owner channel) confirms the locked bundle once.
      const r = await bootstrapFromLock(sysB, depsB, b, path.join(a, LOCKFILE), { approve: true, origin: 'owner-cli' });
      const lockA = JSON.parse(fs.readFileSync(path.join(a, LOCKFILE), 'utf8'));
      const unitA = lockA.items.find((i: any) => i.name === 'vitest-unit-testing');
      // Items seeded only in home A (no source recorded) cannot be reproduced and say so; the sourced one is.
      expect(r.problems.filter((p) => !/no source recorded/.test(p))).toEqual([]);
      expect(r.placed).toContain(unitA.capabilityId);
      const f = (d: string) => fs.readFileSync(path.join(d, '.claude', 'skills', 'syn-vitest-unit-testing', 'SKILL.md'), 'utf8');
      expect(f(b)).toBe(f(a));
      // Different upstream content is refused.
      const tampered = { ...lockA, items: lockA.items.map((i: any) => (i.name === 'vitest-unit-testing' ? { ...i, contentHash: 'f'.repeat(64) } : i)) };
      const lockC = path.join(mk('synaptome-bs-lock-c-'), LOCKFILE);
      fs.writeFileSync(lockC, JSON.stringify(tampered));
      const c = write(mk('synaptome-bs-lock-cp-'), PROJECTS.node);
      const rc = await bootstrapFromLock(sysB, depsB, c, lockC);
      expect(rc.problems.join(' ')).toMatch(/differs from the locked fffffffffff/);
    } finally {
      sysB.close();
    }
  });
});
