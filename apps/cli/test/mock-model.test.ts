import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startMockModel } from '../../../scripts/proof/mock-model';

const tool = { name: 'read_file', arguments: { path: 'a.txt' } };
const cases = [
  { protocol: 'chat', url: '/v1/chat/completions', ask: (text: string) => ({ model: 'm', messages: [{ role: 'system', content: 's' }, { role: 'user', content: [{ type: 'text', text }] }] }), text: (b: any) => b.choices[0].message.content, call: (b: any) => b.choices[0].message.tool_calls[0].function, streamed: '[DONE]' },
  { protocol: 'responses', url: '/v1/responses', ask: (text: string) => ({ model: 'm', input: [{ role: 'user', content: [{ type: 'input_text', text }] }] }), text: (b: any) => b.output[0].content[0].text, call: (b: any) => b.output[0], streamed: 'response.completed' },
  { protocol: 'messages', url: '/v1/messages', ask: (text: string) => ({ model: 'm', messages: [{ role: 'user', content: text }] }), text: (b: any) => b.content[0].text, call: (b: any) => ({ name: b.content[0].name, arguments: JSON.stringify(b.content[0].input) }), streamed: 'message_stop' },
  { protocol: 'gemini', url: '/v1beta/models/m:generateContent', ask: (text: string) => ({ contents: [{ role: 'user', parts: [{ text }] }] }), text: (b: any) => b.candidates[0].content.parts[0].text, call: (b: any) => ({ name: b.candidates[0].content.parts[0].functionCall.name, arguments: JSON.stringify(b.candidates[0].content.parts[0].functionCall.args) }), streamed: 'usageMetadata' },
];

let mock: Awaited<ReturnType<typeof startMockModel>> | undefined;
let folder = '';
afterEach(async () => {
  await mock?.close();
  mock = undefined;
  if (folder) fs.rmSync(folder, { recursive: true, force: true });
  folder = '';
});
const post = (url: string, body: unknown, headers = {}) => fetch(`http://127.0.0.1:${mock!.port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

describe('mock model server', () => {
  it.each(cases)('answers $protocol by rule, first with a tool call and then with text', async (c) => {
    mock = await startMockModel({ answers: [{ when: 'find the file', tools: [tool] }, { when: 'other', text: 'never' }, { text: 'found it' }] });
    const first = await (await post(c.url, c.ask('please find the file'))).json();
    expect({ name: c.call(first).name, arguments: JSON.parse(c.call(first).arguments) }).toEqual(tool);
    expect(c.text(await (await post(c.url, c.ask('go on'))).json())).toBe('found it');
    expect(c.text(await (await post(c.url, c.ask('go on'))).json())).toBe('Done.');
    expect(mock.unused()).toBe(1);
  });

  it.each(cases)('streams $protocol to its end', async (c) => {
    mock = await startMockModel({ answers: [{ text: 'a streamed answer' }] });
    const url = c.url.replace(':generateContent', ':streamGenerateContent');
    const r = await post(`${url}${url.includes(':') ? '?alt=sse' : ''}`, { ...c.ask('hello'), stream: true });
    const text = await r.text();
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    expect(text).toContain('a streamed answer');
    expect(text).toContain(c.streamed);
    for (const line of text.split('\n').filter((l) => l.startsWith('data: {'))) JSON.parse(line.slice(6));
  });

  it('keeps the exact bytes of a request, and no key', async () => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-model-'));
    mock = await startMockModel({ folder });
    const raw = '{"model":"m",  "messages":[{"role":"user","content":"שלום"}]}';
    await post('/v1/chat/completions', raw, { authorization: 'Bearer secret-value', 'x-session': '7' });
    expect(fs.readFileSync(path.join(folder, '00001.body'), 'utf8')).toBe(raw);
    const about = fs.readFileSync(path.join(folder, '00001.json'), 'utf8');
    expect(about).not.toContain('secret-value');
    expect(JSON.parse(about)).toMatchObject({ protocol: 'chat', bytes: Buffer.byteLength(raw), headers: { authorization: '(removed)', 'x-session': '7' } });
  });

  it('records an unknown address and a request that is not JSON, and refuses both', async () => {
    mock = await startMockModel();
    expect((await post('/v1/embeddings', {})).status).toBe(404);
    expect((await post('/v1/messages', 'not json')).status).toBe(400);
    expect(mock.requests.map((r) => r.protocol)).toEqual([null, 'messages']);
    expect((await fetch(`http://127.0.0.1:${mock.port}/tokenize`, { method: 'POST', body: 'not json', signal: AbortSignal.timeout(3000) })).status).toBe(400);
    expect((await (await fetch(`http://127.0.0.1:${mock.port}/v1/models`)).json()).data[0].id).toBe('mock-model');
  });
});
