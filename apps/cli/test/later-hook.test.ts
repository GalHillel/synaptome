import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { keepLine, keepSent, takeLine } from '../src/hook-state';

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

it('leaves the text to another tool that moved the file on after it was read here', () => {
  keepLine(home, 's', 'text');
  const read = fs.readFileSync;
  const reading = vi.spyOn(fs, 'readFileSync').mockImplementationOnce((file) => {
    const text = read(file, 'utf8');
    fs.renameSync(file as string, `${file}.other`);
    return text;
  });
  expect(takeLine(home, 's')).toBeNull();
  reading.mockRestore();
  const lines = path.join(home, 'cache', 'lines');
  expect(fs.readdirSync(lines).map((name) => fs.readFileSync(path.join(lines, name), 'utf8'))).toEqual(['text']);
});

it('gives the text also when another program holds its file for a moment, and clears what could not be removed', () => {
  const held = () => {
    throw Object.assign(new Error('held'), { code: 'EPERM' });
  };
  keepLine(home, 's', 'text');
  const moving = vi.spyOn(fs, 'renameSync').mockImplementationOnce(held);
  const removing = vi.spyOn(fs, 'rmSync').mockImplementationOnce(held);
  expect([takeLine(home, 's'), takeLine(home, 's')]).toEqual(['text', null]);
  moving.mockRestore();
  removing.mockRestore();
  const lines = path.join(home, 'cache', 'lines');
  const [left] = fs.readdirSync(lines);
  fs.utimesSync(path.join(lines, left!), new Date(0), new Date(0));
  keepLine(home, 'other', 'text');
  expect(fs.readdirSync(lines)).not.toContain(left);
});

it('looks at a few old files for each new session, however many there are, until all of them are gone', () => {
  const dir = path.join(home, 'cache', 'code');
  fs.mkdirSync(dir, { recursive: true });
  const old = Array.from({ length: 300 }, (_, i) => `${i}.sent`);
  for (const name of old) {
    fs.writeFileSync(path.join(dir, name), '{}');
    fs.utimesSync(path.join(dir, name), 0, 0);
  }
  const looked = vi.spyOn(fs, 'statSync');
  keepSent(home, 'first', {});
  expect(looked.mock.calls.filter(([file]) => String(file).endsWith('.sent'))).toHaveLength(20);
  looked.mockRestore();
  for (let i = 0; i < 100; i++) keepSent(home, `session-${i}`, {});
  const left = fs.readdirSync(dir);
  expect(left.filter((name) => old.includes(name)).length).toBeLessThan(20);
  expect(left.filter((name) => !old.includes(name))).toHaveLength(101);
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
