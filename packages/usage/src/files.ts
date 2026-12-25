import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';

export function filesIn(folder: string, wanted: RegExp): string[] {
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && wanted.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

export async function eachLine(file: string, use: (line: string) => void): Promise<void> {
  const raw = fs.createReadStream(file);
  const input = file.endsWith('.zst') ? raw.pipe(zlib.createZstdDecompress()) : raw;
  raw.on('error', (error: Error) => input.destroy(error));
  let failed: Error | undefined;
  input.on('error', (error: Error) => (failed = error));
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) use(line);
  if (failed) throw failed;
}
