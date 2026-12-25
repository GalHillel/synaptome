export interface Marks {
  line: string[];
  block: [string, string][];
  quotes: string[];
  long: string[];
  template?: boolean;
  regex?: boolean;
  char?: boolean;
}

export interface Masked { lines: string[]; goesOn: Set<number> }

const REGEX_CAN_FOLLOW = /(?:^|[=(,:;[{!&|?+\-*%~^]|=>|\b(?:return|typeof|case|in|of|do|else|void|throw|new|delete|await|yield))\s*$/;
const blank = (text: string) => text.replace(/[^\n]/g, ' ');
const QUOTE = '"';

const plainOf = new Map<Marks, RegExp>();
function plainText(marks: Marks): RegExp {
  const known = plainOf.get(marks);
  if (known) return known;
  const first = [...marks.line, ...marks.block.map(([open]) => open), ...marks.quotes, ...marks.long, '`', "'", '/', '{', '}'].map((mark) => mark[0]);
  const made = new RegExp(`[^${[...new Set(first)].map((c) => `\\u{${c.codePointAt(0)!.toString(16)}}`).join('')}]+`, 'uy');
  plainOf.set(marks, made);
  return made;
}

export function masked(text: string, marks: Marks): Masked {
  const out: string[] = [];
  const goesOn = new Set<number>();
  const templates: number[] = [];
  let depth = 0;
  let i = 0;
  const hide = (end: number) => {
    out.push(blank(text.slice(i, end)));
    i = end;
  };
  let [line, counted] = [0, 0];
  const lineAt = (position: number) => {
    for (let at = text.indexOf('\n', counted); at >= 0 && at < position; at = text.indexOf('\n', counted)) {
      line++;
      counted = at + 1;
    }
    return line;
  };
  const quoted = (end: number) => {
    const part = text.slice(i, end);
    for (let at = part.indexOf('\n'); at >= 0; at = part.indexOf('\n', at + 1)) goesOn.add(lineAt(i + at));
    out.push(part.length > 1 ? QUOTE + blank(part.slice(1, -1)) + (part.endsWith('\n') ? '\n' : QUOTE) : QUOTE);
    i = end;
  };
  const after = (mark: string, from: number) => {
    const at = text.indexOf(mark, from);
    return at < 0 ? text.length : at + mark.length;
  };
  const stringEnd = (quote: string) => {
    let end = i + 1;
    while (end < text.length && text[end] !== quote && text[end] !== '\n') end += text[end] === '\\' ? 2 : 1;
    return text[end] === quote ? end + 1 : Math.min(end, text.length);
  };
  const templateEnd = (from: number) => {
    let end = from;
    while (end < text.length) {
      if (text[end] === '\\') end += 2;
      else if (text[end] === '`') return end + 1;
      else if (text[end] === '$' && text[end + 1] === '{') {
        templates.push(depth++);
        return end + 2;
      } else end++;
    }
    return text.length;
  };
  const regexEnd = () => {
    let end = i + 1;
    let inClass = false;
    while (end < text.length && text[end] !== '\n') {
      if (text[end] === '\\') end++;
      else if (text[end] === '[') inClass = true;
      else if (text[end] === ']') inClass = false;
      else if (text[end] === '/' && !inClass) return end + 1;
      end++;
    }
    return i + 1;
  };
  const plain = plainText(marks);
  while (i < text.length) {
    plain.lastIndex = i;
    const run = plain.exec(text);
    if (run) {
      out.push(run[0]);
      i += run[0].length;
      continue;
    }
    const starts = (mark: string) => text.startsWith(mark, i);
    const comment = marks.line.find(starts);
    const block = marks.block.find(([open]) => starts(open));
    const long = marks.long.find(starts);
    const c = text[i];
    if (comment) {
      const end = text.indexOf('\n', i + comment.length);
      hide(end < 0 ? text.length : end);
    } else if (block) hide(after(block[1], i + block[0].length));
    else if (long) quoted(after(long, i + long.length));
    else if (marks.char && c === "'") {
      const letter = /^'(?:\\[^\n]{1,8}?|[^\\'\n])'/u.exec(text.slice(i, i + 12));
      if (letter) quoted(i + letter[0].length);
      else out.push(text[i++]);
    } else if (marks.quotes.includes(c) && !(c === "'" && marks.template && /[\p{L}\p{N}]/u.test(text[i - 1] ?? ''))) quoted(stringEnd(c));
    else if (marks.template && c === '`') quoted(templateEnd(i + 1));
    else if (marks.template && c === '}' && templates.length && templates.at(-1) === depth - 1) {
      depth = templates.pop()!;
      quoted(templateEnd(i + 1));
    } else if (marks.regex && c === '/' && REGEX_CAN_FOLLOW.test(out.slice(-40).join('').slice(-40))) {
      const end = regexEnd();
      if (end > i + 1) quoted(end);
      else out.push(text[i++]);
    } else {
      if (c === '{') depth++;
      if (c === '}') depth--;
      out.push(text[i++]);
    }
  }
  return { lines: out.join('').split('\n'), goesOn };
}
