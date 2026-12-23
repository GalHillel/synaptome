import fs from 'node:fs';
import { decodeText } from '@synaptome/core';
import { CliError, EXIT } from './ctx';

export function readJsonFile(file: string, want: 'object' | 'list' | 'any' = 'any'): any {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new CliError(`No such file: ${file}`, EXIT.notFound);
    throw new CliError(`${file} cannot be read (${code ?? (e as Error).message})`, EXIT.blocked);
  }
  let value: unknown;
  try {
    value = JSON.parse(decodeText(bytes));
  } catch (e) {
    throw new CliError(`${file} is not valid JSON: ${(e as Error).message}`, EXIT.usage);
  }
  const is = Array.isArray(value) ? 'list' : value && typeof value === 'object' ? 'object' : 'other';
  if (want !== 'any' && is !== want) throw new CliError(`${file} must hold a JSON ${want}`, EXIT.usage);
  return value;
}
