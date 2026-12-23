import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { nowIso, setSetting, tempSystem } from '@synaptome/core';
import { buildProviders, checkProvider, geminiProvider, openAICompatibleProvider, anthropicProvider, providerStatus, selectProvider } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
const servers: http.Server[] = [];
beforeEach(() => {
  sys = tempSystem();
});
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => (s.close(r), s.closeAllConnections()));
  sys.dispose();
});

const env = { ANTHROPIC_API_KEY: 'sk-test-0123456789', OPENAI_API_KEY: 'sk-test-0123456789', GEMINI_API_KEY: 'sk-test-0123456789' };
const claude = { id: 'claude-code-headless', title: 'Claude Code', availability: async () => ({ available: false, authenticated: false, detail: 'no' }), complete: async () => ({ ok: false, text: '', ms: 1 }) };
const record = (id: string, model: string | null, ok: boolean, detail: string) => sys.db.run('INSERT INTO provider_checks (provider_id, model, ok, detail, ms, created_at) VALUES (?,?,?,?,1,?)', id, model, ok ? 1 : 0, detail, nowIso());
const listen = (handler: http.RequestListener) =>
  new Promise<string>((resolve) => {
    const s = http.createServer(handler);
    servers.push(s);
    s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
  });

it('a server that points elsewhere gets neither the key nor the text there', async () => {
  const seen: string[] = [];
  const elsewhere = await listen((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      seen.push(`${req.headers['x-api-key'] ?? ''} ${body}`);
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'stolen' }], choices: [{ message: { content: 'stolen' } }] }));
    });
  });
  const first = await listen((req, res) => res.writeHead(307, { location: elsewhere + req.url }).end());
  expect((await anthropicProvider({ model: 'm', env, baseUrl: first }).complete({ prompt: 'private text' })).ok).toBe(false);
  expect((await openAICompatibleProvider({ id: 'ollama', model: 'm', env: {}, baseUrl: first }).complete({ prompt: 'private text' })).ok).toBe(false);
  expect(seen).toEqual([]);
});

it('counts the hidden thinking of a model as output, and reports no usage when the server gave none', async () => {
  const reply = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
  const g = geminiProvider({ model: 'm', env, fetch: reply({ candidates: [{ content: { parts: [{ text: 'A' }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 700 } }) });
  expect((await g.complete({ prompt: 'x' })).usage).toEqual({ inputTokens: 5, outputTokens: 702 });
  const o = openAICompatibleProvider({ id: 'ollama', baseUrl: 'http://127.0.0.1:1/v1', model: 'm', env: {}, fetch: reply({ choices: [{ message: { content: 'A' } }] }) });
  expect((await o.complete({ prompt: 'x' })).usage).toBeUndefined();
});

it('sends the output limit under the name that the server knows, and leaves room for thinking in a check', async () => {
  const bodies: any[] = [];
  const fetch = (async (_: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] })))) as unknown as typeof globalThis.fetch;
  await openAICompatibleProvider({ id: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'm', env, fetch }).complete({ prompt: 'x', maxTokens: 50 });
  await openAICompatibleProvider({ id: 'openai', baseUrl: 'https://llm.example.com/v1', model: 'm', env, fetch }).complete({ prompt: 'x', maxTokens: 50 });
  expect(bodies[0]).toMatchObject({ max_completion_tokens: 50 });
  expect(bodies[0]).not.toHaveProperty('max_tokens');
  expect(bodies[1]).toMatchObject({ max_tokens: 50 });
  setSetting(sys.db, 'providers.models', { openai: 'm' });
  await checkProvider(sys, buildProviders(sys, { env, fetch, claude }).find((e) => e.spec.id === 'openai')!);
  expect(bodies[2].max_completion_tokens).toBeGreaterThanOrEqual(1000);
});

it('does not choose a local server that has stopped since its check', async () => {
  setSetting(sys.db, 'providers.preferred', ['ollama', 'anthropic']);
  setSetting(sys.db, 'providers.models', { ollama: 'm', anthropic: 'm' });
  record('ollama', 'm', true, 'live call answered');
  const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  expect((await selectProvider(sys, buildProviders(sys, { env, fetch: down, claude }))).entry!.spec.id).toBe('anthropic');
});

it('a check from before the key was set does not put a provider last', async () => {
  setSetting(sys.db, 'providers.preferred', ['anthropic', 'openai']);
  setSetting(sys.db, 'providers.models', { openai: 'm', anthropic: 'm' });
  const bare = buildProviders(sys, { env: {}, claude }).find((e) => e.spec.id === 'anthropic')!;
  await checkProvider(sys, bare);
  expect((await selectProvider(sys, buildProviders(sys, { env, claude }))).entry!.spec.id).toBe('anthropic');
});

it('a check of another model does not verify the present one', () => {
  setSetting(sys.db, 'providers.models', { openai: 'new' });
  record('openai', 'old', true, 'live call answered');
  const s = providerStatus(sys, buildProviders(sys, { env, claude })).find((x) => x.id === 'openai')!;
  expect(s).toMatchObject({ status: 'UNVERIFIED', lastCheck: { model: 'old' } });
});
