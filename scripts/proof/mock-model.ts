#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ProtocolName, protocolOf, textOf } from './protocols.ts';

const SECRET_HEADERS = /^(authorization|x-api-key|x-goog-api-key|cookie|proxy-authorization)$/i;
const LARGEST_REQUEST = 64 * 1024 * 1024;

interface ToolCall { name: string; namespace?: string; arguments?: Record<string, unknown> }
interface Answer { text?: string; tools?: ToolCall[] }
export interface AnswerRule extends Answer { when?: string; times?: number }
interface Usage { input: number; output: number }
interface Protocol {
  streams(body: any, url: string): boolean;
  last(body: any): string;
  whole(body: any, answer: Answer, usage: Usage): any;
  stream(body: any, answer: Answer, usage: Usage): string;
}
export interface MockRequest { n: number; at: string; protocol: string | null; url: string; headers: Record<string, unknown>; bytes: number; sha256: string; body: any; answer?: Answer }
export interface MockOptions { port?: number; host?: string; folder?: string; answers?: AnswerRule[]; fallback?: string; model?: string; thinkMs?: number }

const block = (event: string | null, data: unknown) => `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`;
const tokensOf = (text: string) => Math.ceil(Buffer.byteLength(text) / 4);
const callId = () => `call_${crypto.randomUUID().slice(0, 8)}`;

const since = (said: any[] | undefined, role: string) => (said ?? []).slice((said ?? []).findLastIndex((x) => x.role === role) + 1).map(textOf).join('\n');

const chat: Protocol = {
  streams: (body) => body.stream === true,
  last: (body) => since(body.messages, 'assistant'),
  whole(body, answer, usage) {
    const message: Record<string, unknown> = { role: 'assistant', content: answer.text ?? null };
    if (answer.tools) message.tool_calls = answer.tools.map((t) => ({ id: callId(), type: 'function', function: { name: t.name, arguments: JSON.stringify(t.arguments ?? {}) } }));
    return { id: 'mock', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, message, finish_reason: answer.tools ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output } };
  },
  stream(body, answer, usage) {
    const whole = chat.whole(body, answer, usage);
    const { message, finish_reason } = whole.choices[0];
    const part = (delta: object, reason: string | null = null) => block(null, { id: 'mock', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: reason }] });
    const delta = message.tool_calls ? { role: 'assistant', tool_calls: message.tool_calls.map((t: object, index: number) => ({ index, ...t })) } : { role: 'assistant', content: message.content };
    return `${part(delta)}${part({}, finish_reason)}${block(null, { id: 'mock', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [], usage: whole.usage })}data: [DONE]\n\n`;
  },
};

const responses: Protocol = {
  streams: (body) => body.stream === true,
  last: (body) => (typeof body.input === 'string' ? body.input : (body.input ?? []).slice((body.input ?? []).findLastIndex((x: any) => x.role === 'assistant' || x.type === 'function_call') + 1).map(textOf).join('\n')),
  whole(body, answer, usage) {
    const output = answer.tools
      ? answer.tools.map((t, i) => ({ type: 'function_call', id: `fc_${i}`, call_id: callId(), name: t.name, namespace: t.namespace, arguments: JSON.stringify(t.arguments ?? {}), status: 'completed' }))
      : [{ type: 'message', id: 'msg_0', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: answer.text, annotations: [] }] }];
    return { id: 'resp_mock', object: 'response', created_at: 0, model: body.model, status: 'completed', output, usage: { input_tokens: usage.input, input_tokens_details: { cached_tokens: 0 }, output_tokens: usage.output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: usage.input + usage.output } };
  },
  stream(body, answer, usage) {
    const whole = responses.whole(body, answer, usage);
    let sequence_number = 0;
    const send = (type: string, data: object) => block(type, { type, sequence_number: sequence_number++, ...data });
    let out = send('response.created', { response: { ...whole, status: 'in_progress', output: [], usage: null } });
    whole.output.forEach((item: any, output_index: number) => {
      out += send('response.output_item.added', { output_index, item: { ...item, status: 'in_progress', ...(item.content ? { content: [] } : { arguments: '' }) } });
      if (item.content) out += send('response.output_text.delta', { output_index, content_index: 0, item_id: item.id, delta: item.content[0].text });
      out += send('response.output_item.done', { output_index, item });
    });
    return out + send('response.completed', { response: whole });
  },
};

const messages: Protocol = {
  streams: (body) => body.stream === true,
  last: (body) => since(body.messages, 'assistant'),
  whole(body, answer, usage) {
    const content = answer.tools ? answer.tools.map((t) => ({ type: 'tool_use', id: callId(), name: t.name, input: t.arguments ?? {} })) : [{ type: 'text', text: answer.text }];
    return { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content, stop_reason: answer.tools ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: usage.input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: usage.output } };
  },
  stream(body, answer, usage) {
    const whole = messages.whole(body, answer, usage);
    const send = (type: string, data: object) => block(type, { type, ...data });
    let out = send('message_start', { message: { ...whole, content: [], stop_reason: null, usage: { ...whole.usage, output_tokens: 0 } } });
    whole.content.forEach((part: any, index: number) => {
      out += send('content_block_start', { index, content_block: part.type === 'text' ? { type: 'text', text: '' } : { ...part, input: {} } });
      out += send('content_block_delta', { index, delta: part.type === 'text' ? { type: 'text_delta', text: part.text } : { type: 'input_json_delta', partial_json: JSON.stringify(part.input) } });
      out += send('content_block_stop', { index });
    });
    return out + send('message_delta', { delta: { stop_reason: whole.stop_reason, stop_sequence: null }, usage: { output_tokens: usage.output } }) + send('message_stop', {});
  },
};

