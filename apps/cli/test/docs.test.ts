import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { openSystem } from '@synaptome/core';
import { bridgeInit } from '../src/commands/bridge';
import { buildProgram } from '../src/main';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DOCS = ['README.md', 'packaging/README.md', 'docs/INSTALL.md', 'docs/QUICKSTART.md', 'docs/HOSTS.md', 'docs/INTERFACES.md', 'INSTALLATION.md'];

function commandLines(md: string): string[] {
  const out: string[] = [];
  for (const block of md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) for (const line of block[1].split('\n')) if (/^\s*synaptome(\s|$)/.test(line)) out.push(line.trim());
  for (const span of md.replace(/```[\s\S]*?```/g, '').matchAll(/`(synaptome(?:\s[^`]*)?)`/g)) out.push(span[1].trim());
  return out;
}
function tokens(line: string): string[] {
  return line
    .replace(/\s#.*$/, '')
    .replace(/"[^"]*"|'[^']*'/g, ' ARG ')
    .replace(/<[^>]+>/g, ' ARG ')
    .replace(/\[[^\]]*\]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(1);
}
function check(program: Command, line: string): string[] {
  const problems: string[] = [];
  let cmd = program;
  const chain: Command[] = [program];
  let positional = false;
  for (const t of tokens(line)) {
    if (t.startsWith('-')) {
      const name = t.split('=')[0];
      const known = chain.some((c) => c.options.some((o) => o.long === name || o.short === name)) || ['--help', '-h', '--version', '-V'].includes(name);
      if (!known) problems.push(`${line}: unknown option ${name} for "${cmd.name()}"`);
      continue;
    }
    if (positional) continue;
    if (t === 'ARG') {
      positional = true;
      continue;
    }
    const sub = cmd.commands.find((c) => c.name() === t || c.aliases().includes(t));
    if (sub) {
      cmd = sub;
      chain.push(sub);
    } else if (cmd.commands.length && !cmd.registeredArguments.length) problems.push(`${line}: unknown command "${t}"${cmd === program ? '' : ` in "${cmd.name()}"`}`);
    else positional = true;
  }
  return problems;
}

describe('public documentation', () => {
  it.each(['synaptome bridge nosuch', 'synaptome nosuch', 'synaptome skills list --nosuch'])('would report %s', (line) => {
    expect(check(buildProgram(), line)).toHaveLength(1);
  });

  it('only shows commands and options that exist', () => {
    const program = buildProgram();
    const lines = DOCS.flatMap((f) => commandLines(fs.readFileSync(path.join(ROOT, f), 'utf8')).map((l) => ({ f, l })));
    expect(lines.length).toBeGreaterThan(30);
    const problems = lines.flatMap(({ f, l }) => check(program, l).map((p) => `${f}: ${p}`));
    expect(problems).toEqual([]);
  });
});

it('the front pages name the number of hosts that can still be connected', async () => {
  const { loadHosts } = await import('@synaptome/hosts');
  const usable = loadHosts().hosts.filter((h) => h.lifecycle !== 'discontinued').length;
  expect(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')).toContain(`${usable} in all`);
  expect(fs.readFileSync(path.join(ROOT, 'packaging', 'README.md'), 'utf8')).toContain(`${usable} agent hosts are described`);
});

const CURRENT = fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md') && f !== 'DECISIONS.md').map((f) => `docs/${f}`).concat('README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'INSTALLATION.md', 'tests/blackbox/README.md');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function filesIn(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name === 'dist' ? [] : e.isDirectory() ? filesIn(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
}

it('docs/INTERFACES.md names every command and every part of it', () => {
  const text = read('docs/INTERFACES.md');
  const missing = buildProgram().commands.flatMap((c) => {
    const row = text.split('\n').find((l) => l.startsWith(`| \`${c.name()}\` |`));
    if (!row) return [c.name()];
    return c.commands.filter((s) => !row.includes(`\`${s.name()}\``)).map((s) => `${c.name()} ${s.name()}`);
  });
  expect(missing).toEqual([]);
});

