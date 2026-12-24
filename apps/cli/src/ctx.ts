import path from 'node:path';
import type { Command } from 'commander';
import { AuthorityError, PRODUCT, type Sys, cannotWrite, env, openSystem, openToRead, pathsFor, resolveHome, setOrigin, terminalJson, terminalText } from '@synaptome/core';
import { refreshAudits } from '@synaptome/acquisition';
import { appContainerCopies } from '@synaptome/service';

export const EXIT = { ok: 0, error: 1, usage: 2, blocked: 3, notFound: 4, unavailable: 5 } as const;

export class CliError extends Error {
  constructor(message: string, public code: number = EXIT.error, public hint?: string, public data?: unknown) {
    super(message);
  }
}

export const DAY_SECONDS = 86_400;

export function whole(value: string, option: string, o?: { min?: number; max?: number }): number;
export function whole(value: string | undefined, option: string, o?: { min?: number; max?: number }): number | undefined;
export function whole(value: string | undefined, option: string, o: { min?: number; max?: number } = {}): number | undefined {
  if (value == null) return undefined;
  const min = o.min ?? 1;
  const n = value.trim() === '' ? Number.NaN : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > (o.max ?? n)) throw new CliError(`${option} must be a whole number ${o.max == null ? `of ${min} or more` : `from ${min} to ${o.max}`}`, EXIT.usage);
  return n;
}

export function oneOf(value: string | undefined, option: string, allowed: readonly string[]) {
  if (value != null && !allowed.includes(value)) throw new CliError(`${option} has no value "${value}"`, EXIT.usage, `use one of: ${allowed.join(', ')}`);
}

export interface Ctx {
  sys: Sys;
  json: boolean;
  out(data: unknown, human: () => string): void;
}

export function damagedDatabase(e: any, home?: string, copiesOf = appContainerCopies): CliError | null {
  const kind = e?.errcode & 255;
  if (e?.code !== 'ERR_SQLITE_ERROR' || (kind !== 11 && kind !== 26)) return null;
  let dbFile: string = PRODUCT.dbFile;
  try {
    dbFile = pathsFor(resolveHome(home)).db;
  } catch {
  }
  const twin = kind === 11 ? copiesOf(path.dirname(dbFile)).copies[0] : undefined;
  if (twin)
    return new CliError(
      `This program sees a mix of two ${PRODUCT.name} data folders, so SQLite cannot read the database (${e.errstr ?? e.message}). Your data is probably intact. Nothing was changed.`,
      EXIT.unavailable,
      `Windows gives programs started by the app "${twin.package}" their own copy of AppData. Check the real one from a normal terminal: ${PRODUCT.bin} doctor. To use both, keep the data folder outside AppData: ${PRODUCT.bin} --home "%USERPROFILE%\\.${PRODUCT.bin}" init`,
      { reason: 'app-container', copy: twin.path },
    );
  return new CliError(
    `The ${PRODUCT.name} database ${dbFile} is damaged (SQLite: ${e.errstr ?? e.message}). Nothing was changed.`,
    EXIT.error,
    `copy the whole folder ${path.dirname(dbFile)} somewhere safe before anything else; do not delete the ${PRODUCT.dbFile}-wal file. The main file may still open without its write-ahead log (try it on the copy); pre-upgrade and daily copies, if any, are in its backups folder`,
  );
}

export const print = (text: string) => void process.stdout.write(`${terminalText(text)}\n`);
export const tell = (text: string) => void process.stderr.write(`${terminalText(text)}\n`);
export const printJson = (value: unknown) => void process.stdout.write(`${terminalJson(value)}\n`);

export function reportError(err: any, json: boolean, home?: string) {
  const e = err instanceof AuthorityError ? new CliError(err.message, EXIT.blocked, err.hint, { reason: err.code }) : (damagedDatabase(err, home) ?? err);
  const code = e instanceof CliError ? e.code : EXIT.error;
  const payload = { ok: false, error: { code, message: e?.message ?? String(e), hint: e?.hint, data: e?.data } };
  if (json) printJson(payload);
  else process.stderr.write(terminalText(`error: ${payload.error.message}${e?.hint ? `\n  hint: ${e.hint}` : ''}\n`));
  if (env('DEBUG') && e?.stack) process.stderr.write(e.stack + '\n');
  process.exitCode = code;
}

function openAnyway(home?: string): Sys {
  try {
    return openSystem(home);
  } catch (e) {
    if (!cannotWrite(e)) throw e;
    return openToRead(home);
  }
}

function checkAgain(sys: Sys, reads: boolean) {
  try {
    refreshAudits(sys);
  } catch (e) {
    if (reads && cannotWrite(e)) throw new CliError('Approved skills wait for a check by newer rules, and the data folder cannot be written from here, so nothing was served', EXIT.blocked, `run this once in a terminal of your own: ${PRODUCT.bin} status`);
    throw e;
  }
}

export function action<A extends any[]>(fn: (ctx: Ctx, ...args: A) => Promise<void> | void, { reads = false } = {}) {
  return async (...args: any[]) => {
    const cmd: Command = args[args.length - 1];
    const g = cmd.optsWithGlobals();
    const json = !!g.json;
    let sys: Sys | undefined;
    try {
      setOrigin('cli');
      sys = reads ? openAnyway(g.home) : openSystem(g.home);
      checkAgain(sys, reads);
      const ctx: Ctx = {
        sys,
        json,
        out(data, human) {
          if (json) printJson(data);
          else print(human());
        },
      };
      await fn(ctx, ...(args as unknown as A));
    } catch (err) {
      reportError(err, json, g.home);
    } finally {
      try {
        sys?.close();
      } catch {
      }
    }
  };
}

export function table(rows: Record<string, unknown>[], cols: { key: string; title?: string; max?: number }[]): string {
  if (!rows.length) return '(none)';
  const cell = (v: unknown) => (v == null ? '' : String(v).replace(/[\r\n\t]+/g, ' '));
  const widths = cols.map((c) => Math.min(c.max ?? 60, Math.max((c.title ?? c.key).length, ...rows.map((r) => cell(r[c.key]).length))));
  const fit = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + '…' : s.padEnd(w));
  const line = (vals: string[]) => vals.map((v, i) => fit(v, widths[i])).join('  ').trimEnd();
  return [line(cols.map((c) => (c.title ?? c.key).toUpperCase())), line(widths.map((w) => '-'.repeat(w))), ...rows.map((r) => line(cols.map((c) => cell(r[c.key]))))].join('\n');
}

export const kv = (pairs: [string, unknown][]) => {
  const w = Math.max(...pairs.map(([k]) => k.length));
  return pairs.map(([k, v]) => `${k.padEnd(w)}  ${v ?? ''}`).join('\n');
};
