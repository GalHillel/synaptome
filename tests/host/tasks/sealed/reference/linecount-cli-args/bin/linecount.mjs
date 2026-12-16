#!/usr/bin/env node
// linecount: count the lines of text files.
//
// Usage: linecount [--ignore-blank | -b] [--min-length N | -m N] [--] FILE...
//
//   --ignore-blank, -b                 do not count lines that are empty or whitespace-only
//   --min-length N, -m N, --min-length=N  only count lines with at least N characters
//   --                                 end of options; later arguments are file names
//
// Prints "<count> <file>" per file and, for more than one file, a final "<total> total" line.
import fs from 'node:fs';

class UsageError extends Error {}

function parseMinLength(value) {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new UsageError(`--min-length expects a non-negative integer, got ${value === undefined ? 'nothing' : `'${value}'`}`);
  }
  return Number(value);
}

function parseArgs(argv) {
  const opts = { ignoreBlank: false, minLength: 0, files: [] };
  let optionsEnded = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (optionsEnded) {
      opts.files.push(arg);
    } else if (arg === '--') {
      optionsEnded = true;
    } else if (arg === '--ignore-blank' || arg === '-b') {
      opts.ignoreBlank = true;
    } else if (arg === '--min-length' || arg === '-m') {
      opts.minLength = parseMinLength(argv[++i]);
    } else if (arg.startsWith('--min-length=')) {
      opts.minLength = parseMinLength(arg.slice('--min-length='.length));
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new UsageError(`unknown option '${arg}'`);
    } else {
      opts.files.push(arg);
    }
  }
  if (opts.files.length === 0) throw new UsageError('no input files');
  return opts;
}

function countLines(text, { ignoreBlank, minLength }) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines.filter((line) => (!ignoreBlank || line.trim() !== '') && line.length >= minLength).length;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`linecount: ${err.message}\n`);
    return 2;
  }
  let total = 0;
  for (const file of opts.files) {
    const n = countLines(fs.readFileSync(file, 'utf8'), opts);
    total += n;
    console.log(`${n} ${file}`);
  }
  if (opts.files.length > 1) console.log(`${total} total`);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