it('docs/INTERFACES.md names every view of the workbench and every page of the command center', async () => {
  const { VIEWS } = await import('../../terminal-workbench/src/model');
  const text = read('docs/INTERFACES.md').replace(/\s+/g, ' ');
  expect(text).toContain(`Views: ${VIEWS.map((v) => v.title).join(', ')}.`);
  const places = [...read('apps/command-center/src/main.tsx').matchAll(/^ {2}\{ id: '\w+', title: '([^']+)', icon: '\w+', views: \[(.+)\] \},$/gm)];
  expect(places.length).toBeGreaterThan(5);
  for (const [, title, pages] of places) expect(text).toContain(`| ${title} | ${[...pages.matchAll(/\['\w+', '([^']+)'\]/g)].map((m) => m[1]).join(', ')} |`);
});

it('the current documents name only files and tests that exist', () => {
  const all = ['apps', 'packages', 'scripts', 'tests'].flatMap(filesIn);
  const names = new Set(all.map((f) => path.basename(f)));
  const wrong = CURRENT.flatMap((file) =>
    [...read(file).matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).filter((ref) => {
      if (/[*<>{}$]/.test(ref)) return false;
      if (/^(docs|packages|apps|scripts|tests)\//.test(ref)) return !fs.existsSync(path.join(ROOT, ref));
      return /^[\w.-]+\.test\.ts$/.test(ref) && !names.has(ref);
    }).map((ref) => `${file}: ${ref}`),
  );
  expect(wrong).toEqual([]);
});

it('the current documents describe this version, not the plan it was built by', () => {
  const wrong = CURRENT.flatMap((file) => read(file).split('\n').filter((l) => /\bPhase \d|\bplan NG\b|NOT STARTED|Until the project has a public home/.test(l)).map((l) => `${file}: ${l.slice(0, 100)}`));
  expect(wrong).toEqual([]);
});

it('docs/INSTALLATION_POLICIES.md lists every check of the promotion gate', () => {
  const gate = read('packages/acquisition/src/index.ts').split("id: 'tiered-promotion-gate'")[1];
  const checks = new Set([...gate.matchAll(/\badd\('([\w-]+)'/g)].map((m) => m[1]));
  const listed = read('docs/INSTALLATION_POLICIES.md').split('## Promotion gate')[1].split('Outcomes:')[0].match(/^\d+\. /gm);
  expect(checks.size).toBeGreaterThan(10);
  expect(listed).toHaveLength(checks.size);
});

it('INSTALLATION.md names every file that connecting a project writes', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-docs-'));
  const project = path.join(home, 'project');
  fs.mkdirSync(project);
  const sys = openSystem(path.join(home, 'data'));
  try {
    bridgeInit(sys, project, { hook: true, mcp: true });
    const written = fs.readdirSync(project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(project, path.join(e.parentPath, e.name)).replaceAll('\\', '/').replace(/SKILL\.md$/, ''));
    const text = read('INSTALLATION.md');
    expect(written.length).toBeGreaterThan(3);
    expect(written.filter((f) => !text.includes(`\`${f}\``))).toEqual([]);
    expect(text).not.toMatch(/configuration is never edited/);
  } finally {
    sys.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

it('the pages state what holds for this version', () => {
  expect(CURRENT.filter((f) => /synaptome-\d+\.\d+\.\d+\.tgz/.test(read(f)))).toEqual([]);
  expect(read('docs/INSTALL.md')).not.toMatch(/About 2 MB|not yet verified/);
  expect(read('CONTRIBUTING.md')).toContain('packages/hosts/manifests');
  expect(read('CONTRIBUTING.md')).not.toContain('implement `HostAdapter`');
  expect(read('docs/BENCHMARKS.md')).not.toMatch(/Every figure here comes from a file or a command in this repository\./);
});

it('a clone has the same line ends on every system', () => {
  expect(fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8')).toMatch(/^\* text=auto eol=lf$/m);
});

it('every workflow has read access only and runs actions at an exact revision', () => {
  const dir = path.join(ROOT, '.github', 'workflows');
  for (const file of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    expect(text, file).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(text, file).not.toMatch(/secrets\.|contents: write/);
    for (const [, action] of text.matchAll(/uses: (\S+)/g)) expect(action, file).toMatch(/@[0-9a-f]{40}$/);
  }
});

it('a measurement leaves room for the checks of the same push, so that fifteen jobs run at once at most', () => {
  const read = (file: string) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
  const checks = /os: \[(.+)\]/.exec(read('ci.yml'))![1]!.split(',').length;
  for (const file of ['phrases.yml', 'proof-trial.yml', 'tool-choice.yml']) {
    const most = [...read(file).matchAll(/max-parallel: (\d+)/g)].map(([, jobs]) => Number(jobs));
    expect(most, file).toHaveLength(1);
    expect(most[0]! + checks, file).toBeLessThanOrEqual(15);
  }
});

it('a run fetches the skills of the crowded computer once and shares them between its jobs', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'proof-trial.yml'), 'utf8');
  expect(text.match(/node scripts\/proof\/crowd\.ts/g)).toHaveLength(1);
  const [kept, taken] = [...text.matchAll(/path: skills\n +key: (.+)/g)].map(([, key]) => key);
  expect(kept).toContain('scripts/proof/crowd.json');
  expect(taken).toBe(kept);
  expect(text).toContain('fail-on-cache-miss: true');
});

it('a run builds the package once, and only its jobs with Synaptome get it', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'proof-trial.yml'), 'utf8');
  expect(text.match(/npm run build/g)).toHaveLength(1);
  expect(text.match(/npm pack --pack-destination \.\.\/whole/g)).toHaveLength(1);
  expect(text.match(/npm pack --pack-destination \.\.\/candidate\)\n +echo "\$\(cat parts\/sha256\.txt\) {2}\$\(ls candidate\/\*\.tgz\)" \| sha256sum -c\n/g)).toHaveLength(2);
  expect(text.match(/npm pack/g)).toHaveLength(3);
  expect(text).toContain("needs.package.result != 'failure'");
  expect(text).toMatch(/if: matrix\.job\.synaptome\n +uses: actions\/download-artifact@/);
  expect(text).toContain('--package candidate/*.tgz');
  expect(text.indexOf('encoder.sh packages/language/encoder')).toBeLessThan(text.indexOf('npm run build'));
});

it('docs/HOSTS.md shows exactly what the recorded host checks prove', async () => {
  const { docFile, withMatrix } = await import('../../../scripts/host-doc');
  const text = fs.readFileSync(docFile, 'utf8').replace(/\r\n/g, '\n');
  expect(text, 'run: npx tsx scripts/host-doc.ts').toBe(withMatrix(text));
  expect(text).toContain('| [OpenCode](');
});

it('docs/BENCHMARKS.md shows exactly what the recorded sessions say', async () => {
  const { benchFile, withResults } = await import('../../../scripts/autonomy-doc');
  const text = fs.readFileSync(benchFile, 'utf8').replace(/\r\n/g, '\n');
  expect(text, 'run: npx tsx scripts/autonomy-doc.ts').toBe(withResults(text));
});
