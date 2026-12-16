#!/usr/bin/env node
// csv2json: convert CSV to a JSON array of objects.
import { readFileSync } from 'node:fs';

class UsageError extends Error {}
class DataError extends Error {}

const NUMBER = /^-?\d+(\.\d+)?$/;

function parseArgs(argv) {
  const opts = { numbers: false, delimiter: ',', file: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--numbers') {
      opts.numbers = true;
    } else if (arg === '-d' || arg === '--delimiter') {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      const delimiter = value === 'tab' ? '\t' : value;
      if ([...delimiter].length !== 1) throw new UsageError('the delimiter must be exactly one character');
      opts.delimiter = delimiter;
    } else if (arg !== '-' && arg.startsWith('-')) {
      throw new UsageError(`unknown option ${arg}`);
    } else {
      if (opts.file !== null) throw new UsageError('only one input file may be given');
      opts.file = arg;
    }
  }
  return opts;
}

function isLineBreak(text, i) {
  return text[i] === '\n' || (text[i] === '\r' && text[i + 1] === '\n');
}

export function parseCsv(input, delimiter) {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const n = text.length;
  const records = [];
  let i = 0;
  let line = 1;
  const skipLineBreak = () => {
    i += text[i] === '\r' ? 2 : 1;
    line += 1;
  };
  while (i < n) {
    if (isLineBreak(text, i)) {
      skipLineBreak();
      continue;
    }
    const startLine = line;
    const fields = [];
    for (;;) {
      let value = '';
      if (text[i] === '"') {
        const quoteLine = line;
        i += 1;
        for (;;) {
          if (i >= n) throw new DataError(`line ${quoteLine}: unterminated quoted field`);
          const c = text[i];
          if (c === '"') {
            if (text[i + 1] === '"') {
              value += '"';
              i += 2;
              continue;
            }
            i += 1;
            break;
          }
          if (c === '\n') line += 1;
          value += c;
          i += 1;
        }
      }
      while (i < n && text[i] !== delimiter && !isLineBreak(text, i)) {
        value += text[i];
        i += 1;
      }
      fields.push(value);
      if (i < n && text[i] === delimiter) {
        i += 1;
        continue;
      }
      if (i < n) skipLineBreak();
      break;
    }
    records.push({ line: startLine, fields });
  }
  return records;
}

function convert(text, { delimiter, numbers }) {
  const records = parseCsv(text, delimiter);
  if (records.length === 0) return [];
  const [header, ...rows] = records;
  const seen = new Set();
  for (const name of header.fields) {
    if (seen.has(name)) throw new DataError(`line ${header.line}: duplicate header name ${JSON.stringify(name)}`);
    seen.add(name);
  }
  return rows.map((record) => {
    if (record.fields.length !== header.fields.length) {
      throw new DataError(`line ${record.line}: expected ${header.fields.length} fields, got ${record.fields.length}`);
    }
    const obj = {};
    header.fields.forEach((name, idx) => {
      const value = record.fields[idx];
      obj[name] = numbers && NUMBER.test(value) ? Number(value) : value;
    });
    return obj;
  });
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`csv2json: ${err.message}\nusage: csv2json [--numbers] [-d|--delimiter <char>] [file|-]\n`);
    return 2;
  }
  let text;
  try {
    text = opts.file === null || opts.file === '-' ? readFileSync(0, 'utf8') : readFileSync(opts.file, 'utf8');
  } catch (err) {
    process.stderr.write(`csv2json: cannot read ${opts.file ?? 'stdin'}: ${err.message}\n`);
    return 1;
  }
  try {
    const rows = convert(text, opts);
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return 0;
  } catch (err) {
    if (!(err instanceof DataError)) throw err;
    process.stderr.write(`csv2json: ${err.message}\n`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
