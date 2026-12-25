import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'synaptome.mjs');
let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-usage-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function usage(...args: string[]) {
  const { CLAUDE_CONFIG_DIR: _, CODEX_HOME: __, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, '--home', path.join(home, 'data'), ...args], { encoding: 'utf8', env: { ...env, SYNAPTOME_HOST_HOME: home } });
  return { status, stdout, stderr };
}
function log(...lines: string[]) {
  const folder = path.join(home, '.claude', 'projects', 'work');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 's1.jsonl'), lines.join('\n'));
}
const call = (id: string, daysAgo: number, output: number) => JSON.stringify({
  type: 'assistant', uuid: `${id}-${output}`, requestId: id, sessionId: 's1', cwd: '/work', timestamp: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  message: { id, model: 'big', content: [{ type: 'text', text: 'private words' }], usage: { input_tokens: 1000, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 0, output_tokens: output } },
});

it('shows what was used in the last days, and never a word of a session', () => {
  log(call('a', 1, 5), call('a', 1, 300), call('b', 30, 7), '{"usage": damaged');
  const shown = usage('usage', '--by', 'model');
  expect(shown.status).toBe(0);
  expect(shown.stdout).toMatch(/big\s+1\s+1,000\s+20,000\s+0\s+300\s+21,300\s+0/);
  expect(shown.stdout).toContain('1 damaged line(s) were left out');
  expect(shown.stdout).not.toContain('private words');
  expect(JSON.parse(usage('--json', 'usage', '--days', '60', '--by', 'session').stdout)).toMatchObject({ known: true, skippedLines: 1, sums: [{ name: 'claude-code s1', calls: 2, total: 42_307 }] });
  expect(fs.existsSync(path.join(home, 'data'))).toBe(false);
});

it('says that it does not know instead of showing zero, and explains a wrong option', () => {
  const none = usage('usage');
  expect([none.status, none.stdout]).toEqual([expect.any(Number), expect.stringMatching(/not known/)]);
  expect(none.status).not.toBe(0);
  log(call('b', 30, 7));
  expect(usage('usage').stdout).toContain('No call to a model in the last 7 day(s).');
  expect(usage('usage', '--by', 'moon').stderr).toMatch(/--by.*day/s);
  expect(usage('usage', '--days', '-3').stderr).toMatch(/--days/);
});
