import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LARGEST = 10 * 1024 * 1024;
const MOST = 200;
const DAYS = 30;
const KEY = /^[0-9a-f]{16}$/;

const folder = (home: string) => path.join(home, 'cache', 'output');

export function keepOutput(home: string, command: string, text: string): string | null {
  if (Buffer.byteLength(text) > LARGEST) return null;
  const key = createHash('sha256').update(`${command}\0${text}`).digest('hex').slice(0, 16);
  const dir = folder(home);
  fs.mkdirSync(dir, { recursive: true });
  const part = path.join(dir, `${key}.${process.pid}.part`);
  fs.writeFileSync(part, text, { mode: 0o600 });
  fs.renameSync(part, path.join(dir, `${key}.txt`));
  forgetOld(dir);
  return key;
}

export function keptOutput(home: string, key: string): string | null {
  const file = path.join(folder(home), `${key}.txt`);
  return KEY.test(key) && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function forgetOld(dir: string): void {
  const files = fs.readdirSync(dir).map((name) => ({ file: path.join(dir, name), at: fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 })).sort((a, b) => b.at - a.at);
  for (const [i, { file, at }] of files.entries()) if (i >= MOST || at < Date.now() - DAYS * 864e5) fs.rmSync(file, { force: true });
}
