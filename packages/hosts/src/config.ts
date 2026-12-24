import { type Node, type ParseError, SyntaxKind, createScanner, findNodeAtLocation, parse as parseJsonc, parseTree, stripComments } from 'jsonc-parser';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { type YAMLMap, isMap, isScalar, parseDocument, stringify as stringifyYaml } from 'yaml';
import { OwnershipError, stableJson } from '@synaptome/ownership';

export type ConfigFormat = 'json' | 'jsonc' | 'toml' | 'yaml';
export interface EntryAddress {
  format: ConfigFormat;
  key: string[];
  name: string;
}

const BOM = '﻿';
const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

export function parseConfig(text: string, format: ConfigFormat, file = 'configuration'): Record<string, unknown> {
  const body = text.startsWith(BOM) ? text.slice(1) : text;
  if (!body.trim() || (format === 'jsonc' && !stripComments(body).trim())) return {};
  let value: unknown;
  try {
    if (format === 'toml') value = parseToml(body);
    else if (format === 'yaml') {
      const doc = parseDocument(body);
      if (doc.errors.length) throw doc.errors[0];
      value = doc.toJS() ?? {};
    } else {
      const errors: ParseError[] = [];
      value = parseJsonc(body, errors, { allowTrailingComma: format === 'jsonc', disallowComments: format === 'json' });
      if (errors.length) throw new Error(`syntax error at character ${errors[0].offset}`);
      if (value === undefined) value = {};
    }
  } catch (e: any) {
    throw new OwnershipError(`${file} is not valid ${format.toUpperCase()} (${String(e?.message ?? e).split('\n')[0]}); it was left exactly as it is`, file);
  }
  if (!isTable(value)) throw new OwnershipError(`${file} does not hold a table of settings at the top level; it was left exactly as it is`, file);
  return value;
}

function tableAt(root: Record<string, unknown>, key: string[], file: string): Record<string, unknown> | null {
  let at: unknown = root;
  if (!key.length) return root;
  for (const k of key) {
    if (!isTable(at)) throw new OwnershipError(`${file}: "${key.join('.')}" is not a table, so no entry can be added to it`, file);
    if (!Object.hasOwn(at, k) || at[k] === null) return null;
    at = at[k];
  }
  if (!isTable(at)) throw new OwnershipError(`${file}: "${key.join('.')}" is not a table, so no entry can be added to it`, file);
  return at;
}

export function readEntry(text: string, a: EntryAddress, file?: string): unknown {
  const table = tableAt(parseConfig(text, a.format, file), a.key, file ?? 'configuration');
  return table && Object.hasOwn(table, a.name) ? table[a.name] : undefined;
}

function without(root: Record<string, unknown>, a: EntryAddress): Record<string, unknown> {
  const copy = structuredClone(root);
  const trail: Record<string, unknown>[] = [copy];
  for (const k of a.key) {
    const next = trail.at(-1)![k];
    if (!isTable(next)) {
      if (next === null) delete trail.at(-1)![k];
      break;
    }
    trail.push(next);
  }
  if (trail.length === a.key.length + 1) delete trail.at(-1)![a.name];
  for (let i = trail.length - 1; i > 0; i--) if (!Object.keys(trail[i]).length) delete trail[i - 1][a.key[i - 1]];
  return copy;
}

function assertOnlyEntryChanged(before: string, after: string, a: EntryAddress, expected: unknown, file: string) {
  const b = parseConfig(before, a.format, file);
  const n = parseConfig(after, a.format, file);
  if (stableJson(without(b, a)) !== stableJson(without(n, a))) throw new OwnershipError(`${file}: the edit would have changed settings that are not Synaptome's, so nothing was written`, file);
  const entry = readEntry(after, a, file);
  if (stableJson(entry ?? null) !== stableJson(expected ?? null)) throw new OwnershipError(`${file}: the entry would not read back as written, so nothing was written`, file);
}

const indentUnit = (text: string) => /^([ \t]+)\S/m.exec(text)?.[1] ?? '  ';

const propsOf = (n: Node) => (n.children ?? []).filter((c) => c.type === 'property');
const treeOf = (body: string) => parseTree(body, [], { allowTrailingComma: true })!;
const lineIndent = (body: string, offset: number) => /[ \t]*$/.exec(/^[ \t]*/.exec(body.slice(body.lastIndexOf('\n', offset - 1) + 1))![0])![0];

