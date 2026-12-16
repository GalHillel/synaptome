/**
 * A reader for the block-style YAML that catalog files use (Docker's MCP catalog `server.yaml`): nested maps, lists of
 * scalars or maps, quoted and plain scalars, flow lists `[a, b]`, block scalars `|` and `>`, full-line comments. No
 * anchors, aliases, tags, multi-document streams or flow maps; nothing is evaluated. It is data-only and never throws on
 * odd input: unknown shapes become strings, so the caller decides what is missing.
 */
interface Line { indent: number; text: string }

const unquote = (s: string): string => {
  const t = s.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return t;
};

function scalar(raw: string): unknown {
  const t = raw.trim();
  if (t === '' || t === '~' || t === 'null') return null;
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t.startsWith('[') && t.endsWith(']')) return t.slice(1, -1).split(',').map((x) => unquote(x)).filter((x) => x !== '');
  if (!/^["']/.test(t)) {
    // An inline comment needs a space before the hash: `a #b` is a comment, `a#b` is text.
    const hash = t.search(/\s#/);
    return hash >= 0 ? t.slice(0, hash).trim() : t;
  }
  return unquote(t);
}

const KEY = /^("[^"]*"|'[^']*'|[^\s"'#][^:]*?):(?:\s+(.*)|\s*)$/;

export function parseYamlLite(text: string): unknown {
  const lines: Line[] = [];
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(raw)) {
      lines.push({ indent: -1, text: '' }); // blank or comment: kept only for block scalars
      continue;
    }
    if (/^\s*---\s*$/.test(raw)) continue;
    lines.push({ indent: raw.length - raw.trimStart().length, text: raw.trim() });
  }
  let i = 0;
  const skipBlank = () => {
    while (i < lines.length && lines[i].indent < 0) i++;
  };
  const isItem = (l: Line) => l.text === '-' || l.text.startsWith('- ');

  function block(indent: number): unknown {
    skipBlank();
    if (i >= lines.length || lines[i].indent < indent) return null;
    return isItem(lines[i]) ? list(lines[i].indent) : map(lines[i].indent);
  }

  function blockScalar(style: string, parentIndent: number): string {
    const buf: string[] = [];
    let min = Infinity;
    const start = i;
    while (i < lines.length && (lines[i].indent < 0 || lines[i].indent > parentIndent)) {
      if (lines[i].indent >= 0) min = Math.min(min, lines[i].indent);
      i++;
    }
    for (let k = start; k < i; k++) buf.push(lines[k].indent < 0 ? '' : ' '.repeat(lines[k].indent - min) + lines[k].text);
    while (buf.length && buf[buf.length - 1] === '') buf.pop();
    return style.startsWith('>') ? buf.join(' ').replace(/\s+\n/g, '\n').trim() : buf.join('\n');
  }

  function value(rest: string | undefined, ownIndent: number): unknown {
    if (rest === undefined || rest.trim() === '') {
      skipBlank();
      if (i < lines.length && (lines[i].indent > ownIndent || (lines[i].indent === ownIndent && isItem(lines[i])))) return block(lines[i].indent);
      return null;
    }
    if (/^[|>][+-]?$/.test(rest.trim())) return blockScalar(rest.trim(), ownIndent);
    return scalar(rest);
  }

  function map(indent: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    while (true) {
      skipBlank();
      if (i >= lines.length || lines[i].indent !== indent || isItem(lines[i])) break;
      const m = KEY.exec(lines[i].text);
      i++;
      if (!m) continue; // not a key: ignored rather than guessed
      out[unquote(m[1])] = value(m[2], indent);
    }
    return out;
  }

  function list(indent: number): unknown[] {
    const out: unknown[] = [];
    while (true) {
      skipBlank();
      if (i >= lines.length || lines[i].indent !== indent || !isItem(lines[i])) break;
      const content = lines[i].text.slice(1).trimStart();
      if (content === '') {
        i++;
        out.push(block(indent + 1));
      } else if (KEY.test(content) && !/^["']/.test(content)) {
        // "- key: value" starts a map whose keys sit two columns in: rewrite the line in place and read that map.
        lines[i] = { indent: indent + (lines[i].text.length - content.length), text: content };
        out.push(map(lines[i].indent));
      } else {
        i++;
        out.push(scalar(content));
      }
    }
    return out;
  }

  return block(0);
}
