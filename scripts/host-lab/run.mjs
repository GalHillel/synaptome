#!/usr/bin/env node
/**
 * The host lab: real agent hosts in throw-away containers, checked against the built package (npm run build first).
 * Each host gets its own container with no access to this machine's files, accounts or settings.
 *
 *   node scripts/host-lab/run.mjs [host ...] [--record]     --record writes packages/hosts/evidence/<host>.json
 *
 * Needs Docker and network access. Hosts whose licence or installer needs a person are not here; see docs/HOSTS.md.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const npm = (p) => `npm install -g --no-fund --no-audit ${p}`;
const apt = (p) => `apt-get update -qq && apt-get install -y -qq ${p} >/dev/null`;
/** `env` and `trust` stand in for the person who trusts the folder: only here, where nothing else exists. */
const HOSTS = {
  'claude-code': { install: npm('@anthropic-ai/claude-code'), scopes: ['project'], env: { DISABLE_AUTOUPDATER: '1' }, trust: `node -e 'const fs=require("fs"),f="/root/.claude.json",c=fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):{};c.projects={...c.projects,"/work/project":{...(c.projects||{})["/work/project"],hasTrustDialogAccepted:true,enabledMcpjsonServers:["synaptome"]}};fs.writeFileSync(f,JSON.stringify(c))'` },
  codex: { install: npm('@openai/codex'), scopes: ['user', 'project'], prepare: 'mkdir -p ~/.codex && printf \'# my settings\\nmodel = "gpt-5"\\n\\n[projects."/work/project"]\\ntrust_level = "trusted"\\n\' > ~/.codex/config.toml', extra: [{ feature: 'instructions', scope: 'project', command: 'cd /work/project && codex debug prompt-input hello', expect: 'Project rules', says: 'AGENTS.md is part of the prompt Codex builds' }] },
  'gemini-cli': { install: npm('@google/gemini-cli'), scopes: ['user', 'project'], env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' }, prepare: 'mkdir -p ~/.gemini && printf \'{\\n  "ui": { "theme": "Default" }\\n}\\n\' > ~/.gemini/settings.json' },
  opencode: { install: npm('opencode-ai'), scopes: ['user', 'project'], prepare: 'mkdir -p ~/.config/opencode && printf \'{\\n  // mine\\n  "autoupdate": false\\n}\\n\' > ~/.config/opencode/opencode.json', extra: [{ feature: 'skills', command: 'opencode debug skill', expect: '"name": *"synaptome"', says: 'the host lists the bridge skill' }] },
  'copilot-cli': { install: npm('@github/copilot'), scopes: ['user', 'project'], env: { COPILOT_AUTO_UPDATE: 'false' }, extra: [{ feature: 'instructions', scope: 'project', command: 'copilot instruction list --json', expect: 'AGENTS\\.md', says: 'AGENTS.md is listed as an instruction source' }] },
  cline: { install: npm('cline'), scopes: ['user', 'project'], env: { CLINE_TRUST_WORKSPACE: '1' } },
  openclaw: { install: npm('openclaw'), scopes: ['user'], prepare: 'mkdir -p ~/.openclaw && printf \'{\\n  // mine\\n}\\n\' > ~/.openclaw/openclaw.json', extra: [{ feature: 'mcp', command: 'openclaw mcp doctor --probe --json', expect: 'synaptome', says: 'the host probed the server' }] },
  amp: { install: npm('@ampcode/cli'), scopes: ['user', 'project'] },
  'grok-build': { install: npm('@xai-official/grok'), scopes: ['user', 'project'], extra: [{ feature: 'mcp', command: 'grok mcp doctor --json', expect: 'synaptome', says: 'the host tested the server' }] },
  goose: { install: `${apt('curl bzip2 libxcb1 libdbus-1-3 ca-certificates libgomp1')} && curl -fsSL https://github.com/aaif-goose/goose/releases/latest/download/download_cli.sh | CONFIGURE=false GOOSE_BIN_DIR=/usr/local/bin bash`, scopes: ['user', 'project'], prepare: 'mkdir -p ~/.config/goose && printf \'# mine\\nGOOSE_PROVIDER: ollama # local\\nextensions:\\n  developer:\\n    enabled: true\\n    type: builtin\\n    name: developer\\n\' > ~/.config/goose/config.yaml' },
  'qwen-code': { install: npm('@qwen-code/qwen-code'), scopes: ['user', 'project'] },
  'kilo-code': { install: npm('@kilocode/cli'), scopes: ['user', 'project'] },
  pi: { install: npm('@earendil-works/pi-coding-agent'), scopes: ['user', 'project'] },
  droid: { install: npm('droid'), scopes: ['user', 'project'] },
};

const args = process.argv.slice(2);
const record = args.includes('--record');
const known = fs.readdirSync(path.join(root, 'packages', 'hosts', 'manifests')).map((f) => f.replace(/\.json$/, ''));
const wanted = args.filter((a) => !a.startsWith('--'));
const list = (wanted.length ? wanted : Object.keys(HOSTS)).filter((h) => known.includes(h) || console.log(`${h}: no manifest`));
const outDir = path.join(root, '.tmp', 'host-lab');
fs.mkdirSync(outDir, { recursive: true });
// A copy, so a new build during a long run cannot change what is being tested.
const dist = path.join(outDir, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(path.join(root, 'dist'), dist, { recursive: true });
let failed = 0;
for (const id of list) {
  const t0 = Date.now();
  const spec = { id, ...HOSTS[id] };
  const r = spawnSync('docker', ['run', '--rm', '-i', '--memory', '3g', '-e', `LAB_SPEC=${JSON.stringify(spec)}`, '-v', 'synaptome-lab-npm:/root/.npm', '-v', `${dist}:/opt/synaptome:ro`, '-v', `${path.join(root, 'scripts', 'host-lab', 'inside.mjs')}:/lab/inside.mjs:ro`, 'node:24-slim', 'node', '/lab/inside.mjs'], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 900_000, env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  fs.writeFileSync(path.join(outDir, `${id}.log`), `${r.stdout}\n----- stderr\n${r.stderr}`);
  // One-time sign-in codes that a host prints are not evidence.
  const line = /^@@EVIDENCE (.+)$/m.exec((r.stdout ?? '').replace(/\b(?=[A-Z0-9-]*\d)[A-Z0-9]{3,4}(-[A-Z0-9]{3,4}){1,2}\b/g, '(code removed)'));
  const ev = line ? JSON.parse(line[1]) : null;
  if (!ev || ev.installFailed) {
    failed++;
    console.log(`${id}: NOT RUN (${(ev?.installFailed ?? r.stderr ?? 'no output').replace(/\s+/g, ' ').slice(-240)})`);
    continue;
  }
  console.log(`${id} ${ev.hostVersion}  ${Math.round((Date.now() - t0) / 1000)} s`);
  for (const c of ev.checks) console.log(`  ${c.result.padEnd(5)} ${c.feature.padEnd(13)} ${c.stage.padEnd(12)} ${c.detail.slice(0, 190)}`);
  if (ev.checks.some((c) => c.result === 'fail')) failed++;
  if (record) fs.writeFileSync(path.join(root, 'packages', 'hosts', 'evidence', `${id}.json`), `${JSON.stringify(ev, null, 2)}\n`);
}
process.exitCode = failed ? 1 : 0;
