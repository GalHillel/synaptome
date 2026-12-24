#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FROZEN = path.join(here, 'frozen.json');
const FILES = ['analyse.ts', 'plan.ts', 'routine-tasks.ts', ...['build', 'fix', 'index', 'kit', 'operate', 'repeat', 'simple', 'understand'].map((name) => `mixed/${name}.ts`)];

export function signatures(folder = here): Record<string, string> {
  return Object.fromEntries(FILES.map((file) => [file, createHash('sha256').update(fs.readFileSync(path.join(folder, file), 'utf8').replace(/\r\n/g, '\n')).digest('hex')]));
}

export function changedSince(frozen: Record<string, string>, folder = here): string[] {
  const now = signatures(folder);
  return [...new Set([...Object.keys(frozen), ...Object.keys(now)])].filter((file) => frozen[file] !== now[file]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (fs.existsSync(FROZEN)) throw new Error(`${FROZEN} exists: tasks, checks, settings and analysis do not change after they were frozen`);
  fs.writeFileSync(FROZEN, `${JSON.stringify(signatures(), null, 2)}\n`);
}
