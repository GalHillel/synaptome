import { type Node, type ParseError, findNodeAtLocation, parse as parseJsonc, parseTree } from 'jsonc-parser';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { parseDocument, stringify as stringifyYaml } from 'yaml';
import { OwnershipError, stableJson } from '@synaptome/ownership';

/**
 * Adding, reading and removing ONE entry in a host's configuration file, in the file's own format, without disturbing
 * anything else in it: comments, key order, indentation and line endings stay as the person wrote them.
 *
 * The safety rule is checked, not assumed: after every edit the file is parsed again, and the edit is refused unless
 * everything except the one entry is exactly what it was (`assertOnlyEntryChanged`). A format library with a defect, or
 * a file shape nobody thought of, therefore ends in an error and an untouched file, never in lost configuration.
 */

export type ConfigFormat = 'json' | 'jsonc' | 'toml' | 'yaml';
export interface EntryAddress {
  format: ConfigFormat;
  /** Path of the table that holds the entries, for example ["mcpServers"] or ["mcp", "servers"]. */
  key: string[];
  name: string;
}

const BOM = '﻿';
const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

/** The file as plain data. An empty file is an empty table; anything that does not parse, or is not a table, is an error. */
export function parseConfig(text: string, format: ConfigFormat, file = 'configuration'): Record<string, unknown> {
  const body = text.startsWith(BOM) ? text.slice(1) : text;
  if (!body.trim()) return {};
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
      if (value === undefined) value = {}; // only comments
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

/** The data without the entry, and without parent tables that are empty once it is gone. */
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

/** One level of indentation as the file already uses it. */
const indentUnit = (text: string) => /^([ \t]+)\S/m.exec(text)?.[1] ?? '  ';

/* JSON and JSONC are edited as text at positions taken from the syntax tree. A formatter would re-indent the
 * neighbouring entries and move the person's comments; here no byte outside the inserted property changes. */

const propsOf = (n: Node) => (n.children ?? []).filter((c) => c.type === 'property');
const treeOf = (body: string) => parseTree(body, [], { allowTrailingComma: true })!;
const lineIndent = (body: string, offset: number) => /[ \t]*$/.exec(/^[ \t]*/.exec(body.slice(body.lastIndexOf('\n', offset - 1) + 1))![0])![0];

/** Inserts `"name": value` as the first property of an object, so whatever follows (comments included) stays put. */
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
  // After the rest of the opening line when that holds only a comment, else right after the brace.
  const rest = /^[ \t]*(\/\/[^\n]*|\/\*[^\n]*?\*\/[ \t]*)?\r?\n/.exec(body.slice(open));
  if (rest) return `${body.slice(0, open + rest[0].length)}${prop},${eol}${body.slice(open + rest[0].length)}`;
  return `${body.slice(0, open)}${JSON.stringify(name)}:${JSON.stringify(value)},${body.slice(open)}`; // written on one line: stay on it
}

/** Takes one property out again, with the comma and the line it occupied. */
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
  let start = p.offset;
  let end = p.offset + p.length;
  const comma = /^\s*,/.exec(body.slice(end));
  if (comma) end += comma[0].length;
  else start = props[i - 1].offset + props[i - 1].length; // last of several: its separator is the comma before it
  const lead = /[ \t]*$/.exec(body.slice(0, start))![0];
  const tail = /^[ \t]*\r?\n/.exec(body.slice(end));
  if (comma && tail && (start - lead.length === 0 || body[start - lead.length - 1] === '\n')) {
    start -= lead.length;
    end += tail[0].length;
  }
  return body.slice(0, start) + body.slice(end);
}

const tomlBlock = (a: EntryAddress, value: unknown) => {
  let nested: any = { [a.name]: value };
  for (const k of [...a.key].reverse()) nested = { [k]: nested };
  // Headers for tables that hold nothing but our entry are left out, so an existing [parent] table is never repeated.
  return stringifyToml(nested).replace(/^(\[[^\]\n]+\]\n)+(?=\[)/, '').trim();
};

