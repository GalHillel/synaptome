import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deviation, meter, modelServerCount } from '../../../scripts/proof/meter';
import { startMockModel } from '../../../scripts/proof/mock-model';
import { protocolOf, segments, usageOf } from '../../../scripts/proof/protocols';
import { startRecorder } from '../../../scripts/proof/recorder';

const words = async (text: string) => text.split(/\s+/).filter(Boolean).length;
let folder = '';
let open: { close(): Promise<void> }[] = [];
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-meter-')); });
afterEach(async () => {
  for (const x of open) await x.close();
  open = [];
  fs.rmSync(folder, { recursive: true, force: true });
});
async function both(answers = [{ text: 'an answer' }], deny: string[] = []) {
  const mock = await startMockModel({ answers });
  const recorder = await startRecorder({ target: `http://127.0.0.1:${mock.port}`, folder, deny });
  open = [recorder, mock];
  const post = (session: string, body: unknown, url = '/v1/chat/completions') => fetch(`http://127.0.0.1:${recorder.port}/s/${session}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const turns = () => fs.readFileSync(recorder.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { mock, post, turns };
}
const chat = (system: string, ...messages: object[]) => ({ model: 'm', messages: [{ role: 'system', content: system }, ...messages] });

describe('request parts by source', () => {
  it('separates fixed context, conversation and tool output in every protocol', () => {
    const expected = { fixed: 'rules here', conversation: 'the question', toolOutput: 'file text' };
    expect(segments('chat', chat('rules here', { role: 'user', content: 'the question' }, { role: 'tool', content: 'file text' }))).toEqual(expected);
    expect(segments('responses', { instructions: 'rules here', input: [{ role: 'user', content: [{ type: 'input_text', text: 'the question' }] }, { type: 'function_call_output', output: 'file text' }] })).toEqual(expected);
    expect(segments('messages', { system: [{ type: 'text', text: 'rules here' }], messages: [{ role: 'user', content: 'the question' }, { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: 'file text' }] }] }] })).toEqual(expected);
    expect(segments('gemini', { systemInstruction: { parts: [{ text: 'rules here' }] }, contents: [{ parts: [{ text: 'the question' }] }, { parts: [{ functionResponse: { response: 'file text' } }] }] })).toEqual({ ...expected, toolOutput: '"file text"' });
    expect(segments('chat', { tools: [{ name: 't' }], messages: [] }).fixed).toBe('[{"name":"t"}]');
  });

  it('reads the reported use with the cache as part of the input', () => {
    expect(usageOf('chat', '{"usage":{"prompt_tokens":10,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":4}}}')).toEqual({ input: 10, cacheRead: 4, cacheWrite: 0, output: 2 });
    expect(usageOf('messages', 'event: message_start\ndata: {"message":{"usage":{"input_tokens":3,"cache_read_input_tokens":5,"cache_creation_input_tokens":2,"output_tokens":0}}}\n\ndata: {"usage":{"output_tokens":7}}\n')).toEqual({ input: 10, cacheRead: 5, cacheWrite: 2, output: 7 });
    expect(usageOf('responses', 'data: {"type":"response.completed","response":{"usage":{"input_tokens":9,"output_tokens":1,"input_tokens_details":{"cached_tokens":8}}}}')).toEqual({ input: 9, cacheRead: 8, cacheWrite: 0, output: 1 });
    expect(usageOf('gemini', '{"usageMetadata":{"promptTokenCount":6,"candidatesTokenCount":2,"thoughtsTokenCount":3}}')).toEqual({ input: 6, cacheRead: 0, cacheWrite: 0, output: 5 });
    expect(usageOf('chat', 'data: [DONE]')).toBeNull();
    expect(protocolOf('/v1/embeddings')).toBeNull();
  });
});

describe('recorder and meter', () => {
  it('gives every token of a session a source, and counts a subagent and a turn without a report', async () => {
    const { post, turns } = await both();
    await (await post('a', { ...chat('main rules', { role: 'user', content: 'do the work' }), stream: true })).text();
    await post('a', chat('other rules', { role: 'user', content: 'do a part' }, { role: 'tool', content: 'long tool output here' }));
    await post('a', 'not json');
    await post('b', chat('main rules', { role: 'user', content: 'another session' }));
    expect(turns().map((t) => [t.session, t.protocol, t.status])).toEqual([['a', 'chat', 200], ['a', 'chat', 200], ['a', 'chat', 400], ['b', 'chat', 200]]);
    const { sessions, turns: metered } = await meter(folder, words);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({ session: 'a', turns: 2, agents: 2, unmetered: 1, sources: { fixed: 4, conversation: 6, toolOutput: 4 } });
    for (const s of sessions) expect(Object.values(s.sources).reduce((x, y) => x + y, 0)).toBe(s.total);
    expect(metered.map((t) => t.agent)).toHaveLength(3);
  });

  it.each([
    ['a word that was named', 'about Kestrel-Hidden'],
    ['a named word written as escapes', '"\\u004bestrel-hidden"'],
    ['a key', `ghp_${'a'.repeat(36)}`],
    ['the home folder of a person', 'C:\\Users\\kestrel.person\\notes.txt'],
  ])('stops a request with %s before it leaves', async (_, text) => {
    const { mock, post, turns } = await both(undefined, ['kestrel-hidden']);
    const r = await post('a', text.startsWith('"') ? `{"messages":[${text}]}` : chat('s', { role: 'user', content: text }));
    expect(r.status).toBe(403);
    expect(mock.requests).toEqual([]);
    expect(turns()[0].blocked).toBeTruthy();
    expect(fs.readdirSync(folder)).toEqual(['turns.jsonl']);
    expect(fs.readFileSync(path.join(folder, 'turns.jsonl'), 'utf8').toLowerCase()).not.toContain('kestrel');
  });

  it('counts with the tokenizer of the model server and compares it with the reported input', async () => {
    const { mock, post } = await both();
    await post('a', chat('main rules', { role: 'user', content: 'do the work' }));
    const server = `http://127.0.0.1:${mock.port}`;
    const [session] = (await meter(folder, modelServerCount(server))).sessions;
    expect(session.sources).toMatchObject({ fixed: 3, conversation: 3 });
    expect(await deviation(folder, server)).toEqual({ checked: 1, worst: 0 });
    const record = JSON.parse(fs.readFileSync(path.join(folder, 'turns.jsonl'), 'utf8'));
    fs.writeFileSync(path.join(folder, 'turns.jsonl'), `${JSON.stringify({ ...record, use: { ...record.use, input: record.use.input * 2 } })}\n`);
    expect((await deviation(folder, server)).worst).toBeCloseTo(0.5, 1);
    await expect(modelServerCount(`${server}/elsewhere`)('text')).rejects.toThrow('could not count tokens: 404');
  });

  it('goes on after a restart without overwriting a request that was cut off', async () => {
    fs.writeFileSync(path.join(folder, '000007.body'), 'cut off');
    const { post, turns } = await both();
    await post('a', chat('s', { role: 'user', content: 'next' }));
    expect(turns()[0].n).toBe(8);
    expect(fs.readFileSync(path.join(folder, '000007.body'), 'utf8')).toBe('cut off');
  });

  it('says so when the model server cannot be reached', async () => {
    const recorder = await startRecorder({ target: 'http://127.0.0.1:1', folder });
    open = [recorder];
    const r = await fetch(`http://127.0.0.1:${recorder.port}/s/a/v1/chat/completions`, { method: 'POST', body: '{}' });
    expect(r.status).toBe(502);
    expect(JSON.parse(fs.readFileSync(recorder.log, 'utf8')).error).toBeTruthy();
    expect((await meter(folder, words)).sessions[0]).toMatchObject({ turns: 0, unmetered: 1, total: 0 });
  });
});