function insertProperty(body: string, object: Node, name: string, value: unknown, eol: string): string {
  const unit = indentUnit(body);
  const own = lineIndent(body, object.offset);
  const first = propsOf(object)[0];
  const inner = first && body.slice(object.offset, first.offset).includes('\n') ? lineIndent(body, first.offset) : own + unit;
  const prop = `${inner}${JSON.stringify(name)}: ${JSON.stringify(value, null, unit).replace(/\n/g, eol + inner)}`;
  const open = object.offset + 1;
  if (!first) {
    const inside = body.slice(open, object.offset + object.length - 1);
    return inside.trim() ? `${body.slice(0, open)}${eol}${prop}${inside.startsWith('\n') || inside.startsWith('\r') ? '' : eol}${body.slice(open)}` : `${body.slice(0, open)}${eol}${prop}${eol}${own}${body.slice(open + inside.length)}`;
  }
  const rest = /^[ \t]*(\/\/[^\n]*|\/\*[^\n]*?\*\/[ \t]*)?\r?\n/.exec(body.slice(open));
  if (rest) return `${body.slice(0, open + rest[0].length)}${prop},${eol}${body.slice(open + rest[0].length)}`;
  return `${body.slice(0, open)}${JSON.stringify(name)}:${JSON.stringify(value)},${body.slice(open)}`;
}

function commaBetween(body: string, from: number, to: number): number {
  const scanner = createScanner(body.slice(from, to));
  for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) if (token === SyntaxKind.CommaToken) return from + scanner.getTokenOffset();
  return -1;
}

function cutOut(body: string, nodes: Node[], i: number, close: number): string {
  const start = nodes[i].offset;
  const end = start + nodes[i].length;
  const after = commaBetween(body, end, nodes[i + 1]?.offset ?? close);
  if (after >= 0) {
    const kept = body.slice(end, after).trim();
    const lead = /[ \t]*$/.exec(body.slice(0, start))![0].length;
    const ownLine = start === lead || body[start - lead - 1] === '\n';
    const tail = (ownLine && !kept && /^[ \t]*\r?\n/.exec(body.slice(after + 1))) || null;
    if (tail) return body.slice(0, start - lead) + body.slice(after + 1 + tail[0].length);
    return body.slice(0, start) + kept + body.slice(after + 1).replace(kept ? /(?!)/ : /^[ \t]+/, '');
  }
  const before = nodes[i - 1].offset + nodes[i - 1].length;
  const comma = commaBetween(body, before, start);
  const between = body.slice(before, comma) + body.slice(comma + 1, start);
  const rest = body.slice(end);
  const kept = !between.trim() ? '' : /^[ \t]*\r?\n/.test(rest) ? between.trimEnd() : between.replace(/[ \t]+$/, '');
  return body.slice(0, before) + kept + rest;
}

function deleteProperty(body: string, object: Node, name: string): string {
  const props = propsOf(object);
  const i = props.findIndex((p) => p.children?.[0]?.value === name);
  const p = props[i];
  if (props.length === 1) {
    const before = body.slice(object.offset + 1, p.offset);
    const after = body.slice(p.offset + p.length, object.offset + object.length - 1).replace(/^\s*,/, '');
    const kept = (before + after).trim();
    return body.slice(0, object.offset + 1) + (kept ? before.replace(/[ \t]+$/, '') + after.replace(/^[ \t]*\r?\n/, '') : '') + body.slice(object.offset + object.length - 1);
  }
  return cutOut(body, props, i, object.offset + object.length - 1);
}

const tomlBlock = (a: EntryAddress, value: unknown) => {
  let nested: any = { [a.name]: value };
  for (const k of [...a.key].reverse()) nested = { [k]: nested };
  return stringifyToml(nested).replace(/^(\[[^\]\n]+\]\n)+(?=\[)/, '').trim();
};

function yamlLines(name: string, value: unknown, indent: string, eol: string): string {
  return stringifyYaml({ [name]: value }, { lineWidth: 0, indent: 2 }).trimEnd().split('\n').map((l) => (l ? indent + l : l)).join(eol) + eol;
}
const lineStart = (body: string, at: number) => body.lastIndexOf('\n', at - 1) + 1;
const nextLine = (body: string, at: number) => (body.indexOf('\n', at) < 0 ? body.length : body.indexOf('\n', at) + 1);
const rangeOf = (n: any): [number, number] => [n.range[0], n.range[1]];
const pairAt = (map: YAMLMap, key: string): any => map.items.find((i: any) => String(i.key?.value ?? i.key) === key);
const nest = (path: string[], value: unknown) => path.reduceRight<unknown>((v, k) => ({ [k]: v }), value);

