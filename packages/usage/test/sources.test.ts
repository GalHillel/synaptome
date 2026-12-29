import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT, PERSON, PROGRAM, type Sources, START, SUMMARY, shareOut, sourcesOfClaude } from '../src/sources';

let home: string;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-sources-')); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function write(file: string, records: unknown[]): void {
  const at = path.join(home, file);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n');
}
const time = (minute: number) => new Date(Date.UTC(2026, 11, 1) + minute * 60_000).toISOString();
const person = (content: unknown, more = {}) => ({ type: 'user', message: { role: 'user', content }, ...more });
const result = (id: string, content: unknown) => ({ type: 'tool_result', tool_use_id: id, content });
const uses = (id: string, name: string, input = {}) => ({ type: 'tool_use', id, name, input });
const answer = (id: string, context: number, output: number, content: unknown[] = [{ type: 'text', text: 'ok' }], minute = 0) => ({
  type: 'assistant', uuid: id, timestamp: time(minute), message: { id, content, usage: { input_tokens: 1, cache_read_input_tokens: context - 1, cache_creation_input_tokens: 0, output_tokens: output } },
});
const read = (since?: string) => sourcesOfClaude([home], since);
const carried = ({ sources }: Sources) => Object.fromEntries(sources.map((s) => [s.name, s.carried]));
const total = ({ sources }: Sources) => sources.reduce((sum, s) => sum + s.carried, 0);

describe('who caused the context of a session', () => {
  it('charges a result to its tool with every later call, until the conversation is cut', async () => {
    write('work/s1.jsonl', [
      person('x'.repeat(100)), answer('a', 10_030, 50, [uses('t1', 'Bash')]),
      person([result('t1', 'y'.repeat(4000))]), answer('b', 11_080, 20, [uses('t2', 'Read')]),
      person([result('t2', 'z'.repeat(400))]), answer('c', 11_200, 10),
      { type: 'system', subtype: 'compact_boundary' }, person('s'.repeat(500), { isCompactSummary: true }), answer('d', 10_150, 10),
    ]);
    const found = await read();
    expect(total(found)).toBe(10_030 + 11_080 + 11_200 + 10_150);
    expect(carried(found)).toEqual({ [START]: 40_020, Bash: 2000, [PERSON]: 75, [SUMMARY]: 145, Read: 100, [AGENT]: 120 });
  });

  it('shares a step between several results by their length, and knows helpers, images and unknown tools', async () => {
    write('work/s1.jsonl', [
      person('go'), answer('a', 5000, 0, [uses('t1', 'Bash'), uses('t2', 'Grep')]),
      person([result('t1', 'y'.repeat(300)), result('t2', [{ type: 'text', text: 'z'.repeat(100) }]), result('t9', 'w'.repeat(100))]), answer('b', 5500, 0),
      person([result('t2', [{ type: 'image', source: { data: 'q'.repeat(90_000) } }]), { type: 'text', text: 'v'.repeat(6000) }]), answer('c', 7500, 0),
    ]);
    write('work/s1/subagents/agent-1.jsonl', [person('look', { isSidechain: true }), { ...answer('h', 900, 5), isSidechain: true }]);
    const { sources, calls, files } = await read();
    const by = Object.fromEntries(sources.map((s) => [s.name, s]));
    expect([by.Bash!.added, by.Grep!.added, by['unknown tool']!.added]).toEqual([300, 1100, 100]);
    expect([calls, files]).toEqual([4, 2]);
  });

  it('counts a call once when a session was resumed in another file, and only from the day that was asked for', async () => {
    const lines = [person('go'), answer('a', 5000, 10, undefined, 0), person('more'), answer('b', 5020, 10, undefined, 100)];
    write('work/s1.jsonl', lines);
    write('work/s2.jsonl', [...lines, person('again'), answer('c', 5040, 10, undefined, 200)]);
    expect(total(await read())).toBe(15_060);
    const late = await read(time(150));
    expect([late.calls, total(late)]).toEqual([1, 5040]);
  });

  it('counts damaged lines, and never fails on a strange record', async () => {
    write('work/s1.jsonl', ['{"type": broken', 'null', person(null), person([null, { type: 'other' }]), answer('a', 100, 1), { ...answer('b', 100, 1), message: { id: 'b', usage: { input_tokens: -1 } } }]);
    const found = await read();
    expect([found.calls, found.skippedLines]).toEqual([1, 3]);
  });
});

