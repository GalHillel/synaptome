import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Deps } from '@synaptome/acquisition';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { type ModelProvider, getCapability, tempSystem, transitionCapability } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { evalSetSummary, listEvalCases, listEvals, modelRunner, removeEvalCase } from '@synaptome/evaluation';
import { activate, defaultStrategy, listGaps, routeTask } from '@synaptome/router';
import { forgeAuthor, forgeAuthorHeldout, forgeCheck, forgeDecide, forgeDeprecate, forgeEvaluate, forgeNew, forgeRevise, forgeRollback, getForge } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
let deps: Deps;
let claudeRoot: string;
beforeEach(() => {
  sys = tempSystem();
  claudeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-claude-'));
  deps = { connectors: new ConnectorRegistry(), adapters: buildAdapterRegistry({ claudeRoot }) };
});
afterEach(() => {
  sys.dispose();
  fs.rmSync(claudeRoot, { recursive: true, force: true });
});

const SKILL = `---
name: webgl-product-configurator
description: Build interactive WebGL product configurators with three.js. Use when the user wants a 3d product viewer or configurator in the browser with material, colour or part options.
license: MIT
---
# WebGL product configurator

## Scene setup
Use one renderer, cap the pixel ratio at 2, and render on demand instead of in a permanent loop.

## Variants
Model options as data. Swap materials rather than meshes when only colour or finish changes, and dispose replaced textures.

## When not to use
Do not use for plain image galleries, 2d charts, or server-side rendering questions; those need no 3d pipeline.
${'Further guidance explaining trade-offs in plain language. '.repeat(8)}
`;
const POSITIVE = ['Build an interactive WebGL product configurator with three.js', 'Create a 3d WebGL configurator for our sofa range in the browser', 'Add colour options to the three.js WebGL product viewer'];
const NEGATIVE = ['Write a SQL migration that adds an index to the orders table', 'Summarise this quarterly finance report for the board', 'Fix the failing pytest in the date parser'];
const behaviour = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, prompt: `${prefix} question ${i}`, must: ['alpha'] }));
const GAP = 'webgl three.js interactive';

const model = (o: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'fake',
  title: 'Fake model',
  availability: async () => ({ available: true, authenticated: true, detail: 'ok' }),
  complete: async (r) => ({ ok: true, ms: 1, text: r.system ? 'alpha' : 'nothing' }),
  ...o,
});
const evals = (c: { path: string }, file: string) => path.join(c.path, 'evals', file);
function start(positive = POSITIVE) {
  const c = forgeNew(sys, { gap: GAP, name: 'webgl-product-configurator' });
  fs.writeFileSync(path.join(c.path, 'SKILL.md'), SKILL);
  fs.writeFileSync(evals(c, 'activation.json'), JSON.stringify({ positive, negative: NEGATIVE }));
  fs.writeFileSync(evals(c, 'cases.json'), JSON.stringify(behaviour('train', 3)));
  fs.writeFileSync(evals(c, 'heldout.json'), JSON.stringify(behaviour('held', 6)));
  return c;
}
const edit = (c: { path: string }, extra: string) => fs.appendFileSync(path.join(c.path, 'SKILL.md'), `\n${extra}\n`);
const check = (id: string) => forgeCheck(sys, deps, id);
const evaluate = (id: string) => forgeEvaluate(sys, id, modelRunner(model()));
const decide = (id: string, origin = 'owner-cli') => forgeDecide(sys, deps, id, { origin });
async function promoted() {
  const c = start();
  check(c.id);
  await evaluate(c.id);
  expect(decide(c.id).state).toBe('promoted');
  return c;
}
const status = (id: string) => getCapability(sys, id)?.status;

