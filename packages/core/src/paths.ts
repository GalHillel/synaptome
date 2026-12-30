import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEGACY, PRODUCT, envPath } from './identity';

export function defaultClaudeRoot(): string {
  const configured = process.env.CLAUDE_CONFIG_DIR ?? '';
  return envPath('CLAUDE_ROOT') ?? (path.isAbsolute(configured) ? configured : path.join(process.env.SYNAPTOME_HOST_HOME || os.homedir(), '.claude'));
}

const isFile = (file: string) => {
  try {
    return !!fs.statSync(file, { throwIfNoEntry: false })?.isFile();
  } catch {
    return false;
  }
};

export function findProgram(name: string, o: { searchPath?: string; platform?: string } = {}): string | null {
  const search = o.searchPath ?? process.env.PATH ?? process.env.Path ?? '';
  const extensions = (o.platform ?? process.platform) === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of search.split(path.delimiter).map((d) => d.replace(/^"|"$/g, ''))) {
    if (!path.isAbsolute(dir)) continue;
    for (const extension of extensions) {
      const file = path.join(dir, name + extension);
      if (isFile(file)) return file;
    }
  }
  return null;
}

export const changedByShell = (p: string): boolean => /[$`"]|%[^%]+%/.test(p) || (process.platform !== 'win32' && p.includes('\\'));

export function realPathOf(p: string): string {
  const missing: string[] = [];
  let current = path.resolve(p);
  while (!fs.lstatSync(current, { throwIfNoEntry: false }) && path.dirname(current) !== current) {
    missing.unshift(path.basename(current));
    current = path.dirname(current);
  }
  return path.join(fs.realpathSync.native(current), ...missing);
}

export function renameWithRetry(from: string, to: string, attempts = 6) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fs.renameSync(from, to);
    } catch (e: any) {
      if (attempt >= attempts || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * attempt);
    }
  }
}

export const comparablePath = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase());
export const samePlace = (a: string, b: string) => comparablePath(path.resolve(a)) === comparablePath(path.resolve(b));

export function isInside(child: string, root: string): boolean {
  const relative = path.relative(comparablePath(path.resolve(root)), comparablePath(path.resolve(child)));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

const RESERVED = new Set([PRODUCT.markerFile, PRODUCT.manifestFile, LEGACY.markerFile, LEGACY.manifestFile, '.quarantine.json']);
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i;

export function storageProblem(paths: string[]): string | null {
  const seen = new Map<string, string>();
  const folders = new Map<string, string>();
  for (const p of paths) {
    const parts = p.replace(/\\/g, '/').replace(/^\.\//, '').split('/');
    if (parts.some((s) => /[\u0000-\u001f:*?"<>|]/.test(s) || /[. ]$/.test(s) || DEVICE_NAME.test(s))) return `"${p}" is not a file name every system can store`;
    if (parts.some((s) => RESERVED.has(s.toLowerCase()))) return `"${p}" uses a name reserved for Synaptome's own records`;
    const key = parts.join('/').normalize('NFC').toLowerCase();
    if (seen.has(key)) return `"${seen.get(key)}" and "${p}" are the same file on some systems`;
    seen.set(key, p);
    for (let i = 1; i < parts.length; i++) {
      const spelled = parts.slice(0, i).join('/');
      const folder = spelled.normalize('NFC').toLowerCase();
      if ((folders.get(folder) ?? spelled) !== spelled) return `the folders "${folders.get(folder)}" and "${spelled}" are the same on some systems`;
      folders.set(folder, spelled);
    }
  }
  for (const folder of folders.keys()) if (seen.has(folder)) return `"${seen.get(folder)}" is both a file and a folder`;
  return null;
}
