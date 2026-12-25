import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { type DiscoveryConnector, type FetchedFile, getCapability, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { type Deps, dynamicTestCheck, evaluateCandidate, probeIsolation, promotionPolicy, validateRules } from '../src/index';
import { type PolicyFacts, type PolicyRule, ruleMatches, validatePolicySetting } from '../src/policy';

const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software';
const f = (p: string, content: string): FetchedFile => ({ path: p, content, size: content.length });
const skillMd = (name: string) =>
  `---\nname: ${name}\ndescription: Write clear release notes from a list of merged changes. Use when the user asks for a changelog or release summary. Do not use for commit messages.\n---\n# ${name}\n\n## Workflow\n1. Group changes by type.\n2. Lead with user-visible impact.\n\n## Example\n\`\`\`\n### Added\n- Export to CSV\n\`\`\`\n\n${'Guidance line that explains the reasoning behind the structure in plain language. '.repeat(12)}\n`;

let sys: ReturnType<typeof tempSystem>;
let claudeRoot: string;
let deps: Deps;

beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  fs.mkdirSync(path.join(claudeRoot, 'skills'), { recursive: true });
  const c: DiscoveryConnector = {
    id: 'fx', kind: 'fixture', title: 'Fixture', description: '', official: false,
    health: async () => ({ ok: true, detail: 'ok', authenticated: false }),
    search: async () => ({ drafts: [{ externalId: 'acme/skills:release-notes', kind: 'skill', name: 'release-notes', description: 'Release notes helper for changelog writing tasks', repo: 'acme/skills', path: 'release-notes', ref: 'a'.repeat(40), upstreamVersion: 'a'.repeat(40), publisher: 'acme', pushedAt: new Date().toISOString(), stars: 500, licenseSpdx: 'MIT' }] }),
    fetchPackage: async () => ({ files: [f('SKILL.md', skillMd('release-notes')), f('LICENSE', MIT)], skipped: [], provenance: { url: 'https://example.test/x', method: 'fixture pinned ref', verified: true } }),
  };
  deps = { connectors: new ConnectorRegistry().register(c), adapters: buildAdapterRegistry({ claudeRoot }) };
  syncSources(sys, deps.connectors);
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

async function evaluateWith(rules: unknown[], defaultEffect?: 'allow-auto' | 'require-approval') {
  setSetting(sys.db, 'policy.rules', rules);
  if (defaultEffect) setSetting(sys.db, 'policy.defaultEffect', defaultEffect);
  const r = await scan(sys, deps.connectors.get('fx'), { mode: 'broad' });
  return evaluateCandidate(sys, deps, r.candidateIds[0]);
}

describe('policy rules', () => {
  it('auto-promotes by default when every check passes, and cites the default', async () => {
    const r = await evaluateWith([]);
    expect(r.gate!.decision).toBe('auto-promote');
    expect(r.gate!.checks.find((c) => c.id === 'policy')).toMatchObject({ result: 'pass', evidence: 'no rule matched; default allow-auto' });
  });

  it('a deny rule blocks and is named as the reason', async () => {
    const r = await evaluateWith([{ id: 'no-acme', when: { publisher: 'acme' }, effect: 'deny', reason: 'not trusted here' }]);
    expect(r.gate!.decision).toBe('blocked');
    expect(r.gate!.blockers).toContain('policy no-acme');
    expect(getCapability(sys, 'acme.release-notes')!.status).toBe('registered');
  });

  it('a require-approval rule stops automatic promotion of a package that passes every other check', async () => {
    const r = await evaluateWith([{ id: 'review-skills', when: { kind: 'skill', tier: 'A' }, effect: 'require-approval' }]);
    expect(r.gate!.decision).toBe('needs-approval');
    expect(r.gate!.checks.find((c) => c.id === 'policy')!.evidence).toMatch(/rule "review-skills" \(require-approval\)/);
  });

  it('applies the first matching rule only', async () => {
    const r = await evaluateWith([
      { id: 'allow-acme', when: { publisher: 'acme' }, effect: 'allow-auto' },
      { id: 'deny-skills', when: { kind: 'skill' }, effect: 'deny' },
    ]);
    expect(r.gate!.decision).toBe('auto-promote');
  });

  it('with a require-approval default, an allow-auto rule permits automatic promotion only when every check passes', async () => {
    expect((await evaluateWith([], 'require-approval')).gate!.decision).toBe('needs-approval');
    setSetting(sys.db, 'policy.rules', [{ id: 'trusted', when: { publisher: 'acme' }, effect: 'allow-auto' }]);
    expect(promotionPolicy(sys, deps).evaluate('acme.release-notes', 'claude-code').decision).toBe('auto-promote');
  });

  it('can never loosen the gate: allow-auto on a package that fails a check still needs approval', async () => {
    await evaluateWith([]);
    sys.db.run("UPDATE capabilities SET record = json_set(record, '$.license.compatible', 'unknown') WHERE id = 'acme.release-notes'");
    setSetting(sys.db, 'policy.rules', [{ id: 'everything', when: { kind: 'skill' }, effect: 'allow-auto' }]);
    const g = promotionPolicy(sys, deps).evaluate('acme.release-notes', 'claude-code');
    expect(g.decision).toBe('needs-approval');
  });

  it('an unknown field in a rule never matches, so a typo cannot widen it', async () => {
    const r = await evaluateWith([{ id: 'typo', when: { publsher: 'acme' }, effect: 'deny' }]);
    expect(r.gate!.decision).toBe('auto-promote');
  });

  it('validates rules before they are saved', () => {
    expect(validateRules([{ id: 'ok', when: { kind: ['skill', 'agent'], permission: 'network' }, effect: 'require-approval' }])).toEqual([]);
    const errors = validateRules([{ id: 'a', when: { kind: 'skill' }, effect: 'deny' }, { id: 'a', when: { colour: 'red' }, effect: 'allow' }, { when: {}, effect: 'deny' }, { id: 'p', when: { namePattern: '([' }, effect: 'deny' }]).join('\n');
    for (const expected of [/duplicate id/, /unknown field "colour"/, /effect must be/, /id is required/, /at least one field/, /not a valid regular expression/]) expect(errors).toMatch(expected);
    expect(validateRules({})).toEqual(['rules must be a list']);
  });
});

describe('what a rule applies to', () => {
  const facts: PolicyFacts = { kind: 'skill', tier: 'B', trust: 'low', licence: 'MIT', permission: ['network'], publisher: 'Acme', holder: 'acme-labs', stated: null, source: 'github', origin: 'discovered', name: 'release-notes' };
  const applies = (when: Record<string, unknown>, effect: PolicyRule['effect'] = 'deny', about = facts) => ruleMatches({ id: 'r', when, effect } as PolicyRule, about);

  it.each([
    ['kind', 'SKILL', 'agent'],
    ['tier', 'b', 'A'],
    ['trust', 'low', 'high'],
    ['licence', 'mit', 'GPL-3.0'],
    ['permission', 'network', 'delete'],
    ['publisher', 'acme', 'other'],
    ['source', 'github', 'npm'],
    ['origin', 'discovered', 'forged'],
    ['namePattern', '^release-', '^deploy-'],
  ])('%s: %s applies, %s does not', (field, same, other) => {
    expect(applies({ [field]: same })).toBe(true);
    expect(applies({ [field]: other })).toBe(false);
    expect(applies({ [field]: [other, same] })).toBe(true);
  });

  it('needs every field it names, in either order', () => {
    expect(applies({ kind: 'skill', namePattern: '^release-' })).toBe(true);
    expect(applies({ kind: 'agent', namePattern: '^release-' })).toBe(false);
    expect(applies({ namePattern: '^deploy-', kind: 'skill' })).toBe(false);
    expect(applies({ kind: 'skill', colour: 'red' })).toBe(false);
  });

  it('a pattern that is not valid applies to nothing', () => {
    expect(applies({ namePattern: '(' })).toBe(false);
    expect(applies({ namePattern: ['(', 'notes$'] })).toBe(true);
  });

  it('permits only by who holds the code, and refuses also by the name the package gives itself', () => {
    expect(applies({ publisher: 'acme' }, 'allow-auto')).toBe(false);
    expect(applies({ publisher: 'acme-labs' }, 'allow-auto')).toBe(true);
    expect(applies({ publisher: 'acme' }, 'require-approval')).toBe(true);
    expect(applies({ publisher: 'acme' }, 'allow-auto', { ...facts, source: '' })).toBe(true);
  });
});

describe('policy settings', () => {
  it.each([
    ['not a list', 'acme'],
    ['a number in the list', ['acme', 7]],
    ['an empty text in the list', ['acme', ' ']],
  ])('refuses %s', (_, value) => {
    for (const name of ['denyPublishers', 'denyNamePatterns']) {
      expect(validatePolicySetting(`policy.${name}`, value)).toEqual([`policy.${name} must be a list of texts`]);
      expect(validatePolicySetting('policy', { [name]: value })).toEqual([`policy.${name} must be a list of texts`]);
    }
  });

  it('accepts what is right, and says nothing about other settings', () => {
    expect(validatePolicySetting('policy', { denyPublishers: ['acme'], denyNamePatterns: ['^x-'], rules: [] })).toEqual([]);
    expect(validatePolicySetting('policy.denyPublishers', [])).toEqual([]);
    expect(validatePolicySetting('ui.theme', 7)).toEqual([]);
    expect(validatePolicySetting('policy', null)).toEqual([]);
  });

  it('names every fault of a rule', () => {
    const faults = (rule: unknown) => validateRules([rule]);
    const good = { id: 'r', when: { kind: 'skill' }, effect: 'deny' };
    expect(faults(good)).toEqual([]);
    expect(faults(null)).toEqual(['rule 1: not an object']);
    expect(faults('deny all')).toEqual(['rule 1: not an object']);
    expect(faults({ ...good, id: 7 })).toEqual(['rule 1 (7): id is required']);
    expect(faults({ ...good, id: '' })).toEqual(['rule 1: id is required']);
    expect(faults({ id: 'r', effect: 'deny' })).toEqual(['rule 1 (r): "when" must name at least one field']);
    expect(faults({ ...good, when: 'all' })).toContain('rule 1 (r): "when" must name at least one field');
    expect(faults({ ...good, when: { kind: [7] } })).toEqual(['rule 1 (r): "kind" must name at least one value']);
    expect(faults({ ...good, when: { kind: ' ' } })).toEqual(['rule 1 (r): "kind" must name at least one value']);
  });
});

describe('isolation for dynamic tests', () => {
  const fakeRun = (ok: Record<string, string>) => ((cmd: string) => ({ status: ok[cmd] ? 0 : 1, stdout: ok[cmd] ?? '' })) as any;
  const find = (name: string) => `/programs/${name}`;
  const found = (...ids: string[]) => () => ({ present: ids.map((id) => ({ id, detail: `${id} 27` })), checkedAt: '' }) as any;

  it('finds Windows Sandbox, Docker and Podman without running anything untrusted', () => {
    expect(probeIsolation({ run: fakeRun({}), exists: () => false, find }).present).toEqual([]);
    const some = probeIsolation({ run: fakeRun({ '/programs/docker': '27.1.0' }), exists: () => true, find });
    expect(some.present.map((a) => a.id)).toEqual(process.platform === 'win32' ? ['windows-sandbox', 'docker'] : ['docker']);
  });

  it('starts only the program that PATH names, by its full path, and nothing when PATH has none', () => {
    const started: string[] = [];
    const run = ((cmd: string) => (started.push(cmd), { status: 1, stdout: '' })) as any;
    probeIsolation({ run, exists: () => false, find: () => null });
    expect(started).toEqual([]);
    probeIsolation({ run, exists: () => false, find });
    expect(started).toEqual(['/programs/docker', '/programs/podman']);
  });

  it('never passes for executable content, whatever isolation the machine has, and does not look for it otherwise', () => {
    let probed = 0;
    expect(dynamicTestCheck(false, () => (probed++, { present: [], checkedAt: '' }) as any).result).toBe('pass');
    expect(probed).toBe(0);
    for (const probe of [found(), found('docker'), found('docker', 'windows-sandbox')]) expect(dynamicTestCheck(true, probe).result).toBe('unknown');
  });
});
