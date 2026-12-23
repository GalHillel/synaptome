import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nowIso, setSetting, tempSystem } from '@synaptome/core';
import { anthropicProvider, buildProviders, checkProvider, chooseProvider, geminiProvider, openAICompatibleProvider, selectProvider } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

const KEY = 'sk-test-0123456789abcdef';
const env = { ANTHROPIC_API_KEY: KEY, OPENAI_API_KEY: KEY, GEMINI_API_KEY: KEY };
const respond = (body: unknown, status = 200) => (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;
const anthropic = (fetch: typeof globalThis.fetch) => anthropicProvider({ model: 'm', env, fetch });
const openai = (fetch: typeof globalThis.fetch) => openAICompatibleProvider({ id: 'openai', baseUrl: 'https://api.example.com/v1', model: 'm', env, fetch });
const gemini = (fetch: typeof globalThis.fetch) => geminiProvider({ model: 'm', env, fetch });
const ask = { prompt: 'hi' };
const claude = { id: 'claude-code-headless', title: 'Claude Code', availability: async () => ({ available: true, authenticated: true, detail: 'ok' }), complete: async () => ({ ok: true, text: 'from claude', ms: 1 }) };
const recordCheck = (id: string, model: string | null, ok: boolean) => sys.db.run('INSERT INTO provider_checks (provider_id, model, ok, detail, ms, created_at) VALUES (?,?,?,?,?,?)', id, model, ok ? 1 : 0, ok ? 'live call answered' : 'HTTP 500', 1, nowIso());

describe('an answer without an answer is a failure', () => {
  it.each([
    ['a login page', () => anthropic(respond('<html><body>Sign in</body></html>')), /not JSON: <html>/],
    ['cut off JSON', () => openai(respond('{"choices":[{"mess')), /not JSON/],
    ['an error object with status 200', () => openai(respond({ error: { message: 'model overloaded' } })), /model overloaded/],
    ['a blocked prompt', () => gemini(respond({ promptFeedback: { blockReason: 'SAFETY' } })), /no text \(SAFETY\)/],
    ['an empty message', () => anthropic(respond({ content: [], stop_reason: 'end_turn' })), /no text \(end_turn\)/],
  ])('%s', async (_, provider, error) => {
    expect(await provider().complete(ask)).toMatchObject({ ok: false, text: '', error: expect.stringMatching(error) });
  });

  it.each([
    ['anthropic', () => anthropic(respond({ content: [{ type: 'text', text: 'half' }], stop_reason: 'max_tokens' }))],
    ['openai', () => openai(respond({ choices: [{ message: { content: 'half' }, finish_reason: 'length' }] }))],
    ['gemini', () => gemini(respond({ candidates: [{ content: { parts: [{ text: 'half' }] }, finishReason: 'MAX_TOKENS' }] }))],
  ])('%s marks text that stopped at the output limit', async (_, provider) => {
    expect(await provider().complete(ask)).toMatchObject({ ok: true, text: 'half', truncated: true });
  });
});

describe('what is kept private', () => {
  it('no part of a key reaches an error, wherever the text is cut', async () => {
    for (let pad = 270; pad <= 300; pad += 3) {
      const r = await anthropic(respond({ error: { message: `${'x'.repeat(pad)}${KEY} rejected` } }, 401)).complete(ask);
      expect(r.error, String(pad)).not.toContain(KEY.slice(0, 8));
    }
  });

  it('a user name and password in an address are not shown', async () => {
    const p = openAICompatibleProvider({ id: 'ollama', baseUrl: 'https://user:hunter2@llm.example.com/v1', model: 'm', env: {}, fetch: respond({}) });
    expect((await p.availability()).detail).toBe('https://llm.example.com/v1 answered; model m');
  });

  it('local-only looks at the address, not at the name of the provider', async () => {
    setSetting(sys.db, 'providers.privacy', 'local-only');
    setSetting(sys.db, 'providers.models', { ollama: 'm' });
    const pick = (url: string) => {
      setSetting(sys.db, 'providers.endpoints', { ollama: url });
      return selectProvider(sys, buildProviders(sys, { env: {}, fetch: respond({}), claude }));
    };
    expect((await pick('https://llm.example.com/v1')).entry).toBeNull();
    expect((await pick('http://127.evil.example/v1')).entry).toBeNull();
    for (const url of ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://[::1]:8080/v1']) expect((await pick(url)).entry?.spec.id, url).toBe('ollama');
  });
});

describe('which provider is chosen', () => {
  beforeEach(() => {
    setSetting(sys.db, 'providers.preferred', ['anthropic', 'openai']);
    setSetting(sys.db, 'providers.models', { anthropic: 'm', openai: 'm' });
    setSetting(sys.db, 'providers.disabled', ['claude-code-headless']);
  });
  const entries = (e: NodeJS.ProcessEnv = env) => buildProviders(sys, { env: e, fetch: respond({}), claude });

  it('one that just failed waits behind the others, and is still used when it is the only one', async () => {
    recordCheck('anthropic', 'm', false);
    expect((await selectProvider(sys, entries())).entry!.spec.id).toBe('openai');
    const only = await selectProvider(sys, entries({ ANTHROPIC_API_KEY: KEY }));
    expect(only.entry!.spec.id).toBe('anthropic');
    expect(only.considered.at(-1)!.why).toMatch(/only one left.*HTTP 500/);
  });

  it('a check from today does not stand in for a key that was removed, or for another model', async () => {
    recordCheck('anthropic', 'm', true);
    expect((await selectProvider(sys, entries({ OPENAI_API_KEY: KEY }))).entry!.spec.id).toBe('openai');
    recordCheck('anthropic', 'old-model', false);
    expect((await selectProvider(sys, entries())).considered[0].why).toMatch(/verified by a live call/);
  });

  it('commands that need a model follow the settings, and say why when none is allowed', async () => {
    const opts = { env: {}, fetch: respond({}), claude };
    setSetting(sys.db, 'providers.disabled', []);
    expect((await chooseProvider(sys, { id: 'claude-code-headless' }, opts)).id).toBe('claude-code-headless');
    setSetting(sys.db, 'providers.privacy', 'local-only');
    const none = await chooseProvider(sys, {}, opts);
    expect(await none.availability()).toMatchObject({ available: false, detail: expect.stringMatching(/claude-code-headless: would send text off this machine/) });
    expect(await (await chooseProvider(sys, {}, opts)).complete(ask)).toMatchObject({ ok: false, error: expect.stringMatching(/local-only/) });
    setSetting(sys.db, 'providers.privacy', 'any');
    expect(await (await chooseProvider(sys, {}, opts)).complete(ask)).toMatchObject({ ok: true, text: 'from claude' });
    setSetting(sys.db, 'providers.disabled', ['claude-code-headless']);
    expect((await (await chooseProvider(sys, {}, opts)).complete(ask)).error).toMatch(/switched off/);
  });

  it('a model given on the command line belongs to the provider it was given for', async () => {
    const asked: string[] = [];
    const fetch = (async (_: string, init: RequestInit) => (asked.push(JSON.parse(String(init.body)).model), new Response('{}'))) as unknown as typeof globalThis.fetch;
    await (await chooseProvider(sys, { id: 'openai', model: 'other' }, { env, fetch, claude })).complete(ask);
    await (await chooseProvider(sys, { model: 'first' }, { env, fetch, claude })).complete(ask);
    expect(asked).toEqual(['other', 'first']);
  });
});

it('a long run leaves no listeners on the signal of the caller', async () => {
  const ac = new AbortController();
  const p = anthropic(respond({ content: [{ type: 'text', text: 'ok' }] }));
  for (let i = 0; i < 20; i++) await p.complete({ ...ask, signal: ac.signal });
  expect(getEventListeners(ac.signal, 'abort')).toHaveLength(0);
});

it('cancelling still stops a call that is under way', async () => {
  const ac = new AbortController();
  const hang = ((_: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch;
  const call = anthropic(hang).complete({ ...ask, signal: ac.signal });
  ac.abort();
  expect(await call).toMatchObject({ ok: false, error: 'cancelled' });
  expect(await anthropic(hang).complete({ ...ask, timeoutMs: 20 })).toMatchObject({ ok: false, error: 'timed out after 20 ms' });
});

it('a check records a failure when the answer is a page', async () => {
  const entry = buildProviders(sys, { env, fetch: respond('<html>'), claude }).find((e) => e.spec.id === 'anthropic')!;
  expect((await checkProvider(sys, entry)).ok).toBe(false);
});
