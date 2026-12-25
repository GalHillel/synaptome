import { beforeEach, describe, expect, it } from 'vitest';
import { shortenHistory } from '../plugin/history.js';

interface Part { type: string; text?: string; tool?: string; callID?: string; state?: { status: string; input: object; output: string; time?: object } }
interface Message { info: { role: string; sessionID: string }; parts: Part[] }

let session = 0;
let calls = 0;
beforeEach(() => { session++; });

const LEFT_OUT = /^a{300}\n\[Synaptome left out (\d+) characters here that you saw earlier in this session\. (.+) if you need them\.\]\na{300}$/;
const long = (n: number) => 'a'.repeat(n);
const message = (role: string, ...parts: Part[]): Message => ({ info: { role, sessionID: `s${session}` }, parts });
const called = (tool: string, input: object, output: string, more = {}): Part => ({ type: 'tool', tool, callID: `c${++calls}`, state: { status: 'completed', input, output, ...more } });
const read = (filePath: string, output: string) => called('read', { filePath }, output);
const answers = (n: number) => Array.from({ length: n }, () => message('assistant', { type: 'text', text: 'ok' }));

function sent(...messages: Message[]) {
  const all = structuredClone([message('user', { type: 'text', text: 'Do it' }), ...messages]);
  shortenHistory(all);
  return all.flatMap((m) => m.parts).filter((p) => p.type === 'tool').map((p) => p.state!.output);
}
const after = (part: Part, turns: number) => sent(message('assistant', part), ...answers(turns))[0]!;

describe('a long result that the model has seen', () => {
  it('keeps its two ends after two more turns and says how to get the rest', () => {
    const log = read('/work/server.log', long(10_000));
    expect(after(log, 1)).toHaveLength(10_000);
    const [, left, how] = LEFT_OUT.exec(after(log, 2))!;
    expect([left, how]).toEqual(['9400', 'Read that part of the file again']);
    expect(LEFT_OUT.exec(after(called('bash', { command: 'cat x' }, long(10_000)), 2))![2]).toBe('Run the call again');
  });

  it.each([
    ['is short', called('bash', { command: 'ls' }, long(2900)), 9],
    ['is code that may be edited', read('/work/src/plan.ts', long(11_000)), 9],
    ['is long code, before four turns', read('/work/src/plan.ts', long(20_000)), 3],
    ['is the text of a skill', called('skill', { name: 'x' }, long(9000)), 9],
    ['is the answer of another agent', called('task', { prompt: 'x' }, long(9000)), 9],
    ['holds a message of Synaptome', called('bash', { command: 'x' }, `${long(9000)}[Synaptome ran the check]`), 9],
    ['was already removed by the agent', called('bash', { command: 'x' }, long(9000), { time: { start: 1, end: 2, compacted: 3 } }), 9],
    ['is no finished call', { type: 'tool', tool: 'bash', callID: 'r', state: { status: 'error', input: {}, output: long(9000) } }, 9],
  ])('stays whole when it %s', (_, part, turns) => {
    expect(after(part, turns)).toBe(part.state!.output);
  });

  it('is cut for very long code after four turns', () => {
    expect(after(read('/work/src/plan.ts', long(20_000)), 4)).toMatch(LEFT_OUT);
  });

  it('stays whole while writing the cache again would cost more than it saves', () => {
    const big = message('assistant', { type: 'text', text: long(9000) });
    expect(sent(message('assistant', read('a.log', long(5000))), big, ...answers(2))[0]).toHaveLength(5000);
    expect(sent(message('assistant', read('a.log', long(5000))), ...answers(2))[0]).toMatch(LEFT_OUT);
  });

  it('stays cut in the same way for the rest of the session', () => {
    const first = message('assistant', read('a.log', long(5000)));
    const short = sent(first, ...answers(2))[0];
    expect(sent(first, ...answers(2), message('user', { type: 'text', text: long(50_000) }), ...answers(1))[0]).toBe(short);
    session++;
    expect(sent(first, ...answers(2), message('user', { type: 'text', text: long(50_000) }), ...answers(1))[0]).toHaveLength(5000);
  });

  it('is cut at once when the same part of the file was read again', () => {
    const twice = [message('assistant', read('/work/a.ts', long(4000))), message('assistant', read('/work/a.ts', long(4000)))];
    expect(sent(...twice).map((text) => text.length < 4000)).toEqual([true, false]);
    const parts = [0, 200].map((offset) => message('assistant', called('read', { filePath: '/work/a.ts', offset }, long(4000))));
    expect(sent(...parts).map((text) => text.length)).toEqual([4000, 4000]);
  });
});

it('changes neither the call nor any other message, and takes an empty list', () => {
  const messages = [message('user', { type: 'text', text: long(9000) }), message('assistant', read('a.log', long(9000))), ...answers(2)];
  const before = structuredClone(messages);
  shortenHistory(messages);
  expect(messages[0]).toEqual(before[0]);
  expect(messages[1]!.parts[0]!.state).toEqual({ ...before[1]!.parts[0]!.state, output: expect.stringMatching(LEFT_OUT) });
  expect(() => shortenHistory([])).not.toThrow();
});

it('does not cut a sign in two', () => {
  const text = `${'a'.repeat(299)}😀${long(9000)}😀${'a'.repeat(299)}`;
  expect(after(called('bash', { command: 'x' }, text), 2).isWellFormed()).toBe(true);
});
