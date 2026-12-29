import type { Tokens } from './row';

type Used = Tokens & { longWrite: number | null };
interface Rate { input: number; shortWrite: number; longWrite: number; read: number; output: number }
interface Price extends Rate { long?: Rate & { over: number } }

export const PRICES_AS_OF = '2026-12-29';
export const PRICE_LISTS = ['https://platform.claude.com/docs/en/about-claude/pricing', 'https://developers.openai.com/api/docs/pricing'];

const FAST = 2;
const ONE_REGION = 1.1;
const SEARCH = 0.01;
const rate = (input: number, shortWrite: number, longWrite: number, read: number, output: number): Rate => ({ input, shortWrite, longWrite, read, output });
const longer = (over: number, usual: Rate, long: Rate): Price => ({ ...usual, long: { over, ...long } });
const doubled = (input: number, shortWrite: number, longWrite: number, read: number, output: number): Price =>
  longer(272_000, rate(input, shortWrite, longWrite, read, output), rate(input * 2, shortWrite * 2, longWrite * 2, read * 2, output * 1.5));

const FABLE_5_2 = rate(8, 10, 16, 0.2, 40);
const FABLE_5_1 = rate(10, 12.5, 20, 0.25, 50);
const FABLE_5 = rate(10, 12.5, 20, 1, 50);
const OPUS_5_5 = rate(4, 5, 8, 0.2, 20);
const OPUS_4_5 = rate(5, 6.25, 10, 0.5, 25);
const OPUS_4 = rate(15, 18.75, 30, 1.5, 75);
const SONNET_5_5 = rate(2, 2.5, 4, 0.1, 10);
const SONNET_4 = rate(3, 3.75, 6, 0.3, 15);

const PRICES = new Map<string, Price>(Object.entries({
  'claude-fable-5-2': FABLE_5_2, 'claude-mythos-5-2': FABLE_5_2, 'claude-fable-5-1': FABLE_5_1, 'claude-mythos-5-1': FABLE_5_1, 'claude-fable-5': FABLE_5, 'claude-mythos-5': FABLE_5,
  'claude-opus-5-6': OPUS_5_5, 'claude-opus-5-5': OPUS_5_5, 'claude-opus-5': OPUS_4_5, 'claude-opus-4-8': OPUS_4_5, 'claude-opus-4-7': OPUS_4_5, 'claude-opus-4-6': OPUS_4_5,
  'claude-opus-4-5': OPUS_4_5, 'claude-opus-4-1': OPUS_4, 'claude-opus-4': OPUS_4,
  'claude-sonnet-5-6': SONNET_5_5, 'claude-sonnet-5-5': SONNET_5_5, 'claude-sonnet-5': rate(2, 2.5, 4, 0.2, 10), 'claude-sonnet-4-6': SONNET_4, 'claude-sonnet-4-5': SONNET_4, 'claude-sonnet-4': SONNET_4,
  'claude-haiku-5-5': longer(100_000, rate(0.1, 0.125, 0.2, 0.01, 0.5), rate(0.5, 0.625, 1, 0.05, 2.5)), 'claude-haiku-4-5': rate(1, 1.25, 2, 0.1, 5),
  'gpt-6.3-astra': doubled(8, 10, 20, 0.4, 40), 'gpt-6.2-astra': doubled(8, 10, 20, 0.4, 40), 'gpt-6-astra': doubled(10, 12.5, 25, 1, 50),
  'gpt-6.2-sol': doubled(2, 2.5, 5, 0.1, 10), 'gpt-6.1-sol': doubled(2, 2.5, 5, 0.1, 10), 'gpt-6-sol': doubled(2, 2.5, 5, 0.2, 10),
  'gpt-6.1-terra': doubled(1, 1.25, 2.5, 0.05, 5), 'gpt-6-luna': doubled(0.1, 0.125, 0.25, 0.01, 0.5),
  'gpt-5.6-sol': doubled(5, 6.25, 12.5, 0.5, 30), 'gpt-5.6-terra': doubled(2, 2.5, 5, 0.2, 12), 'gpt-5.6-luna': doubled(0.2, 0.25, 0.5, 0.02, 1.2),
  'gpt-5.5': doubled(5, 5, 5, 0.5, 30), 'gpt-5.4': doubled(2.5, 2.5, 2.5, 0.25, 15), 'gpt-5.4-mini': rate(0.75, 0.75, 0.75, 0.075, 4.5), 'gpt-5.4-nano': rate(0.2, 0.2, 0.2, 0.02, 1.25),
  'gpt-5.3-codex': rate(1.75, 1.75, 1.75, 0.175, 14), 'gpt-5.2': rate(1.75, 1.75, 1.75, 0.175, 14), 'gpt-5.1': rate(1.25, 1.25, 1.25, 0.125, 10),
}));

export function costOf(model: string | null, used: Used, how: { speed?: unknown; inference_geo?: unknown; server_tool_use?: { web_search_requests?: unknown } } = {}): number | null {
  const price = PRICES.get((model ?? '').replace(/\[1m\]$/, '').replace(/-\d{8}$/, ''));
  if (!price) return null;
  const { long } = price;
  const { input, shortWrite, longWrite, read, output } = long && used.input + used.cacheRead + used.cacheWrite > long.over ? long : price;
  const kept = used.longWrite ?? 0;
  const tokens = used.input * input + used.cacheRead * read + (used.cacheWrite - kept) * shortWrite + kept * longWrite + used.output * output;
  const searches = Number(how.server_tool_use?.web_search_requests) || 0;
  return (tokens / 1_000_000) * (how.speed === 'fast' ? FAST : 1) * (how.inference_geo === 'us' ? ONE_REGION : 1) + searches * SEARCH;
}
