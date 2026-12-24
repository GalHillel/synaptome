import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deviation, meter, modelServerCount, modelServerLayout } from '../../../scripts/proof/meter';
import { startMockModel } from '../../../scripts/proof/mock-model';
import { protocolOf, segments, usageOf } from '../../../scripts/proof/protocols';
import { startRecorder } from '../../../scripts/proof/recorder';

const cutOff = (port: number, url: string) => new Promise<void>((resolve) => {
  const socket = net.connect(port, '127.0.0.1', () => {
    socket.write(`POST ${url} HTTP/1.1\r\nhost: x\r\ncontent-length: 1000\r\n\r\n{"model"`, () => setTimeout(() => socket.destroy(), 50));
  });
  socket.on('error', () => undefined);
  socket.on('close', () => setTimeout(resolve, 50));
});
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
    expect(usageOf('messages', 'data: {"message":{"usage":{"input_tokens":900,"output_tokens":1}}}\n\ndata: {"delta":{"text":"cut off"}}\n')).toBeNull();
    expect(usageOf('messages', '{"usage":{"input_tokens":900,"output_tokens":4}}')).toMatchObject({ input: 900, output: 4 });
    expect(protocolOf('/v1/embeddings')).toBeNull();
  });
});

describe('recorder and meter', () => {
  it('gives every token of a session a source, and counts a subagent and a request that was refused', async () => {
    const { post, turns } = await both();
    await (await post('a', { ...chat('main rules', { role: 'user', content: 'do the work' }), stream: true })).text();
    await post('a', chat('other rules', { role: 'user', content: 'do a part' }, { role: 'tool', content: 'long tool output here' }));
    await post('a', 'not json');
    await post('b', chat('main rules', { role: 'user', content: 'another session' }));
    expect(turns().map((t) => [t.session, t.protocol, t.status])).toEqual([['a', 'chat', 200], ['a', 'chat', 200], ['a', 'chat', 400], ['b', 'chat', 200]]);
    const { sessions, turns: metered } = await meter(folder, words);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({ session: 'a', turns: 2, agents: 2, unmetered: 0, refused: 1, sources: { fixed: 4, conversation: 6, toolOutput: 4 } });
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

  it('fails when no request could be compared', async () => {
    const { mock, post } = await both();
    const check = () => new Promise<{ code: number | null; err: string }>((resolve) => {
      const p = spawn(process.execPath, [path.join(import.meta.dirname, '../../../scripts/proof/meter.ts'), '--folder', folder, '--server', `http://127.0.0.1:${mock.port}`], { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => { err += d; });
      p.on('close', (code) => resolve({ code, err }));
    });
    await post('a', { model: 'm', messages: [{ role: 'user', content: 'do the work' }] }, '/v1/messages');
    expect(await check()).toMatchObject({ code: 1, err: expect.stringContaining('no request could be compared') });
    await post('a', chat('main rules', { role: 'user', content: 'do the work' }));
    expect((await check()).code).toBe(0);
  });

  it('goes on after a caller that leaves in the middle of a request', async () => {
    const { mock, post, turns } = await both();
    for (const port of [open[0], mock].map((x: any) => x.port)) await cutOff(port, '/s/a/v1/chat/completions');
    expect((await post('a', chat('main rules', { role: 'user', content: 'do the work' }))).status).toBe(200);
    expect(turns()).toHaveLength(1);
  });

  it('splits a chat request by the layout of the model, which may write tools shorter than they were sent', async () => {
    const server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const prompt = () => [...(body.tools ?? []).map((t: any) => t.function.name), ...body.messages.map((m: any) => `<${m.role}> ${m.content ?? ''}`)].join(' ');
      res.end(JSON.stringify(req.url === '/tokenize' ? { tokens: body.content.split(/\s+/).filter(Boolean) } : { prompt: prompt() }));
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    open = [{ close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) }];
    const body = { ...chat('main rules', { role: 'user', content: 'do the work' }, { role: 'assistant', content: null, tool_calls: [] }, { role: 'tool', content: 'three words here' }), tools: [{ type: 'function', function: { name: 'read', description: 'a long text that the layout of this model leaves out of the prompt' } }] };
    fs.writeFileSync(path.join(folder, '000001.body'), JSON.stringify(body));
    fs.writeFileSync(path.join(folder, 'turns.jsonl'), `${JSON.stringify({ n: 1, session: 'a', protocol: 'chat', ms: 1, use: { input: 14, cacheRead: 0, cacheWrite: 0, output: 2 } })}\n`);
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const [session] = (await meter(folder, modelServerCount(address), modelServerLayout(address))).sessions;
    expect(session.sources).toEqual({ fixed: 5, conversation: 5, toolOutput: 3, format: 1, output: 2 });
    expect(session.total).toBe(16);
  });

  describe('a request whose answer ends without a report', () => {
    const LAYOUT = async (b: any) => b.messages.map((m: any) => m.content).join(' ');
    const asked = chat('main rules', { role: 'user', content: 'do the work' });
    const piece = (delta: object) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`;
    async function answering(handler: http.RequestListener) {
      const server = http.createServer((req, res) => { req.resume(); req.on('end', () => handler(req, res)); });
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
      const recorder = await startRecorder({ target: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, folder });
      open = [recorder, { close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) }];
      return (signal?: AbortSignal) => fetch(`http://127.0.0.1:${recorder.port}/s/a/v1/chat/completions`, { method: 'POST', body: JSON.stringify(asked), signal });
    }
    const recorded = async () => { while (!fs.existsSync(path.join(folder, 'turns.jsonl'))) await new Promise((r) => { setTimeout(r, 10); }); return (await meter(folder, words, LAYOUT)).sessions[0]; };

    it('is counted in full, with the thoughts, the words and the calls that arrived', async () => {
      const ask = await answering((_, res) => res.end(`${piece({ reasoning_content: 'let me ' })}${piece({ content: 'see now ' })}${piece({ tool_calls: [{ function: { name: 'read ', arguments: 'a b' } }] })}data: {"error":{"message":"the call could not be read"}}\n\n`));
      await (await ask()).text();
      expect(await recorded()).toMatchObject({ turns: 1, counted: 1, unmetered: 0, input: 5, total: 12, sources: { fixed: 2, conversation: 3, format: 0, output: 7 } });
    });

    it('is counted when the agent left in the middle', async () => {
      const ask = await answering((_, res) => { res.write(piece({ content: 'one two ' })); });
      const leave = new AbortController();
      const r = await ask(leave.signal);
      await r.body!.getReader().read();
      leave.abort();
      expect(await recorded()).toMatchObject({ turns: 1, counted: 1, input: 5, total: 7 });
    });

    it('stays without a count when the model server broke or failed', async () => {
      const ask = await answering((_, res) => { res.write(piece({ content: 'one' }), () => res.destroy()); });
      await (await ask()).text().catch(() => undefined);
      expect(await recorded()).toMatchObject({ turns: 0, counted: 0, unmetered: 1 });
      fs.writeFileSync(path.join(folder, 'turns.jsonl'), `${JSON.stringify({ n: 1, session: 'a', protocol: 'chat', status: 500, ms: 1, use: null })}\n`);
      expect(await recorded()).toMatchObject({ turns: 0, refused: 0, unmetered: 1 });
    });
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
