import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { keepLine, takeLine } from '../src/hook-state';

vi.setConfig({ testTimeout: 90_000 });

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'synaptome.mjs');
const REQUEST = 'Write a 3P status update for the leadership team about the billing migration';
const GO_ON = { continue: true };
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-later-'));
  const sys = openSystem(home)!;
  const description = 'Write internal communications such as status reports, leadership updates and 3P updates';
  const files = [{ path: 'SKILL.md', content: `---\nname: internal-comms\ndescription: ${description}\n---\n# Internal comms`, size: 1 }];
  upsertCapability(sys, { id: 'acme.internal-comms', name: 'internal-comms', description, kind: 'skill', domain: 'docs', tags: ['status', 'leadership', '3p'], entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(sys, 'acme.internal-comms', files), body: files[0]!.content });
  sys.close();
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function hook(payload: object, at = home): Promise<any> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [BIN, '--home', at, 'hook', 'user-prompt', '--host', 'cursor', '--later']);
    let out = '';
    child.stdout.on('data', (part) => (out += part));
    child.on('error', fail);
    child.on('close', (code) => {
      try {
        expect(code).toBe(0);
        done(JSON.parse(out));
      } catch {
        fail(new Error(`ended with ${code} and said "${out}"`));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}
const asked = (id: string, prompt = REQUEST) => ({ conversation_id: id, generation_id: 'g1', hook_event_name: 'beforeSubmitPrompt', workspace_roots: [home], user_email: 'someone@example.com', prompt, attachments: [] });
const used = (id: string) => ({ conversation_id: id, generation_id: 'g1', hook_event_name: 'postToolUse', workspace_roots: [home], tool_name: 'Read', tool_input: {}, tool_output: '{}', cwd: home });
const GIVEN = { additional_context: expect.stringContaining('acme.internal-comms') };

it('gives each of twenty sessions its skill once, after the first tool, also when two tools end together', async () => {
  const sessions = Array.from({ length: 20 }, (_, at) => `session-${at}`);
  for (let at = 0; at < sessions.length; at += 4) {
    const some = sessions.slice(at, at + 4);
    expect(await Promise.all(some.map((id) => hook(asked(id))))).toEqual(some.map(() => GO_ON));
    for (const id of some) expect((await Promise.all([hook(used(id)), hook(used(id))])).filter((said) => said?.additional_context)).toEqual([GIVEN]);
    expect(await Promise.all(some.map((id) => hook(used(id))))).toEqual(some.map(() => ({})));
  }
  expect(fs.readdirSync(path.join(home, 'cache', 'lines'))).toEqual([]);
});

it('has nothing to give when another tool that ended at the same moment moved the file on', () => {
  keepLine(home, 's', 'text');
  const move = fs.renameSync;
  const moved = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    move(from, to);
    move(to, `${from}.other`);
  });
  expect(takeLine(home, 's')).toBeNull();
  moved.mockRestore();
  keepLine(home, 's', 'text');
  expect([takeLine(home, 's'), takeLine(home, 's')]).toEqual(['text', null]);
});

it('adds nothing to a simple request, and forgets what an earlier request would have got', async () => {
  await hook(asked('one'));
  expect(await hook(asked('one', 'thanks'))).toEqual(GO_ON);
  expect(await hook(used('one'))).toEqual({});
});

it('lets the request go on when Synaptome cannot choose, and keeps no address of a person', async () => {
  fs.writeFileSync(path.join(home, 'synaptome.db'), 'not a database');
  expect(await hook(asked('two'))).toEqual(GO_ON);
  const none = path.join(home, 'not-there');
  expect(await hook(asked('two'), none)).toEqual(GO_ON);
  expect(await hook(used('two'), none)).toEqual({});
  expect(fs.existsSync(none)).toBe(false);
  const kept = fs.readdirSync(home, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'latin1'));
  expect(kept.filter((text) => text.includes('someone@example.com'))).toEqual([]);
});
