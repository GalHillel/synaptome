import { type ModelProvider, type ProviderFailure, type Sys, classifyProviderFailure, emit, nowIso } from '@synaptome/core';
import { claudeCliProvider } from '@synaptome/evaluation';

type Fetch = typeof fetch;
type Completion = Awaited<ReturnType<ModelProvider['complete']>>;

export interface ProviderSpec {
  id: string;
  title: string;
  location: 'local' | 'remote';
  billing: 'subscription' | 'per-token' | 'free-local';
  credentialEnv: string[];
  defaultModel: string | null;
}

export const SPECS: ProviderSpec[] = [
  { id: 'claude-code-headless', title: 'Claude Code (headless, your login)', location: 'remote', billing: 'subscription', credentialEnv: [], defaultModel: null },
  { id: 'anthropic', title: 'Anthropic API', location: 'remote', billing: 'per-token', credentialEnv: ['ANTHROPIC_API_KEY'], defaultModel: 'claude-sonnet-5-5' },
  { id: 'openai', title: 'OpenAI-compatible API', location: 'remote', billing: 'per-token', credentialEnv: ['OPENAI_API_KEY'], defaultModel: null },
  { id: 'gemini', title: 'Google Gemini API', location: 'remote', billing: 'per-token', credentialEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], defaultModel: null },
  { id: 'ollama', title: 'Local OpenAI-compatible server (Ollama and similar)', location: 'local', billing: 'free-local', credentialEnv: [], defaultModel: null },
];

const credential = (spec: ProviderSpec, env: NodeJS.ProcessEnv) => spec.credentialEnv.map((k) => env[k]).find((v) => !!v) ?? null;
const scrub = (s: string, secret: string | null) => (secret ? s.split(secret).join('[redacted]') : s);

const parse = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

async function postJson(f: Fetch, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, secret: string | null, cancel?: AbortSignal) {
  const limit = AbortSignal.timeout(timeoutMs);
  try {
    const res = await f(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: cancel ? AbortSignal.any([cancel, limit]) : limit });
    if (res.status >= 300 && res.status < 400) return { ok: false as const, error: `HTTP ${res.status}: the server points to another address, which is not followed; set that address under providers.endpoints if you trust it`, failure: { class: 'bad-request', retryable: false } as ProviderFailure };
    const text = await res.text();
    const json = parse(text);
    if (!res.ok || json?.error) {
      const message = scrub(String(json?.error?.message ?? (typeof json?.error === 'string' ? json.error : text)), secret).slice(0, 300);
      return { ok: false as const, error: `HTTP ${res.status}: ${message}`, failure: classifyProviderFailure({ status: res.ok ? undefined : res.status, text: `${json?.error?.type ?? ''} ${message}`, retryAfter: res.headers?.get?.('retry-after') ?? null }) as ProviderFailure };
    }
    if (!json || typeof json !== 'object') return { ok: false as const, error: `the answer is not JSON: ${scrub(text, secret).replace(/\s+/g, ' ').slice(0, 120)}`, failure: classifyProviderFailure({ text: 'invalid response' }) as ProviderFailure };
    return { ok: true as const, json };
  } catch (e: any) {
    const cancelled = !!cancel?.aborted;
    const timedOut = !cancelled && limit.aborted;
    return { ok: false as const, error: scrub(cancelled ? 'cancelled' : timedOut ? `timed out after ${timeoutMs} ms` : `request failed: ${e?.message ?? e}`, secret), failure: classifyProviderFailure({ cancelled, timedOut, networkError: !cancelled && !timedOut }) as ProviderFailure };
  }
}

function answer(text: string, stop: unknown, rest: Pick<Completion, 'raw' | 'ms' | 'usage'>): Completion {
  const truncated = ['max_tokens', 'length', 'MAX_TOKENS'].includes(String(stop));
  if (!text.trim()) return { ok: false, text: '', error: `the answer holds no text${stop ? ` (${stop})` : ''}`, ...rest };
  return { ok: true, text, ...(truncated ? { truncated } : {}), ...rest };
}

