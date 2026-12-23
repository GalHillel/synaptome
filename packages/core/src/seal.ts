import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renameWithRetry } from './paths';

const KEY = 'project.key';
const KEY_BYTES = 32;
const stable = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}` : JSON.stringify(v) ?? 'null');
const place = (project: string) => { const p = fs.existsSync(project) ? fs.realpathSync(project) : path.resolve(project); return process.platform === 'win32' ? p.toLowerCase() : p; };
function claim(staged: string, file: string) {
  try {
    fs.linkSync(staged, file);
  } catch (e: any) {
    if (e?.code !== 'EEXIST') renameWithRetry(staged, file);
  }
}
function key(home: string, create: boolean): Buffer | null {
  const file = path.join(home, KEY);
  const usable = () => {
    const k = fs.existsSync(file) ? fs.readFileSync(file) : null;
    return k?.length === KEY_BYTES ? k : null;
  };
  const existing = usable();
  if (existing || !create) return existing;
  const staged = `${file}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(staged, crypto.randomBytes(KEY_BYTES), { mode: 0o600 });
    if (!fs.existsSync(file)) claim(staged, file);
    else if (!usable()) renameWithRetry(staged, file);
  } finally {
    fs.rmSync(staged, { force: true });
  }
  const made = usable();
  if (!made) throw new Error(`${file} could not be written`);
  return made;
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
