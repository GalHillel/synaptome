import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type Deps, reject } from '@synaptome/acquisition';
import { buildAdapterRegistry } from '@synaptome/adapters';
import { type ModelProvider, getCapability, tempSystem, transitionCapability } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { modelRunner } from '@synaptome/evaluation';
import { forgeAuthor, forgeCheck, forgeDecide, forgeDeprecate, forgeEvaluate, forgeNew, forgeRevise, forgeRollback, getForge } from '../src/index';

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
const model = (complete?: ModelProvider['complete']): ModelProvider => ({
  id: 'fake', title: 'Fake model', availability: async () => ({ available: true, authenticated: true, detail: 'ok' }),
  complete: complete ?? (async (r) => ({ ok: true, ms: 1, text: r.system ? 'alpha' : 'nothing' })),
});
const file = (c: { path: string }, ...p: string[]) => path.join(c.path, ...p);
const text = (c: { path: string }) => fs.readFileSync(file(c, 'SKILL.md'), 'utf8');
function start() {
  const c = forgeNew(sys, { gap: 'webgl three.js interactive', name: 'webgl-product-configurator' });
  fs.writeFileSync(file(c, 'SKILL.md'), SKILL);
  fs.writeFileSync(file(c, 'evals', 'activation.json'), JSON.stringify({ positive: POSITIVE, negative: NEGATIVE }));
  fs.writeFileSync(file(c, 'evals', 'cases.json'), JSON.stringify(behaviour('train', 3)));
  fs.writeFileSync(file(c, 'evals', 'heldout.json'), JSON.stringify(behaviour('held', 6)));
  return c;
}
async function promote(c: { id: string }) {
  forgeCheck(sys, deps, c.id);
  await forgeEvaluate(sys, c.id, modelRunner(model()));
  expect(forgeDecide(sys, deps, c.id, { origin: 'owner-cli' }).state).toBe('promoted');
}
const back = (id: string) => forgeRollback(sys, deps, id, { origin: 'owner-cli' });
const status = (id: string) => getCapability(sys, id)?.status;

it('an evaluation that reads new cases from the workspace is saved', async () => {
  const c = start();
  forgeCheck(sys, deps, c.id);
  fs.writeFileSync(file(c, 'evals', 'heldout.json'), JSON.stringify(behaviour('held', 9)));
  const r = await forgeEvaluate(sys, c.id, modelRunner(model()));
  expect(r.state).toBe('evaluated');
  expect(r.record.baseline!.splits!.heldout!.cases).toBe(9);
});

it('a rollback after a rejected or unfinished revision returns to the last promoted version', async () => {
  const c = start();
  await promote(c);
  forgeRevise(sys, c.id, 'second edition');
  fs.appendFileSync(file(c, 'SKILL.md'), '\nSECOND\n');
  forgeDecide(sys, deps, c.id, { reject: 'worse', origin: 'owner-cli' });
  expect(back(c.id).state).toBe('promoted');
  expect(text(c)).toBe(SKILL);
  expect(status(c.capabilityId)).toBe('approved');
  expect(getForge(sys, c.id).record.versions).toHaveLength(1);

  forgeRevise(sys, c.id, 'second edition again');
  fs.appendFileSync(file(c, 'SKILL.md'), '\nSECOND\n');
  await promote(c);
  forgeRevise(sys, c.id, 'third edition');
  fs.appendFileSync(file(c, 'SKILL.md'), '\nTHIRD\n');
  back(c.id);
  expect(text(c)).toContain('SECOND');
  expect(text(c)).not.toContain('THIRD');
  const kept = fs.readdirSync(file(c, 'evals'), { recursive: true }).map(String).filter((f) => f.endsWith('SKILL.md'));
  expect(kept.some((f) => fs.readFileSync(file(c, 'evals', f), 'utf8').includes('THIRD'))).toBe(true);
  back(c.id);
  expect(text(c)).toBe(SKILL);
});