it('shares whole tokens out without losing one', () => {
  expect(shareOut(10, [1, 1, 1]).reduce((a, b) => a + b)).toBe(10);
  expect(shareOut(7, [0, 5, 0])).toEqual([0, 7, 0]);
  expect(shareOut(7, [])).toEqual([]);
});

function numbers(seed: number) {
  let state = seed;
  return (most: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * most);
  };
}

describe('200 invented sessions with a known truth', () => {
  const TOOLS = ['Bash', 'Read', 'Grep', 'Edit', 'WebFetch', 'mcp__db__query'];
  const LETTERS = [['a', 0.25], ['ש', 0.5], ['的', 1.0], ['{', 0.4]] as const;

  function invented(folder: string, seed: number): Map<string, number> {
    const pick = numbers(seed);
    const truth = new Map<string, number>();
    const held = new Map<string, number>();
    const add = (name: string, tokens: number) => held.set(name, (held.get(name) ?? 0) + tokens);
    const text = (length: number) => {
      const [letter, rate] = LETTERS[pick(10) < 6 ? 0 : pick(4)]!;
      return { text: letter.repeat(length), tokens: Math.round(length * rate * (0.8 + pick(40) / 100)) };
    };
    const favourite = TOOLS[pick(TOOLS.length)]!;
    const start = 6000 + pick(30_000);
    const lines: unknown[] = [];
    add(START, start);
    const first = text(40 + pick(3000));
    add(PERSON, first.tokens);
    lines.push(person(first.text));
    const calls = 4 + pick(60);
    let results: unknown[] = [];
    for (let c = 0; c < calls; c++) {
      if (results.length) lines.push(person(results));
      results = [];
      const context = [...held.values()].reduce((a, b) => a + b, 0);
      for (const [name, tokens] of held) truth.set(name, (truth.get(name) ?? 0) + tokens);
      const said = text(20 + pick(1500));
      const hidden = pick(3) === 0 ? pick(1500) : 0;
      const used = Array.from({ length: 1 + (pick(4) === 0 ? 1 + pick(3) : 0) }, (_, i) => ({ id: `t-${seed}-${c}-${i}`, name: pick(2) ? favourite : TOOLS[pick(TOOLS.length)]! }));
      lines.push(answer(`m-${seed}-${c}`, context, said.tokens + hidden, [{ type: 'text', text: said.text }, ...used.map(({ id, name }) => uses(id, name))]));
      add(AGENT, said.tokens);
      for (const { id, name } of used) {
        const back = text(pick(5) === 0 ? 4000 + pick(30_000) : 50 + pick(2500));
        add(name, back.tokens);
        results.push(result(id, back.text));
      }
      if (context > 90_000) {
        const summary = text(2000 + pick(6000));
        held.clear();
        add(START, start);
        add(SUMMARY, summary.tokens);
        lines.push(person(results), { type: 'system', subtype: 'compact_boundary' }, person(summary.text, { isCompactSummary: true }));
        results = [];
      }
    }
    write(`${folder}/s.jsonl`, lines);
    return truth;
  }

  it('finds the main source in 9 of 10, and gives a source to every token', async () => {
    let right = 0;
    let off = 0;
    let all = 0;
    let named = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const truth = invented(`n${seed}`, seed);
      const found = await sourcesOfClaude([path.join(home, `n${seed}`)]);
      const sum = [...truth.values()].reduce((a, b) => a + b, 0);
      expect(total(found)).toBe(sum);
      const main = (list: [string, number][]) => list.filter(([name]) => name !== START).sort((a, b) => b[1] - a[1])[0]![0];
      right += Number(main([...truth]) === main(found.sources.map((s) => [s.name, s.carried])));
      const mine = carried(found);
      off += [...new Set([...truth.keys(), ...Object.keys(mine)])].reduce((a, name) => a + Math.abs((truth.get(name) ?? 0) - (mine[name] ?? 0)), 0) / 2;
      named += sum - (mine[PROGRAM] ?? 0);
      all += sum;
    }
    expect(right).toBeGreaterThanOrEqual(180);
    expect(named / all).toBeGreaterThanOrEqual(0.8);
    expect(off / all).toBeLessThan(0.05);
  });
});
