#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { inventory, registry } from './audit-scan.mjs';
import { expected, keyOf, readLines } from './audit-check.mjs';

const [command, argument] = process.argv.slice(2);
if (command === 'add' && !fs.existsSync(argument ?? '')) {
  console.error(`there is no file ${argument ?? '(none given)'}`);
  process.exit(2);
}
const files = inventory();
const wanted = new Map(expected(files).map((item) => [keyOf(item), item]));

function write(name, entries) {
  const target = path.join(registry, `${name}.jsonl`);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.mkdirSync(registry, { recursive: true });
  entries.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
  fs.writeFileSync(temporary, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  fs.renameSync(temporary, target);
}

function add(notesFile) {
  const groups = new Map();
  const unknown = [];
  for (const { file, function: name, does, breaks, callers, tests, result } of readLines(notesFile)) {
    const item = wanted.get(keyOf({ file, function: name }));
    if (!item) {
      unknown.push(keyOf({ file, function: name }));
      continue;
    }
    const entry = { file, ...(name ? { function: name } : {}), sha256: item.sha256, does, breaks, callers, tests, result };
    groups.set(item.package, [...(groups.get(item.package) ?? []), entry]);
  }
  for (const [name, entries] of groups) {
    const merged = new Map(readLines(path.join(registry, `${name}.jsonl`)).map((entry) => [keyOf(entry), entry]));
    for (const entry of entries) merged.set(keyOf(entry), entry);
    write(name, [...merged.values()]);
    console.log(`${name}: ${entries.length} recorded`);
  }
  unknown.forEach((key) => console.log(`not in the tree: ${key}`));
  process.exitCode = unknown.length ? 1 : 0;
}

function prune() {
  for (const file of fs.readdirSync(registry).filter((n) => n.endsWith('.jsonl') && n !== 'findings.jsonl')) {
    write(file.slice(0, -6), readLines(path.join(registry, file)).filter((entry) => wanted.has(keyOf(entry))));
  }
}

function queue(prefix = '') {
  const recorded = new Map(files.map((f) => f.package).flatMap((name) => readLines(path.join(registry, `${name}.jsonl`))).map((entry) => [keyOf(entry), entry.sha256]));
  for (const [key, item] of wanted) if (item.file.startsWith(prefix) && recorded.get(key) !== item.sha256) console.log(key);
}

const commands = { add, prune, queue };
if (!commands[command]) {
  console.error('usage: audit-record.mjs add <notes.jsonl> | queue [path prefix] | prune');
  process.exitCode = 2;
} else {
  commands[command](argument);
}