function insertYaml(body: string, path: string[], value: unknown, eol: string): string {
  const root = parseDocument(body).contents;
  const atEnd = (indent: string) => `${body}${body && !body.endsWith('\n') ? eol : ''}${yamlLines(path[0], nest(path.slice(1), value), indent, eol)}`;
  if (root == null || (isScalar(root) && root.value === null)) return atEnd('');
  let map: unknown = root;
  let below = -1;
  for (let depth = 0; isMap(map); depth++) {
    const pair = pairAt(map as YAMLMap, path[depth]);
    const rest = nest(path.slice(depth + 1), value);
    if (!pair && map.flow) {
      const open = map.range![0] + 1;
      return `${body.slice(0, open)}${JSON.stringify(path[depth])}: ${JSON.stringify(rest)}${map.items.length ? ', ' : ''}${body.slice(open)}`;
    }
    if (!pair) {
      const first = rangeOf((map.items[0] as any).key)[0];
      const indent = body.slice(lineStart(body, first), first);
      if (indent.trim()) break;
      return depth ? body.slice(0, below) + yamlLines(path[depth], rest, indent, eol) + body.slice(below) : atEnd(indent);
    }
    const [start, end] = rangeOf(pair.key);
    below = nextLine(body, end);
    if (pair.value == null || (isScalar(pair.value) && pair.value.value === null && pair.value.range![0] === pair.value.range![1])) {
      const lead = body.slice(0, below).endsWith('\n') ? '' : eol;
      return body.slice(0, below) + lead + yamlLines(path[depth + 1], nest(path.slice(depth + 2), value), `${' '.repeat(start - lineStart(body, start))}  `, eol) + body.slice(below);
    }
    map = pair.value;
  }
  throw new Error(`"${path.slice(0, -1).join('.')}" is not a block or a { } table`);
}