describe('what is approved is what was evaluated', () => {
  it('a text edited after its evaluation is held until it is evaluated again', async () => {
    const c = start();
    check(c.id);
    await evaluate(c.id);
    edit(c, 'EDITED');
    check(c.id);
    const held = decide(c.id);
    expect(held.state).toBe('held');
    expect(status(c.capabilityId)).not.toBe('approved');
    await evaluate(c.id);
    expect(decide(c.id).state).toBe('promoted');
    expect(activate(sys, { capabilityId: c.capabilityId, host: 'test' }).content).toContain('EDITED');
  });

  it('a text edited after its evaluation without a new check is held too', async () => {
    const c = start();
    check(c.id);
    await evaluate(c.id);
    edit(c, 'EDITED');
    expect(decide(c.id).decision!.reasons.join(' ')).toMatch(/changed after it was checked and evaluated/);
    expect(status(c.capabilityId)).not.toBe('approved');
  });

  it('an evaluation needs a checked text', async () => {
    const c = start();
    check(c.id);
    edit(c, 'EDITED');
    await expect(evaluate(c.id)).rejects.toThrow(/changed after the checks/);
  });

  it('activation is tested with the router that serves requests', () => {
    const c = start(['three.js configurator', ...POSITIVE.slice(1)]);
    const x = check(c.id);
    const strategy = defaultStrategy(sys, { assumeEligible: new Set([c.capabilityId]) });
    expect(listEvals(sys, c.capabilityId).find((e) => e.suite === 'activation')!.runner).toBe(`router:${strategy.id}`);
    for (const p of x.record.activation!.positives) expect(p.passed, p.prompt).toBe(strategy.route(p.prompt).selected.some((s) => s.capabilityId === c.capabilityId));
  });
});

describe('cases in the workspace', () => {
  it('cases added after the first check are read, and a removed case stays removed', () => {
    const c = start(POSITIVE.slice(0, 2));
    fs.rmSync(evals(c, 'heldout.json'));
    expect(check(c.id).record.lint!.problems.join(' ')).toMatch(/has 2 and 3/);
    fs.writeFileSync(evals(c, 'activation.json'), JSON.stringify({ positive: POSITIVE, negative: NEGATIVE }));
    fs.writeFileSync(evals(c, 'heldout.json'), JSON.stringify(behaviour('held', 6)));
    expect(check(c.id).state).toBe('checked');
    expect(evalSetSummary(sys, c.capabilityId)).toMatchObject({ train: { positive: 3, negative: 3, behaviour: 3 }, heldout: { behaviour: 6 } });
    removeEvalCase(sys, c.capabilityId, 'held0');
    check(c.id);
    expect(listEvalCases(sys, c.capabilityId, { split: 'heldout' }).map((x) => x.id)).not.toContain('held0');
  });

  it('a byte order mark is accepted; a broken or misshaped file is named', () => {
    const c = start();
    fs.writeFileSync(evals(c, 'activation.json'), `\ufeff${JSON.stringify({ positive: POSITIVE, negative: NEGATIVE })}`);
    expect(check(c.id).state).toBe('checked');
    fs.writeFileSync(evals(c, 'activation.json'), '{"positive": [],}');
    expect(() => check(c.id)).toThrow(/evals\/activation\.json is not valid JSON/);
    fs.writeFileSync(evals(c, 'activation.json'), 'null');
    expect(() => check(c.id)).toThrow(/evals\/activation\.json must hold an object/);
    fs.writeFileSync(evals(c, 'activation.json'), '{}');
    fs.writeFileSync(evals(c, 'cases.json'), '{}');
    expect(() => check(c.id)).toThrow(/evals\/cases\.json must hold a list/);
  });
});

describe('a model as author', () => {
  const answer = (text: string, truncated = false) => model({ complete: async () => ({ ok: true, ms: 1, text, truncated }) });

  it('writes only drafts, keeps the text it replaces, and refuses an unfinished answer', async () => {
    const c = await promoted();
    await expect(forgeAuthor(sys, c.id, answer('---\nname: x\n---\nnew'))).rejects.toThrow(/a model writes only drafts/);
    expect(fs.readFileSync(path.join(c.path, 'SKILL.md'), 'utf8')).toBe(SKILL);
    forgeRevise(sys, c.id, 'second edition');
    expect(await forgeAuthor(sys, c.id, answer('---\nname: x\n---\ncut off he', true))).toMatchObject({ status: 'blocked', detail: expect.stringMatching(/output limit/) });
    expect(fs.readFileSync(path.join(c.path, 'SKILL.md'), 'utf8')).toBe(SKILL);
    expect(await forgeAuthor(sys, c.id, answer('---\nname: x\n---\nnew'))).toMatchObject({ status: 'written' });
    expect(fs.readFileSync(evals(c, 'SKILL.previous.md'), 'utf8')).toBe(SKILL);
  });

  it('reports the error of the provider when writing cases fails', async () => {
    const c = forgeNew(sys, { gap: GAP, name: 'webgl-product-configurator' });
    const limited = model({ complete: async (r) => (/complete contents of SKILL/.test(r.prompt) ? { ok: true, ms: 1, text: SKILL } : { ok: false, ms: 1, text: '', error: 'HTTP 429: slow down' }) });
    expect((await forgeAuthor(sys, c.id, limited)).detail).toMatch(/HTTP 429: slow down/);
    expect(await forgeAuthorHeldout(sys, c.id, limited)).toMatchObject({ status: 'blocked', detail: expect.stringMatching(/HTTP 429: slow down/) });
  });
});

