const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;

const unspaced = (text: string) => text.match(UNSPACED)?.length ?? 0;

export const wordsIn = (text: string) => (text.replace(UNSPACED, ' ').match(/\S+/g)?.length ?? 0) + Math.ceil(unspaced(text) / 2);

export function worthRouting(text: string): boolean {
  if (/^\/[\p{L}\p{N}_:.-]+(?=\s|$)/u.test(text)) return false;
  if (text.length >= 12 || unspaced(text) + (text.match(/\p{Script=Hangul}/gu)?.length ?? 0) >= 4) return true;
  return text.length >= 7 && /[^\x00-\u024f]/.test(text) && /\S\s+\S/.test(text);
}

export const KEEPS_LINE = ['kimi-code', 'qwen-code'];
