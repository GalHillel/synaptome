import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex');

export const dataFolder = (platform = process.platform, env = process.env, home = os.homedir()) =>
  platform === 'win32' && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'synaptome') : path.join(home, '.synaptome');

export function fileHashes(dir) {
  const out = {};
  const walk = (at, rel, above) => {
    const real = fs.realpathSync(at);
    if (above.includes(real)) return;
    for (const name of fs.readdirSync(at).sort()) {
      const full = path.join(at, name);
      const key = rel ? `${rel}/${name}` : name;
      const stat = fs.statSync(full, { throwIfNoEntry: false });
      if (stat?.isDirectory()) walk(full, key, [...above, real]);
      else out[key] = stat?.isFile() ? sha256(fs.readFileSync(full)) : 'unreadable';
    }
  };
  walk(dir, '', []);
  return out;
}

export const folderHash = (dir) => (fs.existsSync(dir) ? sha256(JSON.stringify(fileHashes(dir))) : null);
