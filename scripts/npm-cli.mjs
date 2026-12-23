import fs from 'node:fs';
import path from 'node:path';

export const cleanEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/^(SYNAPTOME|DRELQAVO|TSX|NODE_OPTIONS)/i.test(k)));

export function npmCli(execPath = process.execPath) {
  const dir = path.dirname(execPath);
  const found = [path.join(dir, 'node_modules'), path.join(dir, '..', 'lib', 'node_modules')].map((d) => path.join(d, 'npm', 'bin', 'npm-cli.js')).find((f) => fs.existsSync(f));
  if (!found) throw new Error(`npm was not found next to ${execPath}`);
  return path.resolve(found);
}
