#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inventory, registry } from './audit-scan.mjs';

const TEXT_FIELDS = ['does', 'breaks', 'callers', 'tests'];
const FINAL = new Set(['fixed', 'not-reproduced', 'rejected', 'screen-requirement']);
const MIN_LENGTH = 12;

export const readLines = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line))
    : [];

export const keyOf = (entry) => (entry.function ? `${entry.file} > ${entry.function}` : entry.file);

export function expected(files) {
  return files.flatMap((f) => [
    { file: f.file, package: f.package, sha256: f.sha256 },
    ...f.functions.map((fn) => ({ file: f.file, package: f.package, function: fn.function, sha256: fn.sha256 })),
  ]);
}

export function checkRegister(files, entries, findings) {
  const problems = [];
  const byKey = new Map();
  for (const entry of entries) {
    if (byKey.has(keyOf(entry))) problems.push(`${keyOf(entry)}: recorded twice`);
    byKey.set(keyOf(entry), entry);
  }
  const known = new Map();
  for (const finding of findings) {
    if (known.has(finding.id)) problems.push(`${finding.id}: finding recorded twice`);
    known.set(finding.id, finding);
    if (!FINAL.has(finding.status)) problems.push(`${finding.id}: ${finding.status ?? 'no status'}: ${finding.summary}`);
    if (finding.status === 'fixed' && !finding.test) problems.push(`${finding.id}: fixed without a test`);
    if (['not-reproduced', 'rejected'].includes(finding.status) && !finding.reason) problems.push(`${finding.id}: ${finding.status} without a reason`);
  }
  const wanted = expected(files);
  const wantedKeys = new Set(wanted.map(keyOf));
  const texts = new Map();
  for (const item of wanted) {
    const entry = byKey.get(keyOf(item));
    if (!entry) {
      problems.push(`${keyOf(item)}: not reviewed`);
      continue;
    }
    if (entry.sha256 !== item.sha256) problems.push(`${keyOf(item)}: changed since its review`);
    for (const field of TEXT_FIELDS) if ((entry[field] ?? '').trim().length < (field === 'does' ? MIN_LENGTH : 2)) problems.push(`${keyOf(item)}: "${field}" is empty`);
    const text = `${entry.does}|${entry.breaks}`;
    const twin = texts.get(text);
    if (twin && twin.sha256 !== entry.sha256) problems.push(`${keyOf(item)}: same text as ${keyOf(twin)}`);
    texts.set(text, entry);
    for (const id of entry.result === 'ok' ? [] : String(entry.result ?? 'none').split(',')) if (!known.has(id.trim())) problems.push(`${keyOf(item)}: unknown result "${id.trim()}"`);
  }
  for (const key of byKey.keys()) if (!wantedKeys.has(key)) problems.push(`${key}: recorded but no longer in the tree`);
  return problems;
}

export function loadRegister(dir = registry) {
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl') && n !== 'findings.jsonl') : [];
  return { entries: names.flatMap((n) => readLines(path.join(dir, n))), findings: readLines(path.join(dir, 'findings.jsonl')) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = inventory();
  const { entries, findings } = loadRegister();
  const problems = checkRegister(files, entries, findings);
  const limit = process.argv.includes('--all') ? Infinity : 40;
  problems.slice(0, limit).forEach((p) => console.log(p));
  if (problems.length > limit) console.log(`and ${problems.length - limit} more (--all shows them)`);
  console.log(`${files.length} files, ${files.reduce((n, f) => n + f.functions.length, 0)} functions, ${findings.length} findings, ${problems.length} problems`);
  process.exitCode = problems.length ? 1 : 0;
}
