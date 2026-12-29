import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Call, readClaude, readCodex, readUsage, sumBy } from '../src/index';

let home: string;
let next = 0;
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-usage-')); next = 0; });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const time = (seconds: number) => new Date(Date.UTC(2026, 11, 1) + seconds * 1000).toISOString();
function write(file: string, records: unknown[]): string {
  const at = path.join(home, file);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  const text = records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
  fs.writeFileSync(at, at.endsWith('.zst') ? zlib.zstdCompressSync(text) : text);
  return at;
}

interface Said { id?: string; request?: string | null; session?: string; at?: number; side?: boolean; usage?: object; parent?: string; uuid?: string; output?: number; model?: string }
const said = ({ id = 'm1', request = 'r1', session = 's1', at = 0, side = false, usage, parent, uuid = `u${++next}`, output = 5, model = 'big' }: Said = {}) => ({
  type: 'assistant', uuid, parentUuid: parent ?? null, sessionId: session, isSidechain: side, timestamp: time(at), cwd: '/work', ...(request ? { requestId: request } : {}),
  message: { id, model, usage: usage ?? { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: output } },
});
const claude = () => readClaude([path.join(home, 'projects')]);
const outputs = (calls: Call[]) => calls.map((c) => c.output).sort((a, b) => a - b);

describe('calls in the logs of Claude Code', () => {
  it.each<[string, Said[], number[]]>([
    ['one line for each block: the fullest count', [{ output: 5 }, { output: 5 }, { output: 420 }], [420]],
    ['two requests with the same message, one of a helper', [{ output: 7 }, { request: 'r2', side: true, output: 9 }], [7]],
    ['two requests with the same message, none of a helper', [{ output: 7 }, { request: 'r2', output: 9 }], [7, 9]],
    ['the same call in a session that was resumed under another name', [{ output: 7 }, { session: 's2', output: 7 }], [7]],
    ['no request, the same time', [{ request: null, output: 7 }, { request: null, output: 9 }], [9]],
    ['no request, another time and no link', [{ request: null, output: 7 }, { request: null, at: 5, output: 9 }], [7, 9]],
    ['no request, another session', [{ request: null, output: 7 }, { request: null, session: 's2', output: 7 }], [7, 7]],
  ])('%s', async (_, lines, expected) => {
    write('projects/work/s1.jsonl', lines.map(said));
    expect(outputs((await claude()).calls)).toEqual(expected);
  });

  it('follows the links when there is no request, until a new message of the person', async () => {
    const blocks = (between: object) => [said({ request: null, uuid: 'a', output: 7 }), { type: 'user', uuid: 'b', parentUuid: 'a', message: { role: 'user', ...between } }, said({ request: null, uuid: 'c', parent: 'b', at: 4, output: 9 })];
    const file = write('projects/work/s1.jsonl', blocks({ content: [{ type: 'tool_result', tool_use_id: 't' }] }));
    expect(outputs((await claude()).calls)).toEqual([9]);
    write('projects/work/s1.jsonl', blocks({ content: 'and now?' }));
    expect(outputs((await claude()).calls)).toEqual([7, 9]);
    expect(file).toContain('s1');
  });

  it('counts what an advisor used, and not the copy after a compaction', async () => {
    const part = { type: 'advisor_message', model: 'wise', input_tokens: 823, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1612 };
    const zeros = { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 };
    write('projects/work/s1.jsonl', [
      said({ usage: { input_tokens: 1760, cache_read_input_tokens: 412, cache_creation_input_tokens: 0, output_tokens: 531, iterations: [{ type: 'message', output_tokens: 89 }, part, { ...part, input_tokens: -1 }] } }),
      said({ id: 'm2', request: 'r2', usage: { ...zeros, iterations: [part] } }),
      said({ id: 'm3', request: 'r3', model: '<synthetic>' }),
    ]);
    const { calls, warnings } = await claude();
    expect(calls.map((c) => [c.model, c.input, c.cacheRead, c.output, c.helper])).toEqual([['big', 1760, 412, 531, false], ['wise', 823, 0, 1612, true]]);
    expect(warnings).toEqual([expect.stringMatching(/an advisor call was left out: -1 is not/)]);
  });

  it('takes the total of what was written to the cache, and its split only to tell how long it stays', async () => {
    const written = (total: number | undefined, split?: [number, number]) => ({ input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: total, ...(split ? { cache_creation: { ephemeral_5m_input_tokens: split[0], ephemeral_1h_input_tokens: split[1] } } : {}) });
    write('projects/work/s1.jsonl', [written(100, [60, 60]), written(undefined, [30, 20]), written(80)].map((usage, at) => said({ id: `m${at}`, request: `r${at}`, usage })));
    expect((await claude()).calls.map((c) => [c.cacheWrite, c.longWrite])).toEqual([[100, 60], [50, 20], [80, null]]);
  });

  it('counts damaged lines instead of failing, and names the session of a helper by its folder', async () => {
    const { sessionId: _, ...nameless } = said({ side: true });
    write('projects/work/s9/subagents/agent-1.jsonl', [nameless, '{"usage": broken', said({ id: 'm2', request: 'r2', usage: { input_tokens: 1.5 } })]);
    const { calls, skippedLines, files } = await claude();
    expect([calls.map((c) => c.session), skippedLines, files]).toEqual([['s9'], 2, 1]);
  });
});

