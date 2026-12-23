#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { npmCli } from './npm-cli.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = (...args) => [process.execPath, npmCli(), ...args];
const node = (...args) => [process.execPath, '--disable-warning=ExperimentalWarning', ...args];
const skipAudit = process.argv.includes('--skip-audit');

const steps = [
  ['Node.js 24 or later', () => Number(process.versions.node.split('.')[0]) >= 24 || `Node ${process.version}`],
  ['Repository hygiene (secrets, personal data, links, stray binaries)', node('--import', 'tsx', 'scripts/repo-check.ts')],
  ['Code review register (every file and function reviewed, no open finding)', reviewRegister],
  ['Typecheck', npm('run', 'typecheck')],
  ['Unit, integration, benchmark-threshold, fuzz and stress tests', npm('test')],
  ['Build (bundle, web assets, licence inventory; fails on a disallowed licence)', npm('run', 'build')],
  ['Built CLI starts and reports its version', node('dist/synaptome.mjs', '--version')],
  ['Black-box acceptance tests against the built package', npm('run', 'test:blackbox')],
  ...(skipAudit
    ? []
    : [
        ['Runtime dependency vulnerabilities (npm audit --omit=dev, high and critical fail)', npm('audit', '--omit=dev', '--audit-level=high')],
        ['Development dependency vulnerabilities (high and critical fail unless listed, unexpired, in scripts/audit-exceptions.json)', devAudit],
      ]),
];

function reviewRegister() {
  if (!fs.existsSync(path.join(root, 'docs', 'evidence', 'audit'))) {
    process.stdout.write('SKIPPED: docs/evidence/audit is not part of this copy\n');
    return true;
  }
  const [program, ...args] = node('--import', 'tsx', 'scripts/audit-check.mjs');
  const r = spawnSync(program, args, { cwd: root, stdio: 'inherit' });
  return r.status === 0 || `exit ${r.status}`;
}

function devAudit() {
  const cmd = npm('audit', '--json');
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: root, encoding: 'utf8' });
  let report;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    return `npm audit produced no JSON report (exit ${r.status})`;
  }
  const { exceptions } = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'audit-exceptions.json'), 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  const problems = [];
  for (const [name, v] of Object.entries(report.vulnerabilities ?? {})) {
    for (const via of v.via ?? []) {
      if (typeof via === 'string' || !['high', 'critical'].includes(via.severity)) continue;
      const id = /GHSA-[\w-]+/.exec(via.url ?? '')?.[0] ?? String(via.source);
      const ex = exceptions.find((e) => e.id === id && e.package === name);
      if (!ex) problems.push(`${name}: ${id} (${via.severity}) is not a listed exception`);
      else if (ex.expires < today) problems.push(`${name}: exception ${id} expired on ${ex.expires}; re-check for a fix`);
      else process.stdout.write(`accepted until ${ex.expires}: ${name} ${id} (${ex.via})\n`);
    }
  }
  return problems.length ? problems.join('; ') : true;
}

let failed = null;
for (const [title, cmd] of steps) {
  const t0 = Date.now();
  process.stdout.write(`\n== ${title}\n`);
  let ok;
  let detail = '';
  if (typeof cmd === 'function') {
    const r = cmd();
    ok = r === true;
    detail = ok ? '' : String(r);
  } else {
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: root, stdio: 'inherit' });
    ok = r.status === 0;
    detail = ok ? '' : `exit ${r.status}`;
  }
  process.stdout.write(`-- ${ok ? 'pass' : 'FAIL'} (${Math.round((Date.now() - t0) / 1000)} s)${detail ? `: ${detail}` : ''}\n`);
  if (!ok) {
    failed = title;
    break;
  }
}
process.stdout.write(failed ? `\nCI failed at: ${failed}\n` : `\nAll ${steps.length} checks passed.\n`);
process.exitCode = failed ? 1 : 0;