describe('decisions of the owner stand', () => {
  it('a rejection made while an evaluation runs is kept', async () => {
    const c = start();
    check(c.id);
    const running = forgeEvaluate(sys, c.id, { id: 'slow', run: async (input) => {
      forgeDecide(sys, deps, c.id, { reject: 'unsafe', origin: 'owner-cli' });
      return modelRunner(model()).run(input);
    } });
    await expect(running).rejects.toThrow(/changed while this was running/);
    expect(getForge(sys, c.id)).toMatchObject({ state: 'rejected', decision: { verdict: 'reject' } });
  });

  it('a check does not bring back a blocked or deprecated skill', async () => {
    const c = await promoted();
    forgeDeprecate(sys, c.id, 'retired');
    expect(() => check(c.id)).toThrow(/is deprecated/);
    expect(() => decide(c.id)).toThrow();
    expect(status(c.capabilityId)).toBe('deprecated');
    expect(sys.db.get<{ status: string }>('SELECT status FROM capabilities WHERE id = ?', c.capabilityId)!.status).toBe('deprecated');
  });

  it('a check does not lift a block', () => {
    const c = start();
    check(c.id);
    transitionCapability(sys, c.capabilityId, 'blocked', { reason: 'unsafe', by: 'owner' });
    expect(() => check(c.id)).toThrow(/is blocked/);
    expect(status(c.capabilityId)).toBe('blocked');
  });

  it('a gap stays open to other work until the skill is approved', async () => {
    routeTask(sys, 'Build an advanced interactive WebGL product configurator with three.js');
    const gap = listGaps(sys)[0].term;
    const c = start();
    sys.db.run('UPDATE forge_candidates SET gap = ? WHERE id = ?', gap, c.id);
    check(c.id);
    await evaluate(c.id);
    decide(c.id, 'mcp');
    expect(status(c.capabilityId)).toBe('registered');
    expect(listGaps(sys)[0].status).not.toBe('closed');
    transitionCapability(sys, c.capabilityId, 'approved', { reason: 'reviewed', by: 'owner' });
    expect(listGaps(sys)[0].status).toBe('closed');
  });
});

describe('files and names', () => {
  it('two names without Latin letters give two candidates', () => {
    const a = forgeNew(sys, { gap: 'בדיקות נגישות' });
    const b = forgeNew(sys, { gap: 'חשבוניות מס' });
    expect(a.id).not.toBe(b.id);
    expect([a.name, b.name].every((n) => /^[a-z0-9][a-z0-9-]*$/.test(n))).toBe(true);
  });

  it('a file that is not text is refused instead of being damaged', () => {
    const c = start();
    fs.writeFileSync(path.join(c.path, 'logo.png'), Buffer.from('8950fffe0080', 'hex'));
    const x = check(c.id);
    expect(x.state).toBe('draft');
    expect(x.record.lint!.problems.join(' ')).toMatch(/not text: logo\.png/);
  });

  async function twoVersions() {
    const c = await promoted();
    forgeRevise(sys, c.id, 'second edition');
    edit(c, 'SECOND');
    check(c.id);
    await evaluate(c.id);
    expect(decide(c.id).record.versions).toHaveLength(2);
    return c;
  }
  const text = (c: { path: string }) => fs.readFileSync(path.join(c.path, 'SKILL.md'), 'utf8');

  it('a rollback that is refused leaves the workspace as it was', async () => {
    const c = await twoVersions();
    forgeDeprecate(sys, c.id, 'retired');
    expect(() => forgeRollback(sys, deps, c.id, { origin: 'owner-cli' })).toThrow(/is deprecated/);
    expect(text(c)).toContain('SECOND');
  });

  it('a rollback says when the installed copy could not follow', async () => {
    const c = await twoVersions();
    const broken: Deps = { ...deps, adapters: { ...deps.adapters, get: () => { throw new Error('disk full'); } } as unknown as Deps['adapters'] };
    const back = forgeRollback(sys, broken, c.id, { origin: 'owner-cli' });
    expect(text(c)).not.toContain('SECOND');
    expect(back.decision!.reasons.join(' ')).toMatch(/sandbox install failed.*disk full/);
  });
});
