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
  const { CLAUDE_CONFIG_DIR: _, CODEX_HOME: __, OPENCODE_DB: ___, XDG_DATA_HOME: ____, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [BIN, '--home', path.join(home, 'data'), ...args], { encoding: 'utf8', env: { ...env, SYNAPTOME_HOST_HOME: home } });
  return { status, stdout, stderr };
}
function log(...lines: string[]) {
  const folder = path.join(home, '.claude', 'projects', 'work');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 's1.jsonl'), lines.join('\n'));
}
const call = (id: string, daysAgo: number, output: number, model = 'big') => JSON.stringify({
  type: 'assistant', uuid: `${id}-${output}`, requestId: id, sessionId: 's1', cwd: '/work', timestamp: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  message: { id, model, content: [{ type: 'text', text: 'private words' }], usage: { input_tokens: 1000, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 0, output_tokens: output } },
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

it('shows the cost at the public prices with their date, and never takes an unknown price for zero', () => {
  log(call('a', 1, 1000, 'claude-opus-5-6'), call('b', 1, 1000, 'claude-opus-5-6'));
  const priced = usage('usage').stdout;
  expect(priced).toMatch(/\$0\.06\b/);
  expect(priced).toMatch(/public prices of \d{4}-\d{2}-\d{2}.*subscription/s);
  log(call('a', 1, 1000, 'claude-opus-5-6'), call('c', 1, 5));
  expect(usage('usage').stdout).toMatch(/at least \$0\.03\b[^]*no known price: big/);
  log(call('c', 1, 5));
  expect(usage('usage').stdout).toMatch(/\bunknown\b/);
  expect(usage('usage').stdout).not.toContain('$');
  expect(JSON.parse(usage('--json', 'usage').stdout)).toMatchObject({ sums: [{ cost: 0, unpriced: 1 }], prices: { asOf: expect.any(String), lists: expect.any(Array), unknown: ['big'] } });
});

it('shows which source was sent again and again, by the names of tools and without a word of a session', () => {
  const step = (id: string, context: number, name: string) => JSON.stringify({
    type: 'assistant', uuid: id, sessionId: 's1', timestamp: new Date(Date.now() - 3_600_000).toISOString(),
    message: { id, content: [{ type: 'tool_use', id: `t-${id}`, name, input: { command: 'private words' } }], usage: { input_tokens: context, output_tokens: 0 } },
  });
  const back = (id: string) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'private words'.repeat(100) }] } });
  log(step('a', 1000, 'Bash'), back('a'), step('b', 3000, 'Read'), back('b'), step('c', 3500, 'Read'));
  const seen = usage('usage', '--by', 'source');
  expect(seen.status).toBe(0);
  expect(seen.stdout).toMatch(/Bash\s+1\s+2,000\s+4,000\s+53\.3%/);
  expect(seen.stdout).toMatch(/Read\s+1\s+500\s+500\s+6\.7%/);
  expect(seen.stdout).toContain('Only Claude Code, 3 call(s).');
  expect(seen.stdout).not.toContain('private words');
  expect(JSON.parse(usage('--json', 'usage', '--by', 'source').stdout)).toMatchObject({ known: true, calls: 3, sources: [{ name: 'Bash', carried: 4000 }, { name: 'fixed start', carried: 3000 }, { name: 'Read', carried: 500 }] });
});

it('does not guess the sources when there is no log', () => {
  const none = usage('usage', '--by', 'source');
  expect([none.status !== 0, none.stdout]).toEqual([true, expect.stringMatching(/is not known/)]);
  log(call('b', 30, 7));
  expect(usage('usage', '--by', 'source').stdout).toContain('No call to a model of Claude Code in the last 7 day(s).');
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
