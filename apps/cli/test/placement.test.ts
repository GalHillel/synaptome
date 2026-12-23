import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ownership from '@synaptome/ownership';
import { PRODUCT, type Sys, appendSpool, collectHostEvents, openSystem, sealRecord, setSetting, upsertCapability, writeSnapshot } from '@synaptome/core';
import { routeForHook } from '../src/hook-route';
import { recentHookLog } from '../src/hook-state';
import { statusLine } from '../src/hook-status';
import { extractCore } from '../src/inline';
import { materializeSelection } from '../src/materialize';
import { semanticPaths } from '../src/semantic';

vi.mock('@synaptome/ownership', async (load) => ({ ...(await load<typeof ownership>()) }));

let root: string;
let project: string;
let sys: Sys;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-place-'));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
  sys = openSystem(path.join(root, 'home'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  sys.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const DESCRIPTION = 'Write integration tests for payment webhook handlers.';
function add(name: string, body = 'Test the handler.', extra: { path: string; content: string }[] = []) {
  const id = `acme.${name}`;
  const files = [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: ${DESCRIPTION}\n---\n# ${name}\n${body}\n` }, ...extra].map((f) => ({ ...f, size: f.content.length }));
  const snapshot = writeSnapshot(sys, id, files);
  upsertCapability(sys, { id, name, description: DESCRIPTION, kind: 'skill', domain: 'testing', tags: ['webhook', 'integration-tests'], entryFile: 'SKILL.md', security: { tier: 'A' }, license: { spdx: 'MIT', evidence: 'LICENSE', compatible: 'yes' } } as any, { status: 'approved', ...(snapshot as object) });
  return id;
}
const placedFile = (name: string, file = 'SKILL.md') => path.join(project, '.claude', 'skills', `syn-${name}`, file);

describe('placing a skill in a project', () => {
  it.skipIf(process.platform === 'win32')('never writes through a file that is a link', () => {
    const outside = path.join(root, 'outside.md');
    fs.writeFileSync(outside, '');
    const id = add('one');
    materializeSelection(sys, project, [id]);
    fs.rmSync(placedFile('one'));
    fs.symlinkSync(outside, placedFile('one'));
    expect(materializeSelection(sys, project, [id]).skipped[0].reason).toMatch(/link to somewhere else/);
    expect(fs.readFileSync(outside, 'utf8')).toBe('');
  });

  it.skipIf(process.platform === 'win32')('never writes its list through a link', () => {
    const outside = path.join(root, 'outside.json');
    fs.writeFileSync(outside, '{"mine":true}');
    fs.mkdirSync(path.join(project, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync(outside, path.join(project, '.claude', 'skills', '.synaptome-materialized.json'));
    expect(materializeSelection(sys, project, [add('one')]).skipped[0].reason).toMatch(/link to somewhere else/);
    expect(fs.readFileSync(outside, 'utf8')).toBe('{"mine":true}');
    expect(fs.existsSync(placedFile('one'))).toBe(false);
  });

  it('that stops halfway leaves a record, so the next time finishes it', () => {
    const id = add('one');
    const real = ownership.writeAtomic;
    const write = vi.spyOn(ownership, 'writeAtomic');
    write.mockImplementation((file: string, content: any) => {
      real(file, content);
      if (file.endsWith('SKILL.md')) throw new Error('stopped');
    });
    expect(() => materializeSelection(sys, project, [id])).toThrow('stopped');
    write.mockImplementation(real);
    expect(materializeSelection(sys, project, [id])).toMatchObject({ placed: [{ skill: 'syn-one' }], created: [], skipped: [] });
  });

  it('takes the licence of the repository along when the package has none', () => {
    materializeSelection(sys, project, [add('one', 'x', [{ path: '.upstream/LICENSE', content: 'MIT License, Acme' }])]);
    expect(fs.readFileSync(placedFile('one', 'LICENSE'), 'utf8')).toBe('MIT License, Acme');
    expect(fs.readFileSync(placedFile('one'), 'utf8')).toContain('MIT LICENSE beside this file');
  });
});

describe('what a prompt is told', () => {
  const context = async () => JSON.parse((await routeForHook(sys.home, 'Write integration tests for the payment webhook handler', undefined, performance.now(), { id: 's', project })).output ?? '{}').hookSpecificOutput?.additionalContext ?? '';
  it('a skill that was placed a moment ago is offered through the tool, and as a project skill from then on', async () => {
    add('webhook-tests');
    fs.writeFileSync(path.join(project, PRODUCT.bridgeFile), JSON.stringify(sealRecord(sys.home, project, 'bridge', { materialize: true })));
    expect(await context()).toMatch(/get_capability/);
    expect(await context()).toContain('project skill "syn-webhook-tests" (Skill tool)');
  });

  it('a host other than Claude Code is never sent to a project skill', async () => {
    add('webhook-tests');
    fs.writeFileSync(path.join(project, PRODUCT.bridgeFile), JSON.stringify(sealRecord(sys.home, project, 'bridge', { materialize: true })));
    const told = async () => (await routeForHook(sys.home, 'Write integration tests for the payment webhook handler', undefined, performance.now(), { id: 's', project }, { id: 'codex', event: 'UserPromptSubmit', plain: true })).output ?? '';
    await told();
    const second = await told();
    expect(second).toMatch(/get_capability/);
    expect(second).not.toMatch(/Skill tool/);
    expect(fs.existsSync(path.join(project, '.claude'))).toBe(false);
  });

  it('closest names are not offered when a skill was chosen but did not fit', async () => {
    add('webhook-tests');
    setSetting(sys.db, 'routing.hook.maxTokens', 0);
    expect(await context()).toBe('');
  });
});

it('a skill whose loading failed is not shown as the last one loaded', () => {
  const load = (ev: string, subject: string) => appendSpool(sys.home, { ts: new Date().toISOString(), sid: 's', host: 'claude-code', ev, tool: 'Skill', subject } as any);
  appendSpool(sys.home, { ts: new Date().toISOString(), sid: 's', host: 'claude-code', ev: 'prompt', offered: ['a.good', 'a.bad'], tokens: 5 } as any);
  load('tool', 'a.good');
  load('tool', 'a.bad');
  load('tool-failed', 'a.bad');
  expect(statusLine(sys.home, 's')).toContain('1 loaded (good)');
  collectHostEvents(sys);
  expect(statusLine(sys.home, 's')).toContain('1 loaded (good)');
});

it('headings inside a code block with another kind of mark are not sections', () => {
  const body = '# Rules\n- keep it short\n- name things\n\n~~~md\n```\n# inner rules\n```\n~~~\n\n## Steps\n- one\n- two\n';
  expect(extractCore(body).sections).toEqual(['Rules', 'Steps']);
});

it('the meaning check is loaded only from an absolute place', () => {
  vi.stubEnv('SYNAPTOME_SEMANTIC_RUNTIME', path.join('addons', 'x'));
  expect(() => semanticPaths(sys.home)).toThrow(/absolute/);
});

it.skipIf(process.platform === 'win32')('a log in the shared temporary folder is read only from a folder of this person', () => {
  vi.stubEnv('TMPDIR', root);
  const theirs = path.join(root, 'theirs');
  fs.mkdirSync(theirs);
  fs.writeFileSync(path.join(theirs, 'hook.log'), `${new Date().toISOString()} problem planted\n`);
  fs.symlinkSync(theirs, path.join(root, `synaptome-hook-${process.getuid!()}`));
  expect(recentHookLog(sys.home)).toEqual([]);
});
