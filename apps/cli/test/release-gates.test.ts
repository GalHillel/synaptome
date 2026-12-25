import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditProblems } from '../../../scripts/dev-audit.mjs';
import { writeThirdPartyLicenses } from '../../../scripts/licenses';
import { npmCli } from '../../../scripts/npm-cli.mjs';
import { answerIn } from '../../../scripts/terminal-answer.mjs';

afterEach(() => void vi.restoreAllMocks());

describe('the gate for known vulnerabilities', () => {
  const report = (severity: string) => JSON.stringify({ vulnerabilities: { pkg: { via: [{ severity, url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc' }] } } });
  const exception = (expires: string) => [{ id: 'GHSA-aaaa-bbbb-cccc', package: 'pkg', expires, via: 'tool' }];

  it.each([
    ['an answer that is not JSON', 'offline'],
    ['no answer', ''],
    ['a failed request', '{"message":"request failed","error":{"code":"ENOTFOUND","summary":"registry not reached"}}'],
    ['an error next to an empty list', '{"error":{"code":"E503"},"vulnerabilities":{}}'],
    ['a report without the list', '{"metadata":{}}'],
    ['an empty value', 'null'],
  ])('fails on %s', (_, text) => {
    expect(auditProblems(text, [], '2026-12-23').problems).toHaveLength(1);
  });

  it('passes a finished report without serious problems, and fails on one that is not excepted', () => {
    expect(auditProblems('{"vulnerabilities":{}}', [], '2026-12-23').problems).toEqual([]);
    expect(auditProblems(report('moderate'), [], '2026-12-23').problems).toEqual([]);
    expect(auditProblems(report('high'), [], '2026-12-23').problems).toEqual([expect.stringContaining('not a listed exception')]);
    expect(auditProblems(report('critical'), exception('2026-12-22'), '2026-12-23').problems).toEqual([expect.stringContaining('expired')]);
    expect(auditProblems(report('high'), exception('2026-12-24'), '2026-12-23')).toMatchObject({ problems: [], accepted: [expect.stringContaining('pkg')] });
  });
});

describe('the gate for the licences of bundled packages', () => {
  function write(license: string, withoutFile = false) {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-licences-'));
    try {
      fs.writeFileSync(path.join(dist, 'build-info.json'), JSON.stringify({ version: '1.0.0', bundledPackages: { zod: 1 } }));
      const read = fs.readFileSync.bind(fs);
      vi.spyOn(fs, 'readFileSync').mockImplementation(((file: string, options: any) =>
        String(file).endsWith(path.join('zod', 'package.json')) ? JSON.stringify({ version: '1.0.0', license, author: 'A. Writer' }) : read(file, options)) as typeof fs.readFileSync);
      if (withoutFile) vi.spyOn(fs, 'readdirSync').mockReturnValue([]);
      const out = path.join(dist, 'licences.md');
      let error = '';
      try {
        writeThirdPartyLicenses(dist, out);
      } catch (e: any) {
        error = e.message;
      }
      return { error, written: fs.existsSync(out), text: fs.existsSync(out) ? read(out, 'utf8') : '' };
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  }

  it.each(['MIT', '(MIT OR GPL-3.0-only)', 'MIT AND ISC'])('accepts %s', (license) => {
    expect(write(license)).toMatchObject({ error: '', written: true });
  });
  it.each(['(MIT) AND (GPL-3.0-only)', '(MIT OR ISC) AND GPL-3.0-only', 'GPL-3.0-only', 'UNKNOWN'])('refuses %s before the document is written', (license) => {
    expect(write(license)).toMatchObject({ error: expect.stringContaining('not allowed'), written: false });
  });

  it('gives the text and the author of an MIT package that has no licence file', () => {
    const { text } = write('MIT', true);
    expect(text).toMatch(/## zod 1\.0\.0 \(MIT\)\s+Published under the MIT licence without a licence file\. Author: A\. Writer\.[^]*?Permission is hereby granted/);
  });

  it('refuses a package under another licence when its text is missing', () => {
    expect(write('ISC', true)).toMatchObject({ error: expect.stringContaining('without its licence text: zod'), written: false });
  });

  it('credits every model that the package holds, with its author, source and licence text', () => {
    const { text } = write('MIT');
    const { models } = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
    for (const [name, model] of Object.entries<any>(models)) {
      const part = text.slice(text.indexOf(`## ${name} ${model.version} (MIT)`));
      expect(part.slice(0, 400)).toContain(`Author: ${model.author}. Source: ${model.repository}.`);
      expect(part.slice(0, 1600)).toContain('The above copyright notice and this permission notice shall be included');
    }
    expect(Object.keys(models)).toHaveLength(2);
  });
});

it('the smoke run of a package that does not start fails, and still writes what it saw', { timeout: 120_000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-smoke-'));
  try {
    const npm = (...args: string[]) => spawnSync(process.execPath, [npmCli(), ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'synaptome', version: '0.0.1' }));
    expect(npm('pack').status).toBe(0);
    const skill = path.join(dir, 'api-design-principles');
    fs.mkdirSync(skill);
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: api-design-principles\n---\nText\n');
    const env = { ...process.env, HOME: dir, USERPROFILE: dir };
    const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../../../scripts/release-smoke.mjs'), path.join(dir, 'run'), path.join(dir, 'synaptome-0.0.1.tgz'), skill], { encoding: 'utf8', env, timeout: 100_000 });
    expect(r.status, r.stderr).toBe(1);
    const { version, results } = JSON.parse(fs.readFileSync(path.join(dir, 'run', 'smoke-results.json'), 'utf8'));
    expect(version).toBe('0.0.1');
    expect(results.find((x: { name: string }) => x.name === 'installed package starts')).toMatchObject({ ok: false });
    expect(results.at(-1)).toMatchObject({ name: 'the smoke run reaches its end', ok: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('an answer typed into a terminal', () => {
  const terminal = (question: string, code: number | null) => {
    let data = (_: string) => {};
    let exit = (_: { exitCode: number }) => {};
    const written: string[] = [];
    const p = {
      written,
      onData: (f: typeof data) => { data = f; setTimeout(() => data(question)); },
      onExit: (f: typeof exit) => { exit = f; },
      write: (text: string) => { written.push(text); if (code !== null) setTimeout(() => exit({ exitCode: code })); },
      kill: () => exit({ exitCode: 1 }),
    };
    return p;
  };

  it('is given once, and the program ends by itself', async () => {
    const p = terminal('Type it; anything else cancels: ', 3);
    expect(await answerIn(p, 'yes')).toMatchObject({ code: 3, asked: true, timedOut: false });
    expect(p.written).toEqual(['yes\r']);
  });

  it('is told apart from a program that had to be stopped', async () => {
    expect(await answerIn(terminal('Type it; anything else cancels: ', null), 'no', 50)).toMatchObject({ code: 1, asked: true, timedOut: true });
  });
});
