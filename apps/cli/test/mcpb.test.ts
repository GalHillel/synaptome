import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT, resolveHome } from '@synaptome/core';
import { buildDesktopBundle, desktopManifest, readZip, writeZip } from '../src/mcpb';

let work: string;
beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-mcpb-'));
});
afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

const fakePackage = (dir: string, name: string = PRODUCT.bin) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '9.8.7', type: 'module' }));
  fs.writeFileSync(path.join(dir, 'synaptome.mjs'), "import './cli.mjs';\n");
  fs.writeFileSync(path.join(dir, 'cli.mjs'), 'export {};\n'.repeat(500));
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Apache-2.0');
  return dir;
};

describe('Claude Desktop bundle (M11)', () => {
  it('writes zips that read back byte for byte (deflated and stored entries, UTF-8 names, CRC checked)', () => {
    const entries = [
      { name: 'a.txt', data: Buffer.from('hello '.repeat(1000)) }, // compresses
      { name: 'dir/b.bin', data: Buffer.from([0, 1, 2, 3, 255]) }, // stored (deflate would not shrink it)
      { name: 'ünïcode.md', data: Buffer.from('ok') },
      { name: 'empty', data: Buffer.alloc(0) },
    ];
    const zip = writeZip(entries);
    const back = readZip(zip);
    expect([...back.keys()]).toEqual(entries.map((e) => e.name));
    for (const e of entries) expect(back.get(e.name)!.equals(e.data)).toBe(true);
    const corrupt = Buffer.from(zip);
    corrupt[40] ^= 0xff; // inside the first entry's compressed data
    expect(() => readZip(corrupt)).toThrow();
    expect(writeZip(entries).equals(zip)).toBe(true); // reproducible
  });

  it('has the manifest fields MCPB 0.3 requires, runs the MCP server, and lets the data folder default', () => {
    const m = desktopManifest('1.2.3');
    expect(m).toMatchObject({ manifest_version: '0.3', name: PRODUCT.bin, version: '1.2.3', author: { name: expect.any(String) }, server: { type: 'node', entry_point: 'server/synaptome.mjs' } });
    expect(typeof m.description).toBe('string');
    expect(m.server.mcp_config.args).toEqual(['${__dirname}/server/synaptome.mjs', 'mcp', '--host', 'claude-desktop']);
    expect(m.server.mcp_config.env).toEqual({ [`${PRODUCT.envPrefix}_HOME`]: '${user_config.home}' });
    expect(m.user_config.home).toMatchObject({ type: 'directory', required: false, default: '' });
    // Claude Desktop substitutes an empty value when the user leaves the folder unset: that must mean the default folder.
    const key = `${PRODUCT.envPrefix}_HOME`;
    const saved = process.env[key];
    try {
      process.env[key] = '';
      const empty = resolveHome();
      delete process.env[key];
      expect(empty).toBe(resolveHome());
    } finally {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });

  it('bundles the server files of a built package and refuses anything else', () => {
    const from = fakePackage(path.join(work, 'pkg'));
    const r = buildDesktopBundle(from, path.join(work, 'out'));
    expect(path.basename(r.file)).toBe(`${PRODUCT.bin}-9.8.7.mcpb`);
    const files = readZip(fs.readFileSync(r.file));
    expect([...files.keys()]).toEqual(['manifest.json', 'server/synaptome.mjs', 'server/cli.mjs', 'server/package.json', 'LICENSE']);
    expect(JSON.parse(files.get('manifest.json')!.toString()).version).toBe('9.8.7');
    expect(files.get('server/cli.mjs')!.equals(fs.readFileSync(path.join(from, 'cli.mjs')))).toBe(true);
    // An independent reader (bsdtar, shipped with Windows) lists the same files.
    const bsdtar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    if (process.platform === 'win32' && fs.existsSync(bsdtar)) {
      const t = spawnSync(bsdtar, ['-tf', r.file], { encoding: 'utf8' });
      expect(t.status).toBe(0);
      expect(t.stdout.trim().split(/\r?\n/)).toEqual([...files.keys()]);
    }
    fs.rmSync(path.join(from, 'cli.mjs'));
    expect(() => buildDesktopBundle(from, work)).toThrow(/not a built Synaptome package \(missing cli\.mjs\)/);
    const other = fakePackage(path.join(work, 'other'), 'left-pad');
    expect(() => buildDesktopBundle(other, work)).toThrow(/is not the Synaptome package/);
  });
});
