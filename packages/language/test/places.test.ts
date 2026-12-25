import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ENCODER_FILES, encoderFolder } from '../src/index';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-places-')); });
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it('the folder that was named holds the encoder only when all its files are there', () => {
  vi.stubEnv('SYNAPTOME_ENCODER', dir);
  for (const file of ENCODER_FILES) {
    expect(encoderFolder()).toBeNull();
    fs.writeFileSync(path.join(dir, file), 'x');
  }
  expect(encoderFolder()).toBe(dir);
});