const gemini: Protocol = {
  streams: (_body, url) => url.endsWith(':streamGenerateContent'),
  last: (body) => since(body.contents, 'model'),
  whole(_body, answer, usage) {
    const parts = answer.tools ? answer.tools.map((t) => ({ functionCall: { name: t.name, args: t.arguments ?? {} } })) : [{ text: answer.text }];
    return { candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: usage.input, candidatesTokenCount: usage.output, totalTokenCount: usage.input + usage.output } };
  },
  stream: (body, answer, usage) => block(null, gemini.whole(body, answer, usage)),
};

const PROTOCOLS: Record<ProtocolName, Protocol> = { chat, responses, messages, gemini };

export async function startMockModel({ port = 0, host = '127.0.0.1', folder, answers = [], fallback = 'Done.', model = 'mock-model', thinkMs = 0 }: MockOptions = {}) {
  if (folder) fs.mkdirSync(folder, { recursive: true });
  const rules = answers.map((rule) => ({ ...rule, left: rule.times ?? 1, when: rule.when === undefined ? null : new RegExp(rule.when, 'su') }));
  const requests: MockRequest[] = [];
  const pick = (last: string): Answer => {
    const rule = rules.find((r) => r.left > 0 && (!r.when || r.when.test(last)));
    if (rule) rule.left--;
    return rule?.tools ? { tools: rule.tools } : { text: rule?.text ?? fallback };
  };
  const server = http.createServer(async (req, res) => {
    const send = (status: number, type: string, data: string) => res.writeHead(status, { 'content-type': type }).end(data);
    const url = new URL(req.url!, 'http://mock').pathname.replace(/\/+$/, '');
    if (req.method === 'GET') {
      const list = { object: 'list', data: [{ id: model, object: 'model', created: 0, owned_by: 'mock' }], models: [{ name: `models/${model}` }] };
      return url.endsWith('/models') ? send(200, 'application/json', JSON.stringify(list)) : send(404, 'application/json', '{"error":{"message":"not found"}}');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > LARGEST_REQUEST) return send(413, 'application/json', '{"error":{"message":"the request is too large"}}');
        chunks.push(chunk);
      }
    } catch {
      return res.destroy();
    }
    const raw = Buffer.concat(chunks);
    if (url === '/apply-template') return send(200, 'application/json', JSON.stringify({ prompt: raw.toString('utf8') }));
    const protocol = protocolOf(url);
    const shape = protocol && PROTOCOLS[protocol];
    let body = null;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      body = null;
    }
    if (url === '/tokenize') return typeof body?.content === 'string' ? send(200, 'application/json', JSON.stringify({ tokens: new Array(tokensOf(body.content)).fill(0) })) : send(400, 'application/json', '{"error":{"message":"there is no text to count"}}');
    const n = requests.length + 1;
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, SECRET_HEADERS.test(k) ? '(removed)' : v]));
    const record: MockRequest = { n, at: new Date().toISOString(), protocol, url, headers, bytes: raw.length, sha256: crypto.createHash('sha256').update(raw).digest('hex'), body };
    requests.push(record);
    if (folder) {
      const name = String(n).padStart(5, '0');
      fs.writeFileSync(path.join(folder, `${name}.body`), raw);
      fs.writeFileSync(path.join(folder, `${name}.json`), `${JSON.stringify({ ...record, body: undefined })}\n`);
    }
    if (!shape) return send(404, 'application/json', '{"error":{"message":"this address is not a model request"}}');
    if (!body) return send(400, 'application/json', '{"error":{"message":"the request is not JSON"}}');
    const answer = pick(shape.last(body));
    if (thinkMs) await new Promise((resolve) => setTimeout(resolve, thinkMs));
    record.answer = answer;
    const usage = { input: tokensOf(raw.toString('utf8')), output: tokensOf(JSON.stringify(answer)) };
    if (shape.streams(body, url)) return send(200, 'text/event-stream', shape.stream(body, answer, usage));
    return send(200, 'application/json', JSON.stringify(shape.whole(body, answer, usage)));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(port, host, resolve); });
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    unused: () => rules.filter((r) => r.left > 0).length,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const option = (name: string, other = '') => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? other : process.argv[i + 1]; };
  const folder = option('folder');
  if (!folder) throw new Error('usage: node scripts/proof/mock-model.ts --folder <new folder for the requests> [--port 8123] [--host 127.0.0.1] [--answers <file>] [--model mock-model]');
  const answers = option('answers') ? JSON.parse(fs.readFileSync(option('answers'), 'utf8')) : [];
  const mock = await startMockModel({ port: Number(option('port', '8123')), host: option('host', '127.0.0.1'), folder: path.resolve(folder), answers, model: option('model', 'mock-model') });
  process.stdout.write(`listening on port ${mock.port}\n`);
}