const usage = (input: number, cached = 0, output = 0) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output });
const step = (at: number, input: number, cached = 0, output = 0) => ({ timestamp: time(at), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage(input, cached, output) } } });
const meta = (id: string, more = {}) => ({ timestamp: time(0), type: 'session_meta', payload: { id, cwd: '/work', timestamp: time(0), ...more } });
const turn = { timestamp: time(0), type: 'turn_context', payload: { model: 'codex-large' } };
const codex = async () => readCodex([home]);

describe('calls in the logs of Codex', () => {
  it('takes the difference of running totals, skips repeats, and starts again after a reset', async () => {
    write('sessions/2026/12/01/rollout-a.jsonl', [meta('a'), turn, step(1, 100), step(2, 100), step(3, 1250, 900, 40), step(4, 40), { type: 'event_msg', payload: { type: 'token_count', info: null } }]);
    expect((await codex()).calls.map((c) => [c.input, c.cacheRead, c.output, c.model])).toEqual([[100, 0, 0, 'codex-large'], [250, 900, 40, 'codex-large'], [40, 0, 0, 'codex-large']]);
  });

  it('counts what a forked session copied from its parent only once', async () => {
    const parent = [step(1, 100), step(2, 250), step(3, 400)];
    write('sessions/rollout-1.jsonl', [meta('child', { forked_from_id: 'parent', timestamp: time(10) }), ...parent, step(11, 700)]);
    write('sessions/rollout-2.jsonl', [meta('parent'), ...parent, step(12, 700)]);
    expect((await codex()).calls.map((c) => [c.session, c.input])).toEqual([['child', 300], ['parent', 100], ['parent', 150], ['parent', 150], ['parent', 300]]);
    fs.rmSync(path.join(home, 'sessions', 'rollout-2.jsonl'));
    const alone = await codex();
    expect([alone.calls.length, alone.warnings]).toEqual([4, [expect.stringMatching(/forked from is missing/)]]);
  });

  it('counts equal sessions both, and one session in two folders or two forms once', async () => {
    write('sessions/rollout-1.jsonl', [meta('a'), step(1, 100)]);
    write('sessions/rollout-1.jsonl.zst', [meta('a'), step(1, 999)]);
    write('sessions/rollout-2.jsonl.zst', [meta('b', { source: { subagent: 'review' } }), step(1, 100)]);
    write('archived_sessions/rollout-1.jsonl', [meta('a'), step(1, 100), step(2, 200)]);
    expect((await codex()).calls.map((c) => [c.session, c.input, c.helper])).toEqual([['a', 100, false], ['b', 100, true]]);
  });

  it('says which file could not be read', async () => {
    fs.mkdirSync(path.join(home, 'sessions'));
    fs.writeFileSync(path.join(home, 'sessions', 'rollout-1.jsonl.zst'), 'not compressed');
    expect(await codex()).toMatchObject({ calls: [], warnings: [expect.stringMatching(/rollout-1.*could not be read/)] });
  });
});

function numbers(seed: number) {
  let state = seed;
  return (most: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * most);
  };
}

