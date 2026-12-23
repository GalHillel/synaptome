import path from 'node:path';

export const PRODUCT = {
  name: 'Synaptome',
  bin: 'synaptome',
  version: '1.0.0',
  tagline: 'The right skill for the task, without asking for it.',
  envPrefix: 'SYNAPTOME',
  dataDir: 'synaptome',
  dbFile: 'synaptome.db',
  tokenHeader: 'x-synaptome-token',
  mcpName: 'synaptome',
  markerFile: '.synaptome.json',
  managedBy: 'synaptome',
  manifestFile: '.synaptome-manifest.json',
  bridgeFile: '.synaptome-bridge.json',
  userAgent: 'synaptome-discovery',
} as const;

export const LEGACY = {
  name: 'DRELQAVO',
  envPrefix: 'DRELQAVO',
  dataDir: 'drelqavo',
  dbFile: 'drelqavo.db',
  markerFile: '.drelqavo.json',
  managedBy: 'drelqavo',
  manifestFile: '.drelqavo-manifest.json',
  bridgeFile: '.drelqavo-bridge.json',
  mcpName: 'drelqavo',
} as const;

const warned = new Set<string>();

export function envPath(name: string): string | undefined {
  const value = env(name);
  if (value !== undefined && !path.isAbsolute(value)) throw new Error(`${PRODUCT.envPrefix}_${name} must be an absolute path, not "${value}"`);
  return value;
}

export function env(name: string): string | undefined {
  const current = process.env[`${PRODUCT.envPrefix}_${name}`];
  if (current !== undefined && current !== '') return current;
  const legacyKey = `${LEGACY.envPrefix}_${name}`;
  const legacy = process.env[legacyKey];
  if (legacy === undefined || legacy === '') return undefined;
  if (!warned.has(legacyKey)) {
    warned.add(legacyKey);
    process.stderr.write(`${PRODUCT.bin}: ${legacyKey} is deprecated; use ${PRODUCT.envPrefix}_${name}\n`);
  }
  return legacy;
}