it('a skill that the owner rejected in the registry is not brought back by a check', () => {
  const c = start();
  forgeCheck(sys, deps, c.id);
  reject(sys, c.capabilityId, 'not wanted');
  expect(() => forgeCheck(sys, deps, c.id)).toThrow(/is rejected/);
  expect(status(c.capabilityId)).toBe('rejected');
});

it('the advice to reopen a withdrawn skill works, for the owner only', async () => {
  const c = start();
  await promote(c);
  forgeDeprecate(sys, c.id, 'retired');
  expect(() => forgeRevise(sys, c.id, 'needed again', { origin: 'cli' })).toThrow(/owner/);
  expect(status(c.capabilityId)).toBe('deprecated');
  expect(forgeRevise(sys, c.id, 'needed again', { origin: 'owner-cli' }).state).toBe('draft');
  forgeCheck(sys, deps, c.id);
  transitionCapability(sys, c.capabilityId, 'blocked', { reason: 'unsafe', by: 'owner' });
  expect(() => forgeRevise(sys, c.id, 'fixed', { origin: 'cli' })).toThrow(/owner/);
  expect(forgeRevise(sys, c.id, 'fixed', { origin: 'owner-cli' }).state).toBe('draft');
  expect(status(c.capabilityId)).toBe('registered');
});

it('names a case file with a wrong entry instead of failing', () => {
  const c = start();
  fs.writeFileSync(file(c, 'evals', 'cases.json'), '[null]');
  expect(() => forgeCheck(sys, deps, c.id)).toThrow(/evals\/cases\.json/);
  fs.writeFileSync(file(c, 'evals', 'cases.json'), '[]');
  fs.writeFileSync(file(c, 'evals', 'activation.json'), JSON.stringify({ positive: 'one', negative: [] }));
  expect(() => forgeCheck(sys, deps, c.id)).toThrow(/evals\/activation\.json/);
});

it('does not read through a link out of the workspace', () => {
  const c = start();
  const outside = path.join(claudeRoot, 'private');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'notes.md'), 'PRIVATE');
  fs.symlinkSync(outside, file(c, 'extra'), 'junction');
  expect(() => forgeCheck(sys, deps, c.id)).toThrow(/extra is a link/);
});

it('a cancelled run also ends the writing of cases', async () => {
  const c = start();
  const stop = new AbortController();
  const seen: (AbortSignal | undefined)[] = [];
  await forgeAuthor(sys, c.id, model(async (r) => (seen.push(r.signal), { ok: true, ms: 1, text: SKILL })), { signal: stop.signal });
  expect(seen).toEqual([stop.signal, stop.signal]);
});

it('a gap with a percent sign or underscore finds only its own tasks', () => {
  for (const [task, gaps] of [['first task', '["node_modules cleanup"]'], ['second task', '["nodeXmodules cleanup"]']]) sys.db.run("INSERT INTO route_decisions (task, origin, strategy, analysis, selected, excluded, gaps, created_at) VALUES (?,'test','s','{}','[]','[]',?,'2026-01-01')", task, gaps);
  const c = forgeNew(sys, { gap: 'node_modules cleanup' });
  const brief = fs.readFileSync(file(c, 'BRIEF.md'), 'utf8');
  expect(brief).toContain('first task');
  expect(brief).not.toContain('second task');
});

it('two processes that make the same draft do not overwrite each other', () => {
  const c = start();
  const get = sys.db.get.bind(sys.db);
  sys.db.get = ((sql: string, ...p: unknown[]) => (sql.startsWith('SELECT 1 FROM forge_candidates') ? undefined : get(sql, ...p))) as typeof sys.db.get;
  expect(() => forgeNew(sys, { gap: 'webgl three.js interactive', name: 'webgl-product-configurator' })).toThrow();
  sys.db.get = get as typeof sys.db.get;
  expect(text(c)).toBe(SKILL);
});