describe('200 invented sessions with resumes, forks, helpers and compactions', () => {
  function invented() {
    const pick = numbers(7);
    const truth = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unpriced: 0 };
    let cost = 0;
    const all: ReturnType<typeof said>[] = [];
    for (let s = 0; s < 200; s++) {
      const mine: ReturnType<typeof said>[] = [];
      for (let c = 0; c < 3 + pick(20); c++) {
        const full = { input_tokens: 1 + pick(500), cache_read_input_tokens: pick(180_000), cache_creation_input_tokens: pick(4000), output_tokens: 20 + pick(900) };
        const model = ['claude-haiku-5-5', 'claude-opus-5-6', 'big'][c % 3]!;
        const isLong = full.input_tokens + full.cache_read_input_tokens + full.cache_creation_input_tokens > 100_000;
        const each = { 'claude-haiku-5-5': isLong ? [0.5, 0.05, 0.625, 2.5] : [0.1, 0.01, 0.125, 0.5], 'claude-opus-5-6': [4, 0.2, 5, 20] }[model];
        if (each) cost += (full.input_tokens * each[0]! + full.cache_read_input_tokens * each[1]! + full.cache_creation_input_tokens * each[2]! + full.output_tokens * each[3]!) / 1_000_000;
        else truth.unpriced++;
        const from = { id: `m-${s}-${c}`, request: `r-${s}-${c}`, session: `s${s}`, at: s * 1000 + c * 10, side: pick(5) === 0, model };
        truth.calls++;
        truth.input += full.input_tokens; truth.cacheRead += full.cache_read_input_tokens; truth.cacheWrite += full.cache_creation_input_tokens; truth.output += full.output_tokens;
        const blocks = 1 + pick(4);
        for (let b = 1; b <= blocks; b++) mine.push(said({ ...from, usage: b === blocks ? full : { ...full, output_tokens: 1 + pick(19) } }));
        if (pick(12) === 0) mine.push(said({ ...from, id: `z-${s}-${c}`, request: `z-${s}-${c}`, usage: { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 } }));
      }
      all.push(...mine);
      const copied = pick(3) === 0 ? mine.slice(0, pick(mine.length)).map((r) => ({ ...r, sessionId: `s${s}-again` })) : [];
      write(`projects/work/s${s}.jsonl`, mine.filter((r) => !r.isSidechain));
      write(`projects/work/s${s}/subagents/agent.jsonl`, mine.filter((r) => r.isSidechain));
      if (copied.length) write(`projects/work/s${s}-again.jsonl`, copied);
      all.push(...copied);
    }
    return { truth, cost, all };
  }

  it('loses no call and counts none twice, unlike a plain sum', async () => {
    const { truth, cost, all } = invented();
    const { calls } = await claude();
    const [sum] = sumBy(calls, 'host');
    expect({ calls: calls.length, input: sum!.input, cacheRead: sum!.cacheRead, cacheWrite: sum!.cacheWrite, output: sum!.output, unpriced: sum!.unpriced }).toEqual(truth);
    expect(sum!.cost).toBeCloseTo(cost, 4);
    expect(all.reduce((total, r: any) => total + r.message.usage.cache_read_input_tokens, 0) / truth.cacheRead).toBeGreaterThan(1.5);
  });
});

it('reads the folders that the settings name, and adds up by day, model and session', async () => {
  write('one/projects/work/s1.jsonl', [said(), said({ id: 'm2', request: 'r2', at: 90_000, side: true, model: 'small' })]);
  write('two/sessions/rollout-1.jsonl', [meta('a'), step(1, 100)]);
  const env = { CLAUDE_CONFIG_DIR: `${path.join(home, 'one')}, ${path.join(home, 'one')}`, CODEX_HOME: path.join(home, 'two') };
  const { calls, files } = await readUsage(env, home);
  expect([calls.length, files]).toEqual([3, 2]);
  expect(sumBy(calls, 'day').map((s) => [s.name, s.total])).toEqual([['2026-12-02', 115], ['2026-12-01', 215]]);
  expect(sumBy(calls, 'model').map((s) => s.name).sort()).toEqual(['big', 'small', 'unknown']);
  expect(sumBy(calls, 'session')[0]).toMatchObject({ name: 'claude-code s1', calls: 2, byHelpers: 115 });
  expect(await readUsage({}, path.join(home, 'nowhere'))).toEqual({ calls: [], files: 0, skippedLines: 0, warnings: [] });
});
