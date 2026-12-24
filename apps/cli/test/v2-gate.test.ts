import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KINDS, countKinds, everyMessage } from '../../../scripts/v2-gate/messages.mjs';
import { simpleTasksUnharmed, slowest } from '../../../scripts/v2-gate/simple.mjs';

const SHA = crypto.createHash('sha256').update('package').digest('hex');
const AGENTS = ['codex', 'opencode', 'opencode2', 'gemini-cli', 'qwen-code', 'kimi-code', 'kilo-code', 'pi'];
type Message = { id: string; kind: string; ok: boolean; why?: string | null };
let folder: string;
let rounds: { agent: string; package: string; kinds: Record<string, number[]> }[];

const round = (agent: string): Message[] => Array.from({ length: 210 }, (_, i) => ({ id: `m${i}`, kind: KINDS.filter((k) => agent !== 'pi' || k !== 'helper')[i % (agent === 'pi' ? 6 : 7)], ok: true, why: null }));
function keep(agent: string, messages: Message[], package_ = SHA) {
  fs.writeFileSync(path.join(folder, `${agent}.jsonl`), [{ agent, package: package_ }, ...messages].map((line) => JSON.stringify(line)).join('\n'));
  rounds.push({ agent, package: package_, kinds: countKinds(messages) as Record<string, number[]> });
}
const failing = (agent: string, count: number, why = 'the context was missing') => round(agent).map((m, i) => (i < count ? { ...m, ok: false, why } : m));
const gate = () => everyMessage(folder, SHA, rounds);

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-gate-'));
  rounds = [];
  for (const agent of AGENTS) keep(agent, round(agent));
  for (const agent of ['claude-code', 'antigravity']) keep(agent, [{ id: '1', kind: 'by-hand', ok: true }]);
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('the gate for every message', () => {
  it('passes when every agent has what is asked of it', () => {
    expect(gate()).toEqual({ ok: true, detail: '' });
  });

  it.each(['codex', 'opencode', 'opencode2'])('needs every message in %s', (agent) => {
    keep(agent, failing(agent, 1));
    expect(gate()).toEqual({ ok: false, detail: `${agent}: 209 of 210 passed, all are needed` });
  });

  it.each(['gemini-cli', 'qwen-code', 'kimi-code', 'kilo-code', 'pi'])('takes the result of %s as it is, when each kind works at all', (agent) => {
    keep(agent, failing(agent, 30));
    expect(gate().ok).toBe(true);
    keep(agent, round(agent).map((m) => (m.kind === 'resumed' ? { ...m, ok: false } : m)));
    expect(gate().detail).toBe(`${agent}: never worked: resumed`);
  });

  it('fails when an agent stops because Synaptome failed', () => {
    keep('kimi-code', round('kimi-code').map((m, i) => (m.kind === 'missing' && i < 7 ? { ...m, ok: false, why: 'the agent ended with 1' } : m)));
    expect(gate().detail).toBe('kimi-code: the agent did not go on 1 times when Synaptome failed');
  });

  it('refuses evidence that is missing, short, repeated, or from another package', () => {
    fs.rmSync(path.join(folder, 'codex.jsonl'));
    keep('opencode', round('opencode').slice(0, 199));
    keep('pi', round('pi').map((m) => ({ ...m, id: 'same' })));
    keep('qwen-code', round('qwen-code'), 'another');
    expect(gate().detail.split('\n')).toEqual([
      'codex: no round was recorded',
      'opencode: only 199 messages, 200 are needed',
      'qwen-code: the round belongs to another agent or package',
      'pi: a message is counted twice',
    ]);
  });

  it('fails when the document says other numbers than the messages', () => {
    rounds.find((r) => r.agent === 'gemini-cli')!.kinds.new[0]--;
    expect(gate().detail).toBe('gemini-cli: docs/evidence/host-messages.json does not say the same numbers');
  });

  it('waits for the check by hand of the agents that no script starts', () => {
    fs.rmSync(path.join(folder, 'claude-code.jsonl'));
    keep('antigravity', [{ id: '1', kind: 'by-hand', ok: false }]);
    expect(gate().detail).toBe('claude-code: no round was recorded\nantigravity: the check by hand did not pass');
  });
});

describe('the gate for simple tasks', () => {
  type Call = { task: string; round: number; host: string; ms: number; line: string | null; added: string };
  const TASKS = ['typo', 'port'];
  const calls = (change: (call: Call, index: number) => Partial<Call> = () => ({})): Call[] =>
    Array.from({ length: 10 }, (_, round) => TASKS.flatMap((task) => ['codex', 'claude-code'].map((host) => ({ task, round, host, ms: 150, line: 'Synaptome: no skill needed', added: '' })))).flat().map((call, i) => ({ ...call, ...change(call, i) }));
  const store = (environment: string, rows: Call[], about = {}) =>
    fs.writeFileSync(path.join(folder, `${environment}.jsonl`), [{ package: SHA, environment, skills: environment === 'clean' ? 0 : 200, ...about }, ...rows].map((row) => JSON.stringify(row)).join('\n'));
  const check = () => simpleTasksUnharmed(folder, SHA, TASKS);
  beforeEach(() => {
    store('clean', calls());
    store('crowded', calls());
  });

  it('passes when every task was shown, nothing was added and the hook was fast, also when five of a hundred calls were slow', () => {
    store('crowded', calls((_, i) => (i < 2 ? { ms: 900 } : { ms: 200 })));
    expect(check()).toEqual({ ok: true, detail: '' });
    store('crowded', calls((_, i) => (i < 3 ? { ms: 900 } : {})));
    expect(check()).toEqual({ ok: false, detail: 'crowded: 95 of 100 calls took up to 900 ms, 200 are allowed' });
  });

  it('fails for a task that was hidden once, and for one that got something once', () => {
    store('clean', calls((c) => (c.task === 'port' && c.round === 3 ? { line: null } : {})));
    store('crowded', calls((c) => (c.task === 'typo' && c.round === 9 ? { added: '{}' } : {})));
    expect(check().detail.split('\n')).toEqual(['clean: not shown to the person: port', 'crowded: something was added to the context: typo']);
  });

  it('refuses a measurement that is missing, short, from another package or in the wrong environment', () => {
    fs.rmSync(path.join(folder, 'clean.jsonl'));
    store('crowded', calls(), { package: 'another' });
    expect(check().detail.split('\n')).toEqual(['clean: nothing was measured', 'crowded: the measurement belongs to another environment or package']);
    store('clean', calls(), { skills: 3 });
    store('crowded', calls().filter((c) => !(c.task === 'port' && c.host === 'codex' && c.round === 0)), { skills: 199 });
    expect(check().detail.split('\n')).toEqual(['clean: 3 skills are not a clean environment', 'crowded: 199 skills are not a crowded environment; fewer than 10 rounds of: port']);
    store('clean', calls().map((c) => ({ ...c, round: 0 })), {});
    store('crowded', calls((_, i) => (i ? {} : { ms: null as never })));
    expect(check().detail.split('\n')).toEqual(['clean: fewer than 10 rounds of: typo, port', 'crowded: a call has no time']);
    store('clean', []);
    expect(check().ok).toBe(false);
  });

  it('takes the time that a given share of the calls did not exceed', () => {
    expect([0.05, 0.5, 0.95, 1].map((share) => slowest(Array.from({ length: 20 }, (_, i) => 20 - i), share))).toEqual([1, 10, 19, 20]);
  });
});
