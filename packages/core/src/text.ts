export interface Frontmatter {
  data: Record<string, any>;
  body: string;
  hasFrontmatter: boolean;
  unread: string[];
}

const asJsonString = (text: string) =>
  text.replace(/\\(?:x([0-9a-f]{2})|U([0-9a-f]{8})|([\s\S]))/gi, (whole, short, long, one) => {
    const code = parseInt(short ?? long ?? '', 16);
    if (one) return '"\\/bfnrtu'.includes(one) ? whole : ' ';
    return code <= 0x10ffff ? JSON.stringify(String.fromCodePoint(code)).slice(1, -1) : ' ';
  });

function unquote(raw: string): string {
  const text = raw.trim();
  if (text.length < 2 || text[0] !== text[text.length - 1]) return text;
  if (text[0] === "'") return text.slice(1, -1).replace(/''/g, "'");
  if (text[0] !== '"') return text;
  try {
    return String(JSON.parse(asJsonString(text)));
  } catch {
    return text.slice(1, -1);
  }
}

const QUOTED = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')(?:\s+#.*)?$/;
const FLOW_ITEM = /\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+)/g;
const withoutComment = (text: string) => (/^["'[]/.test(text) ? text : text.replace(/(^|\s)#.*$/, '').trim());

function flowText(text: string): string {
  const quoted = /"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/y;
  let out = '';
  let itemStarts = true;
  for (let i = 0; i < text.length; ) {
    if (text[i] === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      continue;
    }
    quoted.lastIndex = i;
    const piece = (itemStarts && quoted.exec(text)?.[0]) || text[i];
    if (/\S/.test(piece)) itemStarts = /^[,[{]$/.test(piece);
    out += piece;
    i += piece.length;
  }
  return out.replace(/\s*\n\s*/g, ' ').trim();
}

function scalar(raw: string): string {
  const text = raw.trim();
  return unquote(QUOTED.exec(text)?.[1] ?? withoutComment(text));
}

const TOP_KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[\w.-]+)[ \t]*:\s*(.*)$/;
const ITEM = /^\s*-(?:\s+|$)/;

const BLANK = /^\s*(#|$)/;
export function parseFrontmatter(md: string): Frontmatter {
  const m = /^\uFEFF?---[ \t]*\r?\n(?:|([\s\S]*?)\r?\n)---[ \t]*(?:\r?\n|$)/.exec(md);
  if (!m) return { data: {}, body: md, hasFrontmatter: false, unread: [] };
  const data: Record<string, any> = {};
  const unread: string[] = [];
  const lines = (m[1] ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; ) {
    const line = lines[i++];
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const found = TOP_KEY.exec(line);
    if (!found) {
      unread.push(line);
      continue;
    }
    const key = unquote(found[1]);
    const value = withoutComment(found[2].trim());
    const block = /^[>|][+\-0-9]*(?:\s+#.*)?$/.test(value);
    const nested: string[] = [];
    while (i < lines.length && (/^\s+\S/.test(lines[i]) || (block && !lines[i].trim()) || (!value && (ITEM.test(lines[i]) || BLANK.test(lines[i]))))) nested.push(lines[i++]);
    const told = nested.filter((l) => !BLANK.test(l));
    if (Object.hasOwn(data, key)) unread.push(line);
    if (block) data[key] = nested.map((l) => l.trim()).join(value[0] === '>' ? ' ' : '\n').trim();
    else if (!value && told.length && told.every((l) => ITEM.test(l))) data[key] = told.map((l) => scalar(l.replace(ITEM, '')));
    else if (!value) data[key] = told.map((l) => l.trim()).join('\n');
    else {
      const lines = [value, ...nested.map((l) => l.trim())];
      const whole = value[0] === '[' ? flowText(lines.join('\n')) : lines.join(' ');
      const list = /^\[(.*)\]$/.exec(whole);
      data[key] = list ? [...list[1].matchAll(FLOW_ITEM)].map((item) => unquote(item[1])).filter(Boolean) : scalar(whole);
    }
  }
  return { data, body: md.slice(m[0].length), hasFrontmatter: true, unread };
}

export function decodeText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2))).swap16().toString('utf16le');
  return bytes.toString('utf8').replace(/^\ufeff/, '');
}

const UNSAFE_FOR_TERMINAL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
export const terminalText = (text: string) => text.replace(/\r\n/g, '\n').replace(UNSAFE_FOR_TERMINAL, '\ufffd');
export const terminalJson = (value: unknown) => JSON.stringify(value, null, 2).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const two = (n: number) => String(n).padStart(2, '0');
export function localTime(iso: string | null | undefined): string {
  const at = new Date(iso ?? '');
  if (Number.isNaN(at.getTime())) return '';
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

export const CODE_FILE = /\.(sh|bash|zsh|fish|ksh|csh|ps1|psm1|psd1|bat|cmd|command|vbs|vbe|wsf|wsh|hta|reg|scpt|applescript|awk|py|pyw|ipynb|js|mjs|cjs|jse|ts|mts|cts|tsx|jsx|rb|pl|pm|php|go|rs|java|jar|kt|kts|swift|lua|r|c|cc|cpp|h|hpp|cs|csx|fs|fsx|scala|groovy|gradle|clj|ex|exs|erl|jl|dart|nim|zig|tcl|lnk|url|desktop|service|plist|mk|exe|msi|dll|so|dylib|wasm)$/i;
export const LICENCE_FILE = /^(licen[cs]e|copying|unlicense)([-_.][a-z0-9.-]+)?$/i;
export const isLicenceOrNotice = (name: string) => LICENCE_FILE.test(name) || /^notice([-_.](md|txt|rst))?$/i.test(name);
export const isRepositoryLicence = (file: string) => file.startsWith('.upstream/') && LICENCE_FILE.test(file.slice('.upstream/'.length)) && !CODE_FILE.test(file);

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const TOKEN_WEIGHTS: [RegExp, number][] = [
  [/\p{Script=Ethiopic}+/gu, 2.2],
  [/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]+/gu, 0.9],
  [/[\p{Script=Khmer}\p{Script=Myanmar}]+/gu, 0.6],
  [/(?:(?![\x00-\x7f])\p{Script=Latin})+/gu, 1],
  [/(?:(?!\p{Script=Latin})[\p{L}\p{M}])+/gu, 0.4],
];

export const LONGEST_SMALL_STEP = 24;

export function estimateTokens(text: string): number {
  if (/^[\x00-\x7f]*$/.test(text)) return Math.ceil(text.length / 4);
  let rest = text;
  let tokens = 0;
  for (const [pattern, weight] of TOKEN_WEIGHTS) {
    rest = rest.replace(pattern, (letters) => {
      tokens += letters.length * weight;
      return '';
    });
  }
  return Math.ceil(tokens + rest.length / 4);
}

export function clipToTokens(text: string, max: number): string {
  if (estimateTokens(text) <= max) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(0, middle)) < max) low = middle;
    else high = middle - 1;
  }
  return `${text.slice(0, low).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

let segmenter: Intl.Segmenter | undefined;
export function splitWords(text: string): string[] {
  if (!UNSPACED.test(text)) return text.split(/\s+/).filter(Boolean);
  return text.split(/\s+/).flatMap((word) => (UNSPACED.test(word) ? [...(segmenter ??= new Intl.Segmenter('und', { granularity: 'word' })).segment(word)].filter((s) => s.isWordLike).map((s) => s.segment) : word ? [word] : []));
}

export const searchable = (text: string): string => (UNSPACED.test(text) ? splitWords(text).join(' ') : text);

export function toList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

export function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const A = new Set(a);
  const B = new Set(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
