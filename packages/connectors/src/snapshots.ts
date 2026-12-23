import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DAY_MS = 86_400_000;

const hashOf = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

export function listingSnapshots(dir: string | undefined, prefix: string) {
  const nameOf = (hash: string) => `${prefix}-${hash}.txt`;
  const stored = (hash: string): string | null => {
    const file = path.join(dir!, nameOf(hash));
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    return text !== null && hashOf(text) === hash ? text : null;
  };
  return {
    read(hash?: string): Set<string> | null {
      const text = dir && hash ? stored(hash) : null;
      return text === null ? null : new Set(text.split('\n').filter(Boolean));
    },
    write(ids: string[], previous?: string): string | undefined {
      if (!dir) return undefined;
      const text = [...ids].sort().join('\n');
      const hash = hashOf(text);
      const file = path.join(dir, nameOf(hash));
      const now = new Date();
      fs.mkdirSync(dir, { recursive: true });
      if (stored(hash) !== null) fs.utimesSync(file, now, now);
      else fs.writeFileSync(file, text);
      const used = new Set([nameOf(hash), ...(previous ? [nameOf(previous)] : [])]);
      for (const name of fs.readdirSync(dir)) {
        if (used.has(name) || !name.startsWith(`${prefix}-`)) continue;
        const old = path.join(dir, name);
        if (now.getTime() - fs.statSync(old).mtimeMs > DAY_MS) fs.rmSync(old, { force: true });
      }
      return hash;
    },
  };
}
