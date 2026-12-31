#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegister } from './audit-check.mjs';
import { inventory } from './audit-scan.mjs';
import { FROZEN, changedSince } from './proof/freeze.ts';
import { mixedTasks } from './proof/mixed/index.ts';
import { simpleTasks } from './proof/mixed/simple.ts';
import { SETTINGS } from './proof/plan.ts';
import { FAMILIES, VERSIONS } from './proof/routine-tasks.ts';
import { sourceRevision } from './revision.ts';
import { everyLanguage } from './v2-gate/languages.mjs';
import { everyMessage } from './v2-gate/messages.mjs';
import { buildRecord, fullScan } from './v2-gate/scan.mjs';
import { proven, readSessions } from './v2-gate/sessions.mjs';
import { simpleTasksUnharmed } from './v2-gate/simple.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [tarball, evidence] = process.argv.slice(2);
if (!tarball || !evidence) throw new Error('usage: node scripts/v2-gate.mjs <candidate.tgz> <folder of raw evidence>');

const packageSha = crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
const { rounds } = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'evidence', 'host-messages.json'), 'utf8'));
const languages = (name) => fs.readFileSync(path.join(root, 'scripts', 'proof', 'languages', name), 'utf8');
const { agent, runtime, model, context, minutes, crowd, sampledVersions: sampled } = SETTINGS;
const families = Object.keys(FAMILIES);
const proof = proven(
  readSessions(path.join(evidence, 'sessions'), packageSha, { agent, runtime: runtime.sha256, model: model.sha256, context, minutes, crowd: crowd.sha256 }),
  {
    allowedLoss: JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'proof', 'quality.json'), 'utf8')).allowedLoss,
    mixed: mixedTasks.map((t) => ({ task: t.id, type: t.type })), simple: simpleTasks.map((t) => t.id),
    routine: [{ environment: 'crowded', families, versions: VERSIONS, sampled }, { environment: 'clean', families: families.slice(0, 1), versions: VERSIONS, sampled }],
  },
  changedSince(JSON.parse(fs.readFileSync(FROZEN, 'utf8'))),
);
const MEASURED = `Only ${agent} with ${model.name} was measured. Paid models and Claude Code were not.`;
const onlyThere = ({ ok, detail }) => ({ ok, detail: [detail, MEASURED].filter(Boolean).join('\n') });
const unwritten = () => ({ ok: false, detail: 'its check is not written yet' });
const GATES = [
  ['G0', 'full scan', () => fullScan(buildRecord(tarball), sourceRevision(root), inventory(), loadRegister())],
  ['G1', 'tokens saved', () => onlyThere(proof.G1)],
  ['G2', 'quality not harmed, time and turns', () => onlyThere(proof.G2)],
  ['G3', 'every message', () => everyMessage(path.join(evidence, 'messages'), packageSha, rounds)],
  ['G4', 'languages', () => everyLanguage(path.join(evidence, 'languages'), packageSha, JSON.parse(languages('frozen.json')), languages('skills.json'), JSON.parse(languages('work.json')))],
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
