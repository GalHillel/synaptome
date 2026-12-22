import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Records that Synaptome keeps inside a project (which skills it placed, how the project is connected) travel with the
 * project, so a cloned repository can bring forged ones along. They are sealed with a key that never leaves the home:
 * a record without a valid seal for this folder may be shown, but nothing is removed, switched on or restored by it.
 */
const KEY = 'project.key';
const stable = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}` : JSON.stringify(v) ?? 'null');
const place = (project: string) => { const p = fs.existsSync(project) ? fs.realpathSync(project) : path.resolve(project); return process.platform === 'win32' ? p.toLowerCase() : p; };
function key(home: string, create: boolean): Buffer | null {
  const file = path.join(home, KEY);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  if (!create) return null;
  try {
    fs.writeFileSync(file, crypto.randomBytes(32), { mode: 0o600, flag: 'wx' });
  } catch (e: any) {
    if (e?.code !== 'EEXIST') throw e; // another process made it first
  }
  return fs.readFileSync(file);
}
const mac = (k: Buffer, project: string, kind: string, record: Record<string, unknown>) => {
  const { seal: _, ...rest } = record;
  return crypto.createHmac('sha256', k).update(`${kind}\0${place(project)}\0${stable(JSON.parse(JSON.stringify(rest)))}`).digest('hex');
};
export function sealRecord<T extends object>(home: string, project: string, kind: string, record: T): T & { seal: string } {
  return { ...record, seal: mac(key(home, true)!, project, kind, record as any) };
}
export function isSealed(home: string, project: string, kind: string, record: any): boolean {
  const k = typeof record?.seal === 'string' ? key(home, false) : null;
  if (!k) return false;
  const want = Buffer.from(mac(k, project, kind, record));
  const got = Buffer.from(record.seal);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
