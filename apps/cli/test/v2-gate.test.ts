import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KINDS, countKinds, everyMessage } from '../../../scripts/v2-gate/messages.mjs';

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
