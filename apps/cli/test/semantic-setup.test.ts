import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { enableSemantic, semanticStatus } from '../src/semantic-setup';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => {
  sys = tempSystem();
  vi.stubEnv('SYNAPTOME_DOWNLOAD_TIMEOUT_MS', '400');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  sys.dispose();
});

it('stops an installation that does not go on', async () => {
  const npm = path.join(sys.home, 'npm.js');
  fs.writeFileSync(npm, 'setInterval(() => {}, 1000)');
  await expect(enableSemantic(sys, npm, () => undefined)).rejects.toThrow(/npm install did not finish within .* was stopped/);
});

it('stops a download that does not go on', async () => {
  const runtime = path.join(sys.home, 'runtime');
  fs.mkdirSync(path.join(runtime, 'src'), { recursive: true });
  fs.writeFileSync(path.join(runtime, 'src', 'transformers.js'), '');
  vi.stubEnv('SYNAPTOME_SEMANTIC_RUNTIME', runtime);
  vi.stubGlobal('fetch', (_: string, o: { signal?: AbortSignal }) => new Promise((_ok, no) => o.signal?.addEventListener('abort', () => no(o.signal!.reason))));
  await expect(enableSemantic(sys, null, () => undefined)).rejects.toThrow(/download of onnx\/model_quantized.onnx did not finish/);
});

it('reads an add-on whose package files are damaged as one to install again', async () => {
  const addon = path.join(sys.home, 'addons', 'semantic');
  const sharp = path.join(addon, 'node_modules', 'sharp');
  const runtime = path.join(addon, 'node_modules', '@xenova', 'transformers', 'src');
  for (const dir of [sharp, runtime]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(runtime, 'transformers.js'), '');
  fs.writeFileSync(path.join(sharp, 'package.json'), '{"version": "0.3');
  fs.writeFileSync(path.join(addon, 'package.json'), '{"private');
  expect(semanticStatus(sys)).toMatchObject({ outdated: ['sharp unreadable'], runtime: expect.stringMatching(/sharp unreadable/) });
  const npm = path.join(sys.home, 'npm.js');
  fs.writeFileSync(npm, 'process.exit(3)');
  vi.stubEnv('SYNAPTOME_DOWNLOAD_TIMEOUT_MS', '20000');
  await expect(enableSemantic(sys, npm, () => undefined)).rejects.toThrow(/npm install failed/);
});
