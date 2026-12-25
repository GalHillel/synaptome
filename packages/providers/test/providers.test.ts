import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ModelProvider, classifyProviderFailure, retryAfterMs, setSetting, settingProblems, tempSystem } from '@synaptome/core';
import { claudeCliProvider } from '@synaptome/evaluation';
import { anthropicProvider, buildProviders, checkProvider, costOf, geminiProvider, openAICompatibleProvider, providerStatus, selectProvider } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
});
afterEach(() => sys.dispose());

const SECRET = 'sk-test-0123456789abcdef';
function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const f = (async (url: any, init: any) => {
    calls.push({ url: String(url), headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : null });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { f, calls };
}

describe('provider protocols (contract tests against a fake transport)', () => {
  it('Anthropic: messages request shape, text and usage; key in a header only', async () => {
    const { f, calls } = fakeFetch(200, { id: 'm1', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Hello' }, { type: 'tool_use' }], usage: { input_tokens: 12, output_tokens: 3 } });
    const p = anthropicProvider({ model: 'claude-sonnet-5-5', env: { ANTHROPIC_API_KEY: SECRET }, fetch: f });
    const r = await p.complete({ prompt: 'hi', system: 'be brief', maxTokens: 50 });
    expect(r).toMatchObject({ ok: true, text: 'Hello', usage: { inputTokens: 12, outputTokens: 3 } });
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].headers).toMatchObject({ 'x-api-key': SECRET, 'anthropic-version': '2023-06-01' });
    expect(calls[0].body).toEqual({ model: 'claude-sonnet-5-5', max_tokens: 50, system: 'be brief', messages: [{ role: 'user', content: 'hi' }] });
  });

  it('OpenAI-compatible: chat-completions shape; works without a key for a local server', async () => {
    const { f, calls } = fakeFetch(200, { model: 'llama3', choices: [{ message: { content: 'Hi there' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 2 } });
    const p = openAICompatibleProvider({ id: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1/', model: 'llama3', env: {}, fetch: f });
    const r = await p.complete({ prompt: 'hi', system: 'sys' });
    expect(r).toMatchObject({ ok: true, text: 'Hi there', usage: { inputTokens: 7, outputTokens: 2 } });
    expect(calls[0].url).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].body.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }]);
  });

  it('Gemini: generateContent shape; key in a header, not the URL', async () => {
    const { f, calls } = fakeFetch(200, { candidates: [{ content: { parts: [{ text: 'A' }, { text: 'B' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 } });
    const p = geminiProvider({ model: 'gemini-test', env: { GEMINI_API_KEY: SECRET }, fetch: f });
    const r = await p.complete({ prompt: 'hi' });
    expect(r).toMatchObject({ ok: true, text: 'AB', usage: { inputTokens: 4, outputTokens: 2 } });
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    expect(calls[0].url).not.toContain(SECRET);
    expect(calls[0].headers['x-goog-api-key']).toBe(SECRET);
  });

  it('never puts a credential into an error, even when the server echoes it back', async () => {
    const { f } = fakeFetch(401, { error: { message: `invalid key ${SECRET}` } });
    const r = await anthropicProvider({ model: 'm', env: { ANTHROPIC_API_KEY: SECRET }, fetch: f }).complete({ prompt: 'x' });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('HTTP 401: invalid key [redacted]');
  });

  it('reports a missing credential or model as unavailable, without calling anything', async () => {
    const { f, calls } = fakeFetch(200, {});
    expect(await anthropicProvider({ model: 'm', env: {}, fetch: f }).availability()).toMatchObject({ available: false, detail: 'set ANTHROPIC_API_KEY to use it' });
    expect(await openAICompatibleProvider({ id: 'openai', baseUrl: 'https://x.test/v1', model: null, env: { OPENAI_API_KEY: SECRET }, fetch: f }).availability()).toMatchObject({ available: false, detail: expect.stringMatching(/no model configured/) });
    expect(await geminiProvider({ model: 'g', env: {}, fetch: f }).complete({ prompt: 'x' })).toMatchObject({ ok: false, error: 'no credential (GEMINI_API_KEY)' });
    expect(calls).toEqual([]);
  });
});

describe('failure classes (M11)', () => {
  it('classifies HTTP failures, honours Retry-After, and never retries credentials, spending limits or bad requests', async () => {
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      (async () => new Response(JSON.stringify(body), { status, headers })) as unknown as typeof fetch;
    const call = (f: typeof fetch) => anthropicProvider({ model: 'm', env: { ANTHROPIC_API_KEY: SECRET }, fetch: f }).complete({ prompt: 'hi' });
    expect((await call(answer(401, { error: { type: 'authentication_error', message: 'invalid x-api-key' } }))).failure).toEqual({ class: 'auth', retryable: false });
    expect((await call(answer(400, { error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }))).failure).toEqual({ class: 'quota', retryable: false });
    expect((await call(answer(429, { error: { type: 'rate_limit_error', message: 'slow down' } }, { 'retry-after': '7' }))).failure).toEqual({ class: 'rate-limited', retryable: true, retryAfterMs: 7000 });
    expect((await call(answer(529, { error: { type: 'overloaded_error', message: 'Overloaded' } }))).failure).toEqual({ class: 'server', retryable: true });
    expect((await call(answer(400, { error: { type: 'invalid_request_error', message: 'max_tokens too large' } }))).failure).toEqual({ class: 'bad-request', retryable: false });
    const hang = (async (_u: any, init: any) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
    const timedOut = await anthropicProvider({ model: 'm', env: { ANTHROPIC_API_KEY: SECRET }, fetch: hang }).complete({ prompt: 'hi', timeoutMs: 20 });
    expect(timedOut.failure).toEqual({ class: 'timeout', retryable: true });
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect((await call(down)).failure).toEqual({ class: 'network', retryable: true });
  });

  it('classifies a message without a status (the headless CLI): a plan usage limit is not retried', () => {
    expect(classifyProviderFailure({ text: "Claude AI usage limit reached|1794000000" })).toEqual({ class: 'rate-limited', retryable: false });
    expect(classifyProviderFailure({ text: 'Invalid API key · Please run /login' })).toEqual({ class: 'auth', retryable: false });
    expect(classifyProviderFailure({ text: 'something odd happened' })).toEqual({ class: 'unknown', retryable: true });
    expect(retryAfterMs('Wed, 18 Nov 2026 10:00:30 GMT', Date.parse('2026-11-18T10:00:00Z'))).toBe(30_000);
    expect(retryAfterMs('99999')).toBe(3_600_000);
    expect(retryAfterMs('soon')).toBeNull();
  });
});

describe('headless Claude Code arguments', () => {
  it('quotes tool scopes that contain spaces, so the shell cannot split them (found in the Phase 6 real run)', async () => {
    const seen: string[][] = [];
    const exec = (async (_bin: string, args: string[]) => (seen.push(args), { code: 0, stdout: JSON.stringify({ result: 'ok', is_error: false }), stderr: '', timedOut: false })) as any;
    await claudeCliProvider({ exec }).complete({ prompt: 'x', extraArgs: ['--allowedTools', 'Read', 'Bash(node --test:*)'] });
    expect(seen[0]).toEqual(expect.arrayContaining(['--allowedTools', 'Read', process.platform === 'win32' ? '"Bash(node --test:*)"' : 'Bash(node --test:*)']));
    expect(seen[0]).not.toContain('--test:*)');
  });

  it('creates its working folder only when a model call is made (building the provider list leaves nothing behind)', async () => {
    const made = vi.spyOn(fs, 'mkdtempSync');
    const before = made.mock.calls.length;
    const p = claudeCliProvider({ exec: (async () => ({ code: 0, stdout: JSON.stringify({ result: 'ok', is_error: false }), stderr: '', timedOut: false })) as any });
    expect(made.mock.calls.length).toBe(before);
    await p.complete({ prompt: 'x' });
    await p.complete({ prompt: 'y' });
    expect(made.mock.calls.length).toBe(before + 1);
    made.mockRestore();
  });

  it('removes the folder that a stopped call left behind after a day, and nothing else', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-left-'));
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temp);
    const make = (name: string, hours: number) => {
      fs.mkdirSync(path.join(temp, name));
      fs.writeFileSync(path.join(temp, name, 'system-1.md'), 'text');
      const at = new Date(Date.now() - hours * 3_600_000);
      fs.utimesSync(path.join(temp, name), at, at);
    };
    make('synaptome-model-old', 25);
    make('synaptome-model-new', 23);
    make('someone-else', 90);
    try {
      const exec = (async () => ({ code: 0, stdout: JSON.stringify({ result: 'ok', is_error: false }), stderr: '', timedOut: false })) as never;
      expect((await claudeCliProvider({ exec }).complete({ prompt: 'x' })).ok).toBe(true);
      expect(fs.existsSync(path.join(temp, 'synaptome-model-old'))).toBe(false);
      expect(fs.existsSync(path.join(temp, 'synaptome-model-new', 'system-1.md'))).toBe(true);
      expect(fs.existsSync(path.join(temp, 'someone-else', 'system-1.md'))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });

  it('refuses a model name or program path that carries shell syntax (they reach cmd.exe on Windows)', () => {
    expect(() => claudeCliProvider({ model: 'sonnet & calc' })).toThrow(/refused/);
    expect(() => claudeCliProvider({ model: 'opus"|whoami' })).toThrow(/refused/);
    expect(() => claudeCliProvider({ bin: 'claude & del x' })).toThrow(/refused/);
    expect(() => claudeCliProvider({ model: 'claude-sonnet-4-5@20250929', bin: 'C:\\Program Files (x86)\\npm\\claude.cmd' })).not.toThrow();
  });

  it('answers text-only by default (no tools, empty folder); only callers that ask for tools get them', async () => {
    const seen: { args: string[]; cwd?: string }[] = [];
    const exec = (async (_bin: string, args: string[], _input: string, _t: number, cwd?: string) => (seen.push({ args, cwd }), { code: 0, stdout: JSON.stringify({ result: 'ok', is_error: false }), stderr: '', timedOut: false })) as any;
    const p = claudeCliProvider({ exec });
    await p.complete({ prompt: 'Write a CI step for drift detection' });
    expect(seen[0].args[seen[0].args.indexOf('--tools') + 1]).toBe(process.platform === 'win32' ? '""' : '');
    expect(seen[0].cwd).toMatch(/synaptome-model-/);
    await p.complete({ prompt: 'x', cwd: '/repo', extraArgs: ['--allowedTools', 'Read'] });
    expect(seen[1].args).not.toContain('""');
    expect(seen[1].cwd).toBe('/repo');
  });
});

describe('registry, verification and selection', () => {
  const fakeClaude = (answer: string, ok = true): ModelProvider => ({ id: 'claude-code-headless', title: 'Claude (fake)', availability: async () => ({ available: true, authenticated: true, detail: 'fake' }), complete: async () => ({ ok, text: answer, ms: 5, usage: { inputTokens: 10, outputTokens: 1 } }) });

  it('a provider is VERIFIED only after a recorded successful live call', async () => {
    const entries = buildProviders(sys, { env: {}, claude: fakeClaude('OK') });
    expect(providerStatus(sys, entries).every((s) => s.status === 'UNVERIFIED')).toBe(true);
    expect(await checkProvider(sys, entries[0])).toMatchObject({ ok: true });
    expect(await checkProvider(sys, entries[1])).toMatchObject({ ok: false, detail: 'not available: set ANTHROPIC_API_KEY to use it' });
    const st = Object.fromEntries(providerStatus(sys, entries).map((s) => [s.id, s.status]));
    expect(st).toEqual({ 'claude-code-headless': 'VERIFIED', anthropic: 'FAILED', openai: 'UNVERIFIED', gemini: 'UNVERIFIED', ollama: 'UNVERIFIED' });
  });

  it('an answer that is not the one asked for does not verify a provider', async () => {
    const entries = buildProviders(sys, { env: {}, claude: fakeClaude('I cannot help with that') });
    expect(await checkProvider(sys, entries[0])).toMatchObject({ ok: false, detail: expect.stringMatching(/not as asked/) });
  });

  it('a damaged privacy setting keeps everything on this machine, and is reported', async () => {
    sys.db.run("INSERT INTO settings (key, value, updated_at) VALUES ('providers.privacy', '\"local\"', 't')");
    const picked = await selectProvider(sys, buildProviders(sys, { env: {}, claude: fakeClaude('OK') }));
    expect(picked.entry).toBeNull();
    expect(picked.considered.find((c) => c.id === 'claude-code-headless')!.why).toMatch(/local-only/);
    expect(settingProblems(sys.db)).toEqual([expect.stringMatching(/^providers\.privacy /)]);
  });

  it('selects by preference and availability, explains each skip, and never leaves the machine under local-only', async () => {
    const entries = buildProviders(sys, { env: {}, claude: fakeClaude('OK') });
    expect((await selectProvider(sys, entries)).entry!.spec.id).toBe('claude-code-headless');
    setSetting(sys.db, 'providers.disabled', ['claude-code-headless']);
    const none = await selectProvider(sys, entries);
    expect(none.entry).toBeNull();
    expect(none.considered.find((c) => c.id === 'claude-code-headless')!.why).toBe('switched off');
    setSetting(sys.db, 'providers.disabled', []);
    setSetting(sys.db, 'providers.privacy', 'local-only');
    const local = await selectProvider(sys, entries);
    expect(local.entry).toBeNull();
    expect(local.considered.find((c) => c.id === 'claude-code-headless')!.why).toMatch(/local-only/);
  });

  it('reports cost only when a price is configured', () => {
    expect(costOf(sys, 'anthropic', { inputTokens: 1_000_000, outputTokens: 0 })).toBeNull();
    setSetting(sys.db, 'providers.prices', { anthropic: { input: 3, output: 15 } });
    expect(costOf(sys, 'anthropic', { inputTokens: 1_000_000, outputTokens: 100_000 })).toBeCloseTo(4.5);
  });
});
