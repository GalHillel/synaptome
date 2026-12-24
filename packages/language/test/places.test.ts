import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ENCODER_FILES, PACK_FILES, encoderFolder, packFolder } from '../src/index';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-places-')); });
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it.each([
  ['encoder', 'SYNAPTOME_ENCODER', ENCODER_FILES, encoderFolder],
  ['word table', 'SYNAPTOME_LANGUAGE_PACK', PACK_FILES, packFolder],
] as const)('the folder that was named holds the %s only when all its files are there', (_, name, files, find) => {
  vi.stubEnv(name, dir);
  for (const file of files) {
    expect(find()).toBeNull();
    fs.writeFileSync(path.join(dir, file), 'x');
  }
  expect(find()).toBe(dir);
});
