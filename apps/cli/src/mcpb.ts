import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PRODUCT } from '@synaptome/core';

/* =====================================================================
 * Claude Desktop bundle (plan NG M11): an MCP Bundle (.mcpb, manifest_version 0.3, a zip with manifest.json at its
 * root) that runs Synaptome's MCP server from the built package. Building it changes nothing on this machine;
 * installing it is the user's own step in Claude Desktop (a user-level change, never done by Synaptome).
 * ===================================================================== */

export interface ZipEntry {
  name: string;
  data: Buffer;
}

/** A minimal ZIP writer (deflate, no encryption, no zip64): enough for a bundle of a few files under 4 GB. */
export function writeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  // A fixed timestamp keeps the bundle reproducible: 2026-01-01 00:00 in DOS format.
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const e of entries) {
    const name = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8');
    const deflated = zlib.deflateRawSync(e.data, { level: 9 });
    const stored = deflated.length >= e.data.length;
    const body = stored ? e.data : deflated;
    const crc = zlib.crc32(e.data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** Reads back a zip written by writeZip (or any plain deflate/stored zip): name → bytes, CRC checked. */
export function readZip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(endAt + 10);
  let p = buf.readUInt32LE(endAt + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    const data = method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
    if ((zlib.crc32(data) >>> 0) !== crc) throw new Error(`CRC mismatch in ${name}`);
    out.set(name, data);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The files of a built package the server needs (the dashboard's web assets and the hook entry are not). */
const SERVER_FILES = ['synaptome.mjs', 'cli.mjs', 'package.json'];
const LEGAL_FILES = ['LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.md'];

export function desktopManifest(version: string) {
  return {
    manifest_version: '0.3',
    name: PRODUCT.bin,
    display_name: PRODUCT.name,
    version,
    description: 'Routes a task to vetted, approved capabilities and serves their instructions (read-only).',
    long_description:
      `${PRODUCT.name} keeps a local registry of discovered and audited AI capabilities. This bundle runs its MCP server: Claude can ask which approved capabilities fit a task and read them. Capability text is reference material; your instructions take precedence. Nothing is installed or changed by these tools.`,
    author: { name: `${PRODUCT.name} contributors` },
    license: 'Apache-2.0',
    repository: { type: 'git', url: 'https://github.com/GalHillel/synaptome' },
    server: {
      type: 'node',
      entry_point: 'server/synaptome.mjs',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/synaptome.mjs', 'mcp', '--host', 'claude-desktop'],
        // Empty means the default data folder (the one `synaptome status` shows for an npm install).
        env: { [`${PRODUCT.envPrefix}_HOME`]: '${user_config.home}' },
      },
    },
    tools: [
      { name: 'route_task', description: 'Which approved capabilities fit a task, with reasons' },
      { name: 'get_capability', description: "An approved capability's full instructions" },
      { name: 'search_capabilities', description: 'Search the registry' },
      { name: 'record_outcome', description: "Record how a routed task went (kept as the model's claim; not learned from)" },
    ],
    compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=24.0.0' } },
    user_config: {
      home: {
        type: 'directory',
        title: `${PRODUCT.name} data folder`,
        description: `Leave empty for the default folder; otherwise the folder \`${PRODUCT.bin} status\` shows.`,
        required: false,
        default: '',
      },
    },
  };
}

/** Writes `<outDir>/synaptome-<version>.mcpb` from a built package folder; returns its path and contents list. */
export function buildDesktopBundle(fromDir: string, outDir: string): { file: string; version: string; entries: { name: string; bytes: number }[] } {
  const missing = SERVER_FILES.filter((f) => !fs.existsSync(path.join(fromDir, f)));
  if (missing.length) throw new Error(`${fromDir} is not a built ${PRODUCT.name} package (missing ${missing.join(', ')}); run npm run build first`);
  const pkg = JSON.parse(fs.readFileSync(path.join(fromDir, 'package.json'), 'utf8'));
  if (pkg.name !== PRODUCT.bin) throw new Error(`${fromDir}/package.json is not the ${PRODUCT.name} package`);
  const entries: ZipEntry[] = [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(desktopManifest(pkg.version), null, 2) + '\n') },
    ...SERVER_FILES.map((f) => ({ name: `server/${f}`, data: fs.readFileSync(path.join(fromDir, f)) })),
    ...LEGAL_FILES.filter((f) => fs.existsSync(path.join(fromDir, f))).map((f) => ({ name: f, data: fs.readFileSync(path.join(fromDir, f)) })),
  ];
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${PRODUCT.bin}-${pkg.version}.mcpb`);
  fs.writeFileSync(file, writeZip(entries));
  return { file, version: pkg.version, entries: entries.map((e) => ({ name: e.name, bytes: e.data.length })) };
}