/** The entry as text under its table, for block-style YAML: inserted and removed as lines, so nothing else is re-written. */
function yamlLines(name: string, value: unknown, indent: string, eol: string): string {
  return stringifyYaml({ [name]: value }, { lineWidth: 0, indent: 2 }).trimEnd().split('\n').map((l) => (l ? indent + l : l)).join(eol) + eol;
}
/** Where the lines under a top-level key begin, and their indentation; null for any other shape (flow style, anchors). */
function yamlTable(body: string, key: string[]): { at: number; indent: string } | null {
  if (key.length !== 1) return null;
  const m = new RegExp(`^${key[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:[ \\t]*(#[^\\n]*)?\\r?\\n`, 'm').exec(body);
  if (!m) return null;
  const at = m.index + m[0].length;
  const next = /^([ \t]*)[^\s#]/m.exec(body.slice(at));
  return { at, indent: next?.[1] || '  ' };
}

export function addEntry(text: string, a: EntryAddress, value: Record<string, unknown>, file = 'configuration'): string {
  if (readEntry(text, a, file) !== undefined) throw new OwnershipError(`${file} already has an entry "${a.name}"; it was left as it is`, file);
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  let next: string;
  if (a.format === 'toml') {
    const sep = !body.trim() ? '' : body.endsWith('\n') ? eol : eol + eol;
    next = body + sep + tomlBlock(a, value).replace(/\n/g, eol) + eol;
  } else if (a.format === 'yaml') {
    const table = yamlTable(body, a.key);
    const has = !!tableAt(parseConfig(body, 'yaml', file), a.key, file);
    if (table) next = body.slice(0, table.at) + yamlLines(a.name, value, table.indent, eol) + body.slice(table.at);
    else if (!has && a.key.length === 1) next = `${body}${body && !body.endsWith('\n') ? eol : ''}${a.key[0]}:${eol}${yamlLines(a.name, value, '  ', eol)}`;
    else {
    const doc = parseDocument(body);
    if (doc.contents == null) doc.contents = doc.createNode({}) as any;
    doc.setIn([...a.key, a.name], doc.createNode(value));
    next = doc.toString({ lineWidth: 0, indent: Math.max(2, Math.min(8, indentUnit(body).length)) }).replace(/\r?\n/g, eol);
    }
  } else {
    // A file with only comments keeps them; the object goes after them.
    const source = parseTree(body, [], { allowTrailingComma: true }) ? body : `${body.trim() ? body.replace(/\r?\n?$/, eol) : ''}{}${eol}`;
    const path = [...a.key, a.name];
    let depth = a.key.length;
    while (depth > 0 && findNodeAtLocation(treeOf(source), path.slice(0, depth))?.type !== 'object') depth--;
    const object = depth ? findNodeAtLocation(treeOf(source), path.slice(0, depth))! : treeOf(source);
    const nested = path.slice(depth + 1).reduceRight<unknown>((v, k) => ({ [k]: v }), value);
    if (propsOf(object).some((p) => p.children?.[0]?.value === path[depth])) throw new OwnershipError(`${file}: "${path.slice(0, depth + 1).join('.')}" is not a table, so no entry can be added to it`, file);
    next = insertProperty(source, object, path[depth], nested, eol);
  }
  next = bom + next;
  assertOnlyEntryChanged(text, next, a, value, file);
  return next;
}

export function removeEntry(text: string, a: EntryAddress, file = 'configuration'): string {
  const current = readEntry(text, a, file);
  if (current === undefined) return text;
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  let next: string;
  if (a.format === 'toml') {
    // The block as Synaptome writes it, with the blank line before it; a hand-edited block is never guessed at.
    const block = tomlBlock(a, current).replace(/\n/g, eol);
    const at = body.lastIndexOf(block);
    if (at < 0) throw new OwnershipError(`${file}: the entry "${a.name}" was reformatted since it was added; remove it by hand`, file);
    const head = body.slice(0, at);
    const tail = body.slice(at + block.length).replace(/^\r?\n/, '');
    next = (head.trim() ? head.replace(/(\r?\n)\r?\n$/, '$1') : '') + tail;
  } else if (a.format === 'yaml' && yamlTable(body, a.key) && body.includes(yamlLines(a.name, current, yamlTable(body, a.key)!.indent, eol))) {
    const table = yamlTable(body, a.key)!;
    const lines = yamlLines(a.name, current, table.indent, eol);
    next = body.replace(lines, () => '');
    const left = tableAt(parseConfig(next, 'yaml', file) as any, [], file) as any;
    if (left[a.key[0]] === null) next = next.replace(`${a.key[0]}:${eol}`, () => ''); // the table was made for this entry
  } else if (a.format === 'yaml') {
    const doc = parseDocument(body);
    doc.deleteIn([...a.key, a.name]);
    for (let n = a.key.length; n > 0; n--) {
      const node: any = doc.getIn(a.key.slice(0, n));
      if (node?.items && !node.items.length) doc.deleteIn(a.key.slice(0, n));
    }
    const empty = !Object.keys((doc.toJS() as object) ?? {}).length;
    next = empty ? (doc.commentBefore ? `${doc.commentBefore.split('\n').map((l) => `#${l}`).join(eol)}${eol}` : '') : doc.toString({ lineWidth: 0, indent: Math.max(2, Math.min(8, indentUnit(body).length)) }).replace(/\r?\n/g, eol);
  } else {
    // The highest table that holds nothing but this entry goes with it.
    let depth = a.key.length;
    const nodeAt = (n: number) => (n ? findNodeAtLocation(treeOf(body), a.key.slice(0, n))! : treeOf(body));
    while (depth > 0 && propsOf(nodeAt(depth)).length === 1) depth--;
    next = deleteProperty(body, nodeAt(depth), [...a.key, a.name][depth]);
  }
  next = bom + next;
  assertOnlyEntryChanged(text, next, a, undefined, file);
  return next;
}

/* Lists (hook files keep a list of handlers per event): one item is appended, and removed again by its exact value. */

export interface ListAddress { format: 'json' | 'jsonc'; key: string[] }

function listAt(root: Record<string, unknown>, key: string[], file: string): unknown[] | null {
  const table = tableAt(root, key.slice(0, -1), file);
  const v = table && Object.hasOwn(table, key.at(-1)!) ? table[key.at(-1)!] : null;
  if (v == null) return null;
  if (!Array.isArray(v)) throw new OwnershipError(`${file}: "${key.join('.')}" is not a list, so nothing can be added to it`, file);
  return v;
}
export function hasItem(text: string, a: ListAddress, item: unknown, file = 'configuration'): boolean {
  return !!listAt(parseConfig(text, a.format, file), a.key, file)?.some((x) => stableJson(x) === stableJson(item));
}

export function addItem(text: string, a: ListAddress, item: Record<string, unknown>, file = 'configuration'): string {
  if (hasItem(text, a, item, file)) throw new OwnershipError(`${file} already has this handler`, file);
  const name = a.key.at(-1)!;
  const table = { format: a.format, key: a.key.slice(0, -1), name } as EntryAddress;
  const current = listAt(parseConfig(text, a.format, file), a.key, file);
  if (!current) {
    // No list yet: the list is an entry of its own.
    return addListEntry(text, table, [item], file);
  }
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
  // After the last item, so handlers the person already has keep running first.
  const next = last ? `${body.slice(0, last.offset + last.length)},${eol}${lines}${body.slice(last.offset + last.length)}` : `${body.slice(0, open)}${eol}${lines}${eol}${own}${body.slice(node.offset + node.length - 1)}`;
  return checkedList(text, bom + next, a, [...current, item], file);
}

function addListEntry(text: string, a: EntryAddress, value: unknown[], file: string) {
  return addEntry(text, a, value as any, file);
}

export function removeItem(text: string, a: ListAddress, item: unknown, file = 'configuration'): string {
  const current = listAt(parseConfig(text, a.format, file), a.key, file);
  const i = current?.findIndex((x) => stableJson(x) === stableJson(item)) ?? -1;
  if (!current || i < 0) return text;
  if (current.length === 1) return removeEntry(text, { format: a.format, key: a.key.slice(0, -1), name: a.key.at(-1)! }, file);
  const bom = text.startsWith(BOM) ? BOM : '';
  const body = text.slice(bom.length);
  const items = findNodeAtLocation(treeOf(body), a.key)!.children!;
  const [from, to] = i > 0 ? [items[i - 1].offset + items[i - 1].length, items[i].offset + items[i].length] : [items[0].offset, items[1].offset];
  return checkedList(text, bom + body.slice(0, from) + body.slice(to), a, current.filter((_, n) => n !== i), file);
}

function checkedList(before: string, after: string, a: ListAddress, expected: unknown[], file: string) {
  assertOnlyEntryChanged(before, after, { format: a.format, key: a.key.slice(0, -1), name: a.key.at(-1)! }, expected, file);
  return after;
}
