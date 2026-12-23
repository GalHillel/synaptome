import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { localTime, terminalJson, terminalText } from '../src/index';

describe('text for a terminal', () => {
  it('keeps line breaks and tabs and replaces every other control and direction character', () => {
    expect(terminalText('a\tb\r\nc\n')).toBe('a\tb\nc\n');
    expect(terminalText('x\x1b[2Jy\x9bz\x7f\rq\u202etxt\u2066')).toBe('x\ufffd[2Jy\ufffdz\ufffd\ufffdq\ufffdtxt\ufffd');
    expect(terminalText('שלום 日本語 e\u0301 👩\u200d💻')).toBe('שלום 日本語 e\u0301 👩\u200d💻');
  });

  it('escapes in JSON what a terminal would obey, without changing the value', () => {
    const value = { name: 'x\x9b31m\x7f\x1b[2J\u202etxt\u2066 שלום' };
    expect(terminalJson(value)).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/);
    expect(terminalJson(value)).toContain('שלום');
    expect(JSON.parse(terminalJson(value))).toEqual(value);
  });

  it('shows a time in the time zone of the computer', () => {
    const module = pathToFileURL(path.resolve(import.meta.dirname, '../src/text.ts')).href;
    const code = `import { localTime } from ${JSON.stringify(module)}; process.stdout.write(localTime('2026-01-15T23:30:05.000Z'));`;
    const at = (TZ: string) => spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { env: { ...process.env, TZ }, encoding: 'utf8', cwd: path.resolve(import.meta.dirname, '../../..') }).stdout;
    expect(at('Asia/Jerusalem')).toBe('2026-01-16 01:30:05');
    expect(at('UTC')).toBe('2026-01-15 23:30:05');
    expect(localTime(null)).toBe('');
    expect(localTime('not a date')).toBe('');
  });
});