function removeYaml(body: string, path: string[], keep: number): string {
  const maps: YAMLMap[] = [parseDocument(body).contents as YAMLMap];
  for (const k of path.slice(0, -1)) maps.push(pairAt(maps.at(-1)!, k).value);
  const span = (depth: number): [number, number] => {
    const map = maps[depth];
    const i = map.items.indexOf(pairAt(map, path[depth]));
    const pair: any = map.items[i];
    const [start] = rangeOf(pair.key);
    const end = pair.value ? rangeOf(pair.value)[1] : rangeOf(pair.key)[1];
    if (!map.flow) return [lineStart(body, start), nextLine(body, start + body.slice(start, end).trimEnd().length)];
    if (i + 1 < map.items.length) return [start, rangeOf((map.items[i + 1] as any).key)[0]];
    return i ? [rangeOf((map.items[i - 1] as any).value ?? (map.items[i - 1] as any).key)[1], end] : [start, end];
  };
  let depth = path.length - 1;
  while (depth > keep && maps[depth].items.length === 1) {
    const [from, to] = span(depth);
    const parent: any = pairAt(maps[depth - 1], path[depth - 1]);
    if (/#/.test(body.slice(rangeOf(parent.key)[1], from) + body.slice(to, Math.max(to, parent.value.range[2])))) break;
    depth--;
  }
  const [from, to] = span(depth);
  return body.slice(0, from) + body.slice(to);
}

function tomlHeader(line: string): string[] | null {
  if (!/^\s*\[/.test(line)) return null;
  const path: string[] = [];
  try {
    for (let at: any = parseToml(line); isTable(at) && Object.keys(at).length; ) {
      const [k] = Object.keys(at);
      path.push(k);
      at = Array.isArray(at[k]) ? (at[k] as unknown[])[0] : at[k];
    }
  } catch {
    return null;
  }
  return path;
}

const linesOf = (body: string) => body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const isHeaderOf = (line: string, path: string[]) => !/^\s*\[\[/.test(line) && stableJson(tomlHeader(line)) === stableJson(path);
const namesValue = (line: string, name: string) => {
  try {
    return Object.keys(parseToml(line)).join() === name && !tomlHeader(line);
  } catch {
    return false;
  }
};

function insertTomlValue(body: string, a: EntryAddress, value: unknown, eol: string): string | null {
  const lines = linesOf(body);
  const at = lines.findIndex((line) => isHeaderOf(line, a.key));
  if (at < 0) return null;
  const head = lines[at].endsWith('\n') ? lines[at] : lines[at] + eol;
  return [...lines.slice(0, at), head, stringifyToml({ [a.name]: value }).trimEnd() + eol, ...lines.slice(at + 1)].join('');
}

function removeTomlValue(body: string, a: EntryAddress, keep: number): string | null {
  const lines = linesOf(body);
  const at = lines.findIndex((line) => isHeaderOf(line, a.key));
  if (at < 0) return null;
  const until = lines.findIndex((line, i) => i > at && tomlHeader(line));
  const end = until < 0 ? lines.length : until;
  const mine = lines.findIndex((line, i) => i > at && i < end && namesValue(line, a.name));
  if (mine < 0) return null;
  const alone = keep < a.key.length && lines.slice(at + 1, end).every((line, i) => at + 1 + i === mine || !line.trim());
  if (!alone) return [...lines.slice(0, mine), ...lines.slice(mine + 1)].join('');
  return [...lines.slice(0, at > 0 && !lines[at - 1].trim() ? at - 1 : at), ...lines.slice(end)].join('');
}

function removeTomlItem(body: string, a: ListAddress, n: number): string | null {
  const lines = linesOf(body);
  const starts = lines.flatMap((line, i) => (/^\s*\[\[/.test(line) && stableJson(tomlHeader(line)) === stableJson(a.key) ? [i] : []));
  if (starts[n] === undefined) return null;
  const from = starts[n];
  let end = lines.findIndex((line, i) => i > from && tomlHeader(line) && (starts.includes(i) || !a.key.every((k, d) => tomlHeader(line)![d] === k)));
  if (end < 0) end = lines.length;
  while (end > from + 1 && /^\s*(#.*)?\s*$/.test(lines[end - 1])) end--;
  return [...lines.slice(0, from > 0 && !lines[from - 1].trim() ? from - 1 : from), ...lines.slice(end)].join('');
}

function removeToml(body: string, path: string[]): string | null {
  const lines = linesOf(body);
  const out: string[] = [];
  let found = false;
  for (let i = 0; i < lines.length; ) {
    const header = tomlHeader(lines[i]);
    if (!header || path.some((k, n) => header[n] !== k)) {
      out.push(lines[i++]);
      continue;
    }
    found = true;
    let end = i + 1;
    while (end < lines.length && !tomlHeader(lines[end])) end++;
    while (end < lines.length ? /^\s*(#.*)?\s*$/.test(lines[end - 1]) : /^\s*#/.test(lines[end - 1])) end--;
    if (out.length && !out.at(-1)!.trim()) out.pop();
    i = end;
  }
  return found ? out.join('') : null;
}

export interface TextEdit { removed: string; inserted: string; atEnd: boolean }
export function editBetween(before: string, after: string): TextEdit & { at: number } {
  let head = 0;
  while (head < before.length && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < Math.min(before.length, after.length) - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { at: head, removed: before.slice(head, before.length - tail), inserted: after.slice(head, after.length - tail), atEnd: !tail };
}
export function undoEdit(text: string, e: TextEdit): string | null {
  const at = text.indexOf(e.inserted);
  if (at < 0 || text.indexOf(e.inserted, at + 1) >= 0) return null;
  const tail = text.slice(at + e.inserted.length);
  return e.atEnd === !tail ? text.slice(0, at) + e.removed + tail : null;
}

export function existingLevels(text: string, format: ConfigFormat, key: string[], file?: string): number {
  let at: unknown = parseConfig(text, format, file);
  let n = 0;
  for (const k of key) {
    if (!isTable(at) || !Object.hasOwn(at, k) || at[k] === null) break;
    at = at[k];
    n++;
  }
  return n;
}

const byHand = (a: EntryAddress, value: unknown) => (a.format === 'toml' ? tomlBlock(a, value) : a.format === 'yaml' ? yamlLines(a.key[0] ?? a.name, nest([...a.key, a.name].slice(1), value), '', '\n').trimEnd() : JSON.stringify(nest([...a.key, a.name], value), null, 2));

export function addEntry(text: string, a: EntryAddress, value: unknown, file = 'configuration'): string {
  if (readEntry(text, a, file) !== undefined) throw new OwnershipError(`${file} already has an entry "${a.name}"; it was left as it is`, file);
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const path = [...a.key, a.name];
  try {
    let next: string;
    if (a.format === 'toml') next = (isTable(value) ? null : insertTomlValue(body, a, value, eol)) ?? body + (!body.trim() ? '' : body.endsWith('\n') ? eol : eol + eol) + tomlBlock(a, value).replace(/\n/g, eol) + eol;
    else if (a.format === 'yaml') next = insertYaml(body, path, value, eol);
    else {
      const source = parseTree(body, [], { allowTrailingComma: true }) ? body : `${body.trim() ? body.replace(/\r?\n?$/, eol) : ''}{}${eol}`;
      let depth = a.key.length;
      while (depth > 0 && findNodeAtLocation(treeOf(source), path.slice(0, depth))?.type !== 'object') depth--;
      const object = depth ? findNodeAtLocation(treeOf(source), path.slice(0, depth))! : treeOf(source);
      if (propsOf(object).some((p) => p.children?.[0]?.value === path[depth])) throw new Error(`"${path.slice(0, depth + 1).join('.')}" is not a table`);
      next = insertProperty(source, object, path[depth], nest(path.slice(depth + 1), value), eol);
    }
    next = bom + next;
    assertOnlyEntryChanged(text, next, a, value, file);
    return next;
  } catch {
    throw new OwnershipError(`${file}: Synaptome cannot add to "${a.key.join('.')}" in the form it is written here. The file is valid and was left exactly as it is. Add this by hand, then connect again:\n${byHand(a, value)}`, file);
  }
}

export function removeEntry(text: string, a: EntryAddress, file = 'configuration', keep = 0): string {
  if (readEntry(text, a, file) === undefined) return text;
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const path = [...a.key, a.name];
  let next: string | null = null;
  try {
    if (a.format === 'toml') next = removeToml(body, path) ?? removeTomlValue(body, a, keep);
    else if (a.format === 'yaml') next = removeYaml(body, path, keep);
    else {
      const nodeAt = (n: number) => (n ? findNodeAtLocation(treeOf(body), a.key.slice(0, n))! : treeOf(body));
      const onlyOurs = (n: Node) => {
        const [p, more] = propsOf(n);
        return !more && !/[^\s,]/.test(body.slice(n.offset + 1, p.offset) + body.slice(p.offset + p.length, n.offset + n.length - 1));
      };
      let depth = a.key.length;
      while (depth > keep && onlyOurs(nodeAt(depth))) depth--;
      next = deleteProperty(body, nodeAt(depth), path[depth]);
    }
    if (next != null) assertOnlyEntryChanged(text, bom + next, a, undefined, file);
  } catch {
    next = null;
  }
  if (next == null) throw new OwnershipError(`${file}: the entry "${a.name}" was rewritten since it was added, in a form Synaptome cannot take out; remove it by hand`, file);
  return bom + next;
}

export function undoEntry(text: string, e: TextEdit, a: EntryAddress, file = 'configuration'): string | null {
  const next = undoEdit(text, e);
  try {
    if (next != null) assertOnlyEntryChanged(text, next, a, undefined, file);
    return next;
  } catch {
    return null;
  }
}

export interface ListAddress { format: 'json' | 'jsonc' | 'toml'; key: string[] }

function listAt(root: Record<string, unknown>, key: string[], file: string): unknown[] | null {
  const table = tableAt(root, key.slice(0, -1), file);
  const v = table && Object.hasOwn(table, key.at(-1)!) ? table[key.at(-1)!] : null;
  if (v == null) return null;
  if (!Array.isArray(v)) throw new OwnershipError(`${file}: "${key.join('.')}" is not a list, so nothing can be added to it`, file);
  return v;
}
export const listItems = (text: string, a: ListAddress, file = 'configuration'): unknown[] => listAt(parseConfig(text, a.format, file), a.key, file) ?? [];
export const hasItem = (text: string, a: ListAddress, item: unknown, file?: string): boolean => listItems(text, a, file).some((x) => stableJson(x) === stableJson(item));

export function addItem(text: string, a: ListAddress, item: Record<string, unknown>, file = 'configuration'): string {
  if (hasItem(text, a, item, file)) throw new OwnershipError(`${file} already has this handler`, file);
  const name = a.key.at(-1)!;
  const table = { format: a.format, key: a.key.slice(0, -1), name } as EntryAddress;
  const current = listAt(parseConfig(text, a.format, file), a.key, file);
  if (a.format === 'toml') {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const after = `${text}${!text.trim() ? '' : text.endsWith('\n') ? eol : eol + eol}${tomlBlock(table, [item]).replace(/\n/g, eol)}${eol}`;
    try {
      return checkedList(text, after, a, [...(current ?? []), item], file);
    } catch {
      throw new OwnershipError(`${file}: Synaptome cannot add to "${a.key.join('.')}" in the form it is written here. The file is valid and was left exactly as it is. Add this by hand, then connect again:\n${byHand(table, [item])}`, file);
    }
  }
  if (!current) return addEntry(text, table, [item], file);
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const node = findNodeAtLocation(treeOf(body), a.key)!;
  const unit = indentUnit(body);
  const own = lineIndent(body, node.offset);
  const last = node.children?.at(-1);
  const open = node.offset + 1;
  const inner = last && body.slice(node.offset, last.offset).includes('\n') ? lineIndent(body, last.offset) : own + unit;
  const lines = `${inner}${JSON.stringify(item, null, unit).replace(/\n/g, eol + inner)}`;
  const next = last ? `${body.slice(0, last.offset + last.length)},${eol}${lines}${body.slice(last.offset + last.length)}` : `${body.slice(0, open)}${eol}${lines}${eol}${own}${body.slice(node.offset + node.length - 1)}`;
  return checkedList(text, bom + next, a, [...current, item], file);
}

export function removeItem(text: string, a: ListAddress, item: unknown, file = 'configuration', keep = 0): string {
  const current = listItems(text, a, file);
  const i = current.findIndex((x) => stableJson(x) === stableJson(item));
  if (i < 0) return text;
  if (a.format === 'toml') {
    const next = removeTomlItem(text, a, i);
    if (next == null) throw new OwnershipError(`${file}: the handler was rewritten since it was added, in a form Synaptome cannot take out; remove it by hand`, file);
    return checkedList(text, next, a, current.length > 1 ? current.filter((_, n) => n !== i) : undefined, file);
  }
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const list = findNodeAtLocation(treeOf(body), a.key)!;
  const items = list.children!;
  const around = body.slice(list.offset + 1, items[0].offset) + body.slice(items.at(-1)!.offset + items.at(-1)!.length, list.offset + list.length - 1);
  if (current.length === 1 && keep < a.key.length && !/[^\s,]/.test(around)) return removeEntry(text, { format: a.format, key: a.key.slice(0, -1), name: a.key.at(-1)! }, file, keep);
  const close = list.offset + list.length - 1;
  const [first] = items;
  const alone = commaBetween(body, first.offset + first.length, close);
  const next = items.length > 1
    ? cutOut(body, items, i, close)
    : /[^\s,]/.test(around)
      ? body.slice(0, first.offset) + (alone < 0 ? body.slice(first.offset + first.length) : body.slice(first.offset + first.length, alone) + body.slice(alone + 1))
      : body.slice(0, list.offset + 1) + body.slice(close);
  return checkedList(text, bom + next, a, current.filter((_, n) => n !== i), file);
}

export function undoItem(text: string, e: TextEdit, a: ListAddress, item: unknown, file = 'configuration'): string | null {
  const next = undoEdit(text, e);
  const left = listItems(text, a, file).filter((x) => stableJson(x) !== stableJson(item));
  try {
    if (next == null || stableJson(listItems(next, a, file)) !== stableJson(left)) return null;
    const table: EntryAddress = { format: a.format, key: a.key.slice(0, -1), name: a.key.at(-1)! };
    assertOnlyEntryChanged(text, next, table, readEntry(next, table, file), file);
    return next;
  } catch {
    return null;
  }
}

function checkedList(before: string, after: string, a: ListAddress, expected: unknown[] | undefined, file: string) {
  assertOnlyEntryChanged(before, after, { format: a.format, key: a.key.slice(0, -1), name: a.key.at(-1)! }, expected, file);
  return after;
}
