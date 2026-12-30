import { LANGUAGES } from './languages';
import { masked } from './mask';

export interface Definition {
  name: string;
  kind: string;
  start: number;
  end: number;
  signature: string;
  depth: number;
  exported: boolean;
}

const LONGEST_SIGNATURE = 160;
const SIGNATURE_LINES = 12;
const LONGEST_LINE = 1000;
const DEEPEST = 8;
const PAIR: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
const HOLDS_OTHERS = new Set(['type', 'class', 'interface', 'namespace', 'implementation', 'enum']);
const A_TYPE_FOLLOWS = /(?:[^?]:|[|&<]|\bextends|\bis) ?$/;
const GOES_ON = /^\s*(?:[,.([|&?:]|=>|\{|as\b|satisfies\b|\[\])/;

type Place = [line: number, column: number];
interface Reach { end: number; body?: Place }

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0].replaceAll('\t', '    ').length;

function endOfBraces(lines: string[], goesOn: Set<number>, from: number): Reach {
  const open: string[] = [];
  let body: Place | undefined;
  let before = '';
  for (let i = from; i < lines.length; i++) {
    for (let at = 0; at < lines[i].length; at++) {
      const c = lines[i][at];
      if ('([{'.includes(c)) {
        if (c === '{' && !open.length && !A_TYPE_FOLLOWS.test(before)) body ??= [i, at];
        open.push(c);
      } else if (')]}'.includes(c)) {
        if (c !== '}' && open.at(-1) !== PAIR[c]) continue;
        if (c === '}' && !open.includes('{')) return { end: Math.max(from, i - 1), body };
        while (open.pop() !== PAIR[c]);
        if (c === '}' && !open.length && body && !GOES_ON.test(lines[i].slice(at + 1))) return { end: i, body };
      } else if (c === ';' && !open.length) return { end: i, body };
      if (c.trim()) before = (before + c).slice(-12);
      else if (!before.endsWith(' ')) before += ' ';
    }
    if (!open.length && !body && !goesOn.has(i) && lines[i].trim() && ended(lines, i)) return { end: i };
  }
  return body ? endOfBlock(lines, from, body) : { end: lines.length - 1 };
}

function ended(lines: string[], i: number): boolean {
  if (/(?:[=,(<|&?:+\-*.]|=>|\b(?:extends|implements|where))\s*$/.test(lines[i])) return false;
  const next = lines.slice(i + 1, i + 3).find((line) => line.trim());
  return !next || !/^\s*(?:[{|&?:.=>]|extends\b|implements\b|where\b|throws\b|->|\)|const\b\s*(?:noexcept)?\s*\{)/.test(next);
}

function firstLine(lines: string[], from: number, fits: (line: string) => boolean): number {
  for (let i = from; i < lines.length; i++) if (fits(lines[i])) return i;
  return lines.length - 1;
}

function endOfBlock(lines: string[], from: number, body?: Place): Reach {
  const own = indentOf(lines[from]);
  return { end: firstLine(lines, (body?.[0] ?? from) + 1, (line) => /^\s*\}/.test(line) && indentOf(line) <= own), body: body ?? [from, lines[from].length] };
}

function endOfFunction(lines: string[], from: number): Reach {
  const brace = lines[from].indexOf('{');
  return /\}\s*;?\s*$/.test(lines[from]) ? { end: from, body: [from, brace] } : endOfBlock(lines, from, brace < 0 ? undefined : [from, brace]);
}

function endOfHeader(lines: string[], goesOn: Set<number>, from: number): number {
  let round = 0;
  for (let i = from; i < lines.length; i++) {
    for (const c of lines[i]) {
      if ('([{'.includes(c)) round++;
      else if (')]}'.includes(c)) round--;
    }
    if (round <= 0 && !goesOn.has(i)) return i;
  }
  return lines.length - 1;
}

function endOfIndent(lines: string[], goesOn: Set<number>, from: number): Reach {
  const header = endOfHeader(lines, goesOn, from);
  const colon = /:\s*$/.exec(lines[header]);
  if (!colon) return { end: header };
  const start = indentOf(lines[from]);
  let end = header;
  for (let i = header + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (indentOf(lines[i]) <= start && !goesOn.has(i - 1)) break;
    end = i;
  }
  return { end, body: [header, colon.index] };
}

function endOfWord(lines: string[], from: number): Reach {
  const own = lines[from];
  if (!/^\s*(?:class|module|def)\b/.test(own) || /\bend\s*$/.test(own) || /^\s*def\s[^=]*\)?\s=\s/.test(own)) return { end: from };
  return { end: firstLine(lines, from + 1, (line) => /^\s*end\b/.test(line) && indentOf(line) <= indentOf(own)), body: [from, own.length] };
}

function signatureOf(real: string[], from: number, { end, body }: Reach): string {
  const [line, column] = body ?? [Math.min(end, from + SIGNATURE_LINES - 1), Infinity];
  const letters = [...[...real.slice(from, line), real[line].slice(0, column)].join(' ').replace(/\s+/g, ' ').trim()];
  return letters.length > LONGEST_SIGNATURE ? `${letters.slice(0, LONGEST_SIGNATURE - 1).join('')}…` : letters.join('');
}

export function definitionsIn(text: string, language: string): Definition[] {
  const { marks, ends, rules, above, hidden, shown } = LANGUAGES[language];
  const source = text.replace(/^\uFEFF/, ' ').replaceAll('\r\n', '\n');
  const real = source.split('\n');
  const { lines, goesOn } = masked(source, marks);
  const reach = {
    braces: (i: number) => endOfBraces(lines, goesOn, i),
    indent: (i: number) => endOfIndent(lines, goesOn, i),
    block: (i: number) => endOfFunction(lines, i),
    word: (i: number) => endOfWord(lines, i),
    semicolon: (i: number): Reach => ({ end: firstLine(lines, i, (line) => line.includes(';')) }),
  }[ends];
  const found: Definition[] = [];
  const open: Definition[] = [];
  const withoutBody = new Set<Definition>();
  for (let i = 0; i < lines.length; i++) {
    while (open.length && open.at(-1)!.end <= i) open.pop();
    const parent = open.at(-1);
    if ((parent && !HOLDS_OTHERS.has(parent.kind)) || open.length >= DEEPEST || !lines[i].trim() || lines[i].length > LONGEST_LINE || goesOn.has(i - 1)) continue;
    const rule = rules.find(({ pattern, member }) => (parent || !member) && pattern().test(lines[i]));
    if (!rule) continue;
    const name = rule.pattern().exec(lines[i])![1];
    const reached = reach(i);
    if (rule.withBody && !reached.body) continue;
    const before = found.at(-1);
    if (before?.name === name && before.depth === open.length && withoutBody.has(before)) {
      before.end = reached.end + 1;
      if (reached.body) withoutBody.delete(before);
      if (reached.end > i) open.push(before);
      continue;
    }
    let start = i;
    while (start > 0 && above.test(real[start - 1]) && !lines[start - 1].trim().endsWith(';')) start--;
    const definition: Definition = {
      name,
      kind: parent && rule.kind === 'function' ? 'method' : rule.kind,
      start: start + 1,
      end: reached.end + 1,
      signature: signatureOf(real, i, reached),
      depth: open.length,
      exported: shown ? shown.test(lines[i]) || !!parent : !hidden?.test(name),
    };
    if (ends === 'braces' && !reached.body && rule.kind !== 'constant') withoutBody.add(definition);
    found.push(definition);
    if (reached.end > i) open.push(definition);
  }
  return found;
}