function usageOf(input: unknown, ...output: unknown[]): Completion['usage'] {
  const counts = [input, ...output].map((n) => (typeof n === 'number' && Number.isFinite(n) ? n : null));
  if (counts.every((n) => n === null)) return undefined;
  const [inputTokens, ...rest] = counts.map((n) => n ?? 0);
  return { inputTokens, outputTokens: rest.reduce((a, b) => a + b, 0) };
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/;
const parseUrl = (url: string) => (URL.canParse(url) ? new URL(url) : null);
const isLoopback = (url: string) => LOOPBACK.test(parseUrl(url)?.hostname ?? '');
const shown = (url: string) => {
  const u = parseUrl(url);
  return u ? `${u.origin}${u.pathname.replace(/\/+$/, '')}` : 'an invalid address';
};

export function anthropicProvider(opts: { model: string; env?: NodeJS.ProcessEnv; fetch?: Fetch; baseUrl?: string }): ModelProvider {
  const spec = SPECS.find((s) => s.id === 'anthropic')!;
  const env = opts.env ?? process.env;
  const f = opts.fetch ?? fetch;
  return {
    id: 'anthropic',
    title: spec.title,
    async availability() {
      return credential(spec, env) ? { available: true, authenticated: true, detail: `key found in ${spec.credentialEnv.join(' / ')}; model ${opts.model}` } : { available: false, authenticated: false, detail: `set ${spec.credentialEnv[0]} to use it` };
    },
    async complete(req): Promise<Completion> {
      const key = credential(spec, env);
      const started = Date.now();
      if (!key) return { ok: false, text: '', error: `no credential (${spec.credentialEnv[0]})`, ms: 0 };
      const r = await postJson(f, `${opts.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, { model: opts.model, max_tokens: req.maxTokens ?? 2048, ...(req.system ? { system: req.system } : {}), messages: [{ role: 'user', content: req.prompt }] }, req.timeoutMs ?? 180_000, key, req.signal);
      if (!r.ok) return { ok: false, text: '', error: r.error, failure: r.failure, ms: Date.now() - started };
      const text = (r.json?.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
      return answer(text, r.json.stop_reason, { raw: { id: r.json?.id, model: r.json?.model, stop: r.json?.stop_reason }, ms: Date.now() - started, usage: usageOf(r.json.usage?.input_tokens, r.json.usage?.output_tokens) });
    },
  };
}

export function openAICompatibleProvider(opts: { id: 'openai' | 'ollama'; baseUrl: string; model: string | null; env?: NodeJS.ProcessEnv; fetch?: Fetch }): ModelProvider {
  const spec = SPECS.find((s) => s.id === opts.id)!;
  const env = opts.env ?? process.env;
  const f = opts.fetch ?? fetch;
  const url = opts.baseUrl.replace(/\/+$/, '');
  const limitName = parseUrl(url)?.hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens';
  return {
    id: opts.id,
    title: spec.title,
    async availability() {
      if (!opts.model) return { available: false, authenticated: false, detail: `no model configured (setting providers.models.${opts.id})` };
      if (spec.credentialEnv.length && !credential(spec, env)) return { available: false, authenticated: false, detail: `set ${spec.credentialEnv[0]} to use it` };
      if (spec.location === 'local') {
        try {
          const res = await f(`${url}/models`, { redirect: 'manual', signal: AbortSignal.timeout(2000) });
          return res.ok ? { available: true, authenticated: true, detail: `${shown(url)} answered; model ${opts.model}` } : { available: false, authenticated: false, detail: `${shown(url)} answered HTTP ${res.status}` };
        } catch {
          return { available: false, authenticated: false, detail: `nothing is listening at ${shown(url)}` };
        }
      }
      return { available: true, authenticated: true, detail: `key found; model ${opts.model} at ${shown(url)}` };
    },
    async complete(req): Promise<Completion> {
      const key = credential(spec, env);
      const started = Date.now();
      if (!opts.model) return { ok: false, text: '', error: 'no model configured', ms: 0 };
      if (spec.credentialEnv.length && !key) return { ok: false, text: '', error: `no credential (${spec.credentialEnv[0]})`, ms: 0 };
      const messages = [...(req.system ? [{ role: 'system', content: req.system }] : []), { role: 'user', content: req.prompt }];
      const r = await postJson(f, `${url}/chat/completions`, key ? { authorization: `Bearer ${key}` } : {}, { model: opts.model, messages, [limitName]: req.maxTokens ?? 2048 }, req.timeoutMs ?? 180_000, key, req.signal);
      if (!r.ok) return { ok: false, text: '', error: r.error, failure: r.failure, ms: Date.now() - started };
      return answer(String(r.json.choices?.[0]?.message?.content ?? ''), r.json.choices?.[0]?.finish_reason, { raw: { model: r.json?.model, finish: r.json?.choices?.[0]?.finish_reason }, ms: Date.now() - started, usage: usageOf(r.json.usage?.prompt_tokens, r.json.usage?.completion_tokens) });
    },
  };
}

export function geminiProvider(opts: { model: string | null; env?: NodeJS.ProcessEnv; fetch?: Fetch; baseUrl?: string }): ModelProvider {
  const spec = SPECS.find((s) => s.id === 'gemini')!;
  const env = opts.env ?? process.env;
  const f = opts.fetch ?? fetch;
  return {
    id: 'gemini',
    title: spec.title,
    async availability() {
      if (!opts.model) return { available: false, authenticated: false, detail: 'no model configured (setting providers.models.gemini)' };
      return credential(spec, env) ? { available: true, authenticated: true, detail: `key found; model ${opts.model}` } : { available: false, authenticated: false, detail: `set ${spec.credentialEnv[0]} to use it` };
    },
    async complete(req): Promise<Completion> {
      const key = credential(spec, env);
      const started = Date.now();
      if (!opts.model) return { ok: false, text: '', error: 'no model configured', ms: 0 };
      if (!key) return { ok: false, text: '', error: `no credential (${spec.credentialEnv[0]})`, ms: 0 };
      const body = { contents: [{ role: 'user', parts: [{ text: req.prompt }] }], ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}), generationConfig: { maxOutputTokens: req.maxTokens ?? 2048 } };
      const r = await postJson(f, `${opts.baseUrl ?? 'https://generativelanguage.googleapis.com'}/v1beta/models/${encodeURIComponent(opts.model)}:generateContent`, { 'x-goog-api-key': key }, body, req.timeoutMs ?? 180_000, key, req.signal);
      if (!r.ok) return { ok: false, text: '', error: r.error, failure: r.failure, ms: Date.now() - started };
      const text = (r.json?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('');
      return answer(text, r.json.promptFeedback?.blockReason ?? r.json.candidates?.[0]?.finishReason, { raw: { finish: r.json?.candidates?.[0]?.finishReason }, ms: Date.now() - started, usage: usageOf(r.json.usageMetadata?.promptTokenCount, r.json.usageMetadata?.candidatesTokenCount, r.json.usageMetadata?.thoughtsTokenCount) });
    },
  };
}

export interface ProviderEntry {
  spec: ProviderSpec;
  provider: ModelProvider;
  model: string | null;
}

export function buildProviders(sys: Sys, opts: { env?: NodeJS.ProcessEnv; fetch?: Fetch; claude?: ModelProvider; models?: Record<string, string> } = {}): ProviderEntry[] {
  const settings = sys.settings().providers;
  const s = { ...settings, models: { ...settings.models, ...opts.models } };
  const model = (id: string) => s.models[id] ?? SPECS.find((x) => x.id === id)!.defaultModel;
  const common = { env: opts.env, fetch: opts.fetch };
  const localUrl = s.endpoints.ollama ?? 'http://127.0.0.1:11434/v1';
  return [
    { spec: SPECS[0], provider: opts.claude ?? claudeCliProvider(s.models['claude-code-headless'] ? { model: s.models['claude-code-headless'] } : {}), model: s.models['claude-code-headless'] ?? null },
    { spec: SPECS[1], provider: anthropicProvider({ ...common, model: model('anthropic')! }), model: model('anthropic') },
    { spec: SPECS[2], provider: openAICompatibleProvider({ ...common, id: 'openai', baseUrl: s.endpoints.openai ?? 'https://api.openai.com/v1', model: model('openai') }), model: model('openai') },
    { spec: SPECS[3], provider: geminiProvider({ ...common, model: model('gemini') }), model: model('gemini') },
    { spec: { ...SPECS[4], location: isLoopback(localUrl) ? 'local' : 'remote' }, provider: openAICompatibleProvider({ ...common, id: 'ollama', baseUrl: localUrl, model: model('ollama') }), model: model('ollama') },
  ];
}

export interface ProviderStatus {
  id: string;
  title: string;
  location: 'local' | 'remote';
  billing: ProviderSpec['billing'];
  model: string | null;
  enabled: boolean;
  allowedByPrivacy: boolean;
  status: 'VERIFIED' | 'FAILED' | 'UNVERIFIED';
  lastCheck: { ok: boolean; detail: string; at: string; model: string | null } | null;
  price: { input: number; output: number } | null;
}

export function providerStatus(sys: Sys, entries: ProviderEntry[]): ProviderStatus[] {
  const s = sys.settings().providers;
  return entries.map((e) => {
    const last = sys.db.get<any>('SELECT ok, detail, model, created_at FROM provider_checks WHERE provider_id=? ORDER BY model IS ? DESC, id DESC LIMIT 1', e.spec.id, e.model);
    return {
      id: e.spec.id, title: e.spec.title, location: e.spec.location, billing: e.spec.billing, model: e.model,
      enabled: !s.disabled.includes(e.spec.id), allowedByPrivacy: s.privacy === 'any' || e.spec.location === 'local',
      status: !last || last.model !== e.model ? 'UNVERIFIED' : last.ok ? 'VERIFIED' : 'FAILED',
      lastCheck: last ? { ok: !!last.ok, detail: last.detail, at: last.created_at, model: last.model } : null,
      price: s.prices[e.spec.id] ?? null,
    };
  });
}

const NOT_AVAILABLE = 'not available: ';
const CHECK_TOKENS = 1024;

export async function checkProvider(sys: Sys, entry: ProviderEntry): Promise<{ ok: boolean; detail: string; ms: number }> {
  const a = await entry.provider.availability();
  let ok = false;
  let detail = a.detail;
  let ms = 0;
  let usage: { inputTokens: number; outputTokens: number } | undefined;
  if (a.available && a.authenticated) {
    const r = await entry.provider.complete({ prompt: 'Reply with exactly the word OK and nothing else.', maxTokens: CHECK_TOKENS, timeoutMs: 120_000 });
    ms = r.ms;
    usage = r.usage;
    ok = r.ok && /\bok\b/i.test(r.text);
    detail = r.ok ? (ok ? `live call answered in ${r.ms} ms` : `answered, but not as asked: "${r.text.slice(0, 60)}"`) : `live call failed: ${r.error}`;
  } else detail = `${NOT_AVAILABLE}${a.detail}`;
  sys.db.run('INSERT INTO provider_checks (provider_id, model, ok, detail, ms, input_tokens, output_tokens, created_at) VALUES (?,?,?,?,?,?,?,?)', entry.spec.id, entry.model, ok ? 1 : 0, detail, ms, usage?.inputTokens ?? null, usage?.outputTokens ?? null, nowIso());
  emit(sys.db, 'provider.checked', entry.spec.id, { ok, detail });
  return { ok, detail, ms };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export async function selectProvider(sys: Sys, entries: ProviderEntry[], want: { id?: string; localOnly?: boolean } = {}): Promise<{ entry: ProviderEntry | null; reason: string; considered: { id: string; why: string }[] }> {
  const s = sys.settings().providers;
  const localOnly = want.localOnly || s.privacy !== 'any';
  const order = want.id ? [want.id] : [...s.preferred, ...entries.map((e) => e.spec.id).filter((id) => !s.preferred.includes(id))];
  const considered: { id: string; why: string }[] = [];
  const failing: { entry: ProviderEntry; why: string }[] = [];
  const choose = (entry: ProviderEntry, why: string) => {
    considered.push({ id: entry.spec.id, why });
    return { entry, reason: `${entry.spec.title}${entry.model ? ` (${entry.model})` : ''}`, considered };
  };
  for (const id of order) {
    const e = entries.find((x) => x.spec.id === id);
    if (!e) {
      considered.push({ id, why: 'unknown provider' });
      continue;
    }
    if (s.disabled.includes(id)) {
      considered.push({ id, why: 'switched off' });
      continue;
    }
    if (localOnly && e.spec.location !== 'local') {
      considered.push({ id, why: 'would send text off this machine; privacy is local-only' });
      continue;
    }
    const last = sys.db.get<{ ok: number; detail: string; created_at: string }>('SELECT ok, detail, created_at FROM provider_checks WHERE provider_id=? AND model IS ? ORDER BY id DESC LIMIT 1', id, e.model);
    const age = last ? Date.now() - Date.parse(last.created_at) : Infinity;
    const verified = !!last?.ok && age < DAY;
    if (!verified || e.spec.billing !== 'subscription') {
      const a = await e.provider.availability();
      if (!a.available || !a.authenticated) {
        considered.push({ id, why: a.detail });
        continue;
      }
    }
    if (last && !last.ok && age < HOUR && !last.detail.startsWith(NOT_AVAILABLE)) {
      failing.push({ entry: e, why: `its last live call failed (${last.detail})` });
      continue;
    }
    return choose(e, verified ? 'selected (verified by a live call in the last day)' : 'selected');
  }
  if (failing.length) return choose(failing[0].entry, `selected as the only one left, although ${failing[0].why}`);
  return { entry: null, reason: 'no provider is enabled, allowed and available', considered };
}

export async function chooseProvider(sys: Sys, want: { id?: string; model?: string } = {}, opts: Parameters<typeof buildProviders>[1] = {}): Promise<ModelProvider> {
  const target = want.model ? (want.id ?? sys.settings().providers.preferred[0]) : want.id;
  const { entry, reason, considered } = await selectProvider(sys, buildProviders(sys, { ...opts, models: want.model && target ? { [target]: want.model } : {} }), { id: target });
  if (entry) return entry.provider;
  const detail = `${reason} (${considered.map((c) => `${c.id}: ${c.why}`).join('; ')})`;
  return {
    id: 'none',
    title: 'Model provider',
    availability: async () => ({ available: false, authenticated: false, detail }),
    complete: async () => ({ ok: false, text: '', error: detail, ms: 0 }),
  };
}

export function costOf(sys: Sys, providerId: string, usage?: { inputTokens: number; outputTokens: number }): number | null {
  const p = sys.settings().providers.prices[providerId];
  if (!p || !usage) return null;
  return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1_000_000;
}
