import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type ConnectContext, connect, disconnect, hostEnv, landsAt, loadHosts } from '../src/index';

let root: string;
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-keep-'))); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('a file that Synaptome made stays when the person added only comments to it', () => {
  const project = path.join(root, 'project');
  const person = path.join(root, 'person');
  for (const d of [project, person]) fs.mkdirSync(d);
  const ctx: ConnectContext = { home: path.join(root, 'synaptome'), env: hostEnv(project, { SYNAPTOME_HOST_HOME: person }) };
  const opts = { scope: 'user' as const, parts: { mcp: true, skill: true }, server: { command: 'node', args: ['/opt/synaptome.mjs', 'mcp'] }, cli: 'node "/opt/synaptome.mjs"', launcher: null };
  const codex = loadHosts().hosts.find((h) => h.id === 'codex')!;
  const file = path.join(person, '.codex', 'config.toml');
  const first = connect(ctx, codex, opts);
  expect(fs.existsSync(file)).toBe(true);
  disconnect(ctx, first.record.id);
  expect(fs.existsSync(file)).toBe(false);
  const second = connect(ctx, codex, opts);
  fs.appendFileSync(file, '\n# my own note\n');
  disconnect(ctx, second.record.id);
  expect(fs.readFileSync(file, 'utf8')).toContain('# my own note');
});

it('a link whose target does not exist yet is not taken for a missing file', () => {
  const link = path.join(root, 'link');
  fs.symlinkSync(path.join(root, 'elsewhere'), link, 'junction');
  expect(() => landsAt(link)).toThrow();
  expect(landsAt(path.join(root, 'new', 'file.json'))).toBe(path.join(root, 'new', 'file.json'));
});
