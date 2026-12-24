#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleTasks } from './proof/mixed/simple.ts';
import { everyLanguage } from './v2-gate/languages.mjs';
import { everyMessage } from './v2-gate/messages.mjs';
import { simpleTasksUnharmed } from './v2-gate/simple.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [tarball, evidence] = process.argv.slice(2);
if (!tarball || !evidence) throw new Error('usage: node scripts/v2-gate.mjs <candidate.tgz> <folder of raw evidence>');

const packageSha = crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
const { rounds } = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'evidence', 'host-messages.json'), 'utf8'));
const languages = (name) => fs.readFileSync(path.join(root, 'scripts', 'proof', 'languages', name), 'utf8');
const unwritten = () => ({ ok: false, detail: 'its check is not written yet' });
const GATES = [
  ['G0', 'full scan', unwritten],
  ['G1', 'tokens saved', unwritten],
  ['G2', 'quality, time and turns', unwritten],
  ['G3', 'every message', () => everyMessage(path.join(evidence, 'messages'), packageSha, rounds)],
  ['G4', 'languages', () => everyLanguage(path.join(evidence, 'languages'), packageSha, JSON.parse(languages('frozen.json')), languages('skills.json'))],
  ['G5', 'no harm to simple tasks', () => simpleTasksUnharmed(path.join(evidence, 'simple'), packageSha, simpleTasks.map((t) => t.id))],
  ['G6', 'security', unwritten],
  ['G7', 'dashboard', unwritten],
  ['G8', 'stability', unwritten],
  ['G9', 'independence', unwritten],
  ['G10', 'every feature', unwritten],
  ['G11', 'autonomy', unwritten],
  ['G12', 'a single agent', unwritten],
];

console.log(`package ${packageSha}`);
let failed = 0;
for (const [id, title, check] of GATES) {
  const { ok, detail } = check();
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id} ${title}${detail ? `\n      ${detail.replaceAll('\n', '\n      ')}` : ''}`);
}
console.log(failed ? `${failed} of ${GATES.length} gates did not pass; no package may be called 2.0.0` : 'every gate passed');
process.exitCode = failed ? 1 : 0;
