// Runs inside a disposable container (scripts/host-lab/run.mjs): installs one real host, connects it with the built
// Synaptome package beside settings a person already had, asks the host's own program what it loaded, disconnects, and
// compares every file. No account, key or model is involved. Prints one JSON line starting with @@EVIDENCE.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const spec = JSON.parse(process.env.LAB_SPEC);
const log = (...a) => console.error('[lab]', ...a);
const sh = (cmd, opts = {}) => spawnSync('bash', ['-lc', cmd], { encoding: 'utf8', timeout: 420_000, maxBuffer: 1 << 26, ...opts });
const HOME = '/root';
const PROJECT = '/work/project';
const DATA = '/work/synaptome-home';
const S = (args, opts = {}) => spawnSync('node', ['/opt/synaptome/synaptome.mjs', '--home', DATA, ...args], { encoding: 'utf8', cwd: PROJECT, maxBuffer: 1 << 26, timeout: 180_000, env: { ...process.env, ...spec.env }, ...opts });
const json = (r) => { try { return JSON.parse(r.stdout); } catch { return { ok: false, error: { message: (r.stdout + r.stderr).slice(-800) } }; } };

const i = sh(spec.install);
if (i.status !== 0) { console.log(`@@EVIDENCE ${JSON.stringify({ host: spec.id, installFailed: (i.stderr || i.stdout).slice(-600) })}`); process.exit(0); }
log('installed', spec.id);
fs.mkdirSync(PROJECT, { recursive: true });
sh(`cd ${PROJECT} && (command -v git >/dev/null && git init -q . || mkdir -p .git) && echo '# Project rules' > AGENTS.md && echo '{"name":"lab"}' > package.json`);
if (spec.prepare) log('prepare', sh(spec.prepare, { cwd: PROJECT }).stderr.slice(-300));
S(['init']);

/** Every file of the project and of the folders the host's manifest can touch, by content. */
function snapshot(m) {
  const out = {};
  const roots = [PROJECT, ...['.claude', '.codex', '.gemini', '.config', '.copilot', '.cline', '.agents', '.grok', '.openclaw', '.kiro', '.hermes', '.cursor', '.qwen', '.factory'].map((d) => path.join(HOME, d))];
  for (const r of roots) if (fs.existsSync(r)) for (const f of fs.readdirSync(r, { recursive: true, withFileTypes: true })) if (f.isFile()) { const p = path.join(f.parentPath, f.name); if (!/node_modules|\.git\/|\/logs?\/|\/cache\/|\.lock$|\.sqlite|\.db/i.test(p)) out[p] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
  return out;
}

const checks = [];
const transcript = [];
let version = 'unknown';
for (const scope of spec.scopes) {
  const flag = scope === 'user' ? ['--user'] : ['--project', PROJECT];
  const before = snapshot();
  const plan = json(S(['--json', 'hosts', 'connect', spec.id, ...flag, '--dry-run']));
  if (!plan.ok) { checks.push({ feature: 'lifecycle', stage: 'placed', result: 'fail', detail: `${scope}: preview failed: ${plan.error?.message}` }); continue; }
  const con = json(S(['--json', 'hosts', 'connect', spec.id, ...flag, '--yes', '--expect', plan.plan.fingerprint]));
  if (!con.ok) { checks.push({ feature: 'lifecycle', stage: 'placed', result: 'fail', detail: `${scope}: connect failed: ${con.error?.message}` }); continue; }
  const connected = snapshot();
  if (spec.trust) sh(spec.trust, { cwd: PROJECT });
  const chk = json(S(['--json', 'hosts', 'check', spec.id, ...flag]));
  version = chk.version ?? version;
  transcript.push({ scope, check: chk });
  for (const c of chk.checks ?? []) {
    const loaded = c.what === 'skills' || (c.what === 'mcp' && chk.handshake);
    checks.push({ feature: c.what, stage: c.sees && loaded ? 'loaded' : 'config-read', result: c.sees ? 'pass' : 'fail', command: c.command, detail: c.sees ? `${scope} scope: ${c.what === 'mcp' ? (chk.handshake ? `the host started the server and completed the MCP handshake as "${chk.handshake.client}" ${chk.handshake.clientVersion ?? ''} (protocol ${chk.handshake.protocol})` : 'the host lists the server from the file Synaptome wrote') : 'the host lists the bridge skill'}` : `${scope} scope: not in the output of the command (exit ${c.status}): ${c.output.replace(/\s+/g, ' ').slice(0, 220)}` });
  }
  for (const x of (spec.extra ?? []).filter((e) => !e.scope || e.scope === scope)) {
    const r = sh(x.command, { cwd: PROJECT, env: { ...process.env, ...spec.env } });
    const sees = new RegExp(x.expect, 'i').test(r.stdout + r.stderr);
    transcript.push({ scope, command: x.command, sees, output: (r.stdout + r.stderr).slice(0, 1500) });
    checks.push({ feature: x.feature, stage: 'loaded', result: sees ? 'pass' : 'fail', command: x.command, detail: sees ? `${scope} scope: ${x.says}` : `${scope} scope: expected text not found: ${(r.stdout + r.stderr).replace(/\s+/g, ' ').slice(0, 200)}` });
  }
  // Some hosts rewrite their own settings when they run (OpenCode adds "$schema"). That change is theirs and must stay.
  const ran = snapshot();
  const dis = json(S(['--json', 'hosts', 'disconnect', spec.id, ...flag]));
  const after = snapshot();
  const touched = con.plan.changes.map((c) => c.file);
  const byHost = touched.filter((f) => ran[f] !== connected[f]);
  const lost = Object.keys(before).filter((f) => touched.includes(f) && !byHost.includes(f) && after[f] !== before[f]);
  const left = touched.filter((f) => !byHost.includes(f) && !(f in before) && f in after);
  const traces = byHost.filter((f) => f in after && /synaptome/i.test(fs.readFileSync(f, 'utf8')));
  checks.push({ feature: 'lifecycle', stage: 'loaded', result: dis.ok && !lost.length && !left.length && !traces.length ? 'pass' : 'fail', detail: !lost.length && !left.length && !traces.length ? `${scope} scope: ${touched.length} file(s) written; after disconnecting, every file is byte-identical to before${byHost.length ? `, except ${byHost.map((f) => path.basename(f)).join(', ')}, which the host itself changed while running (its change is kept, nothing of Synaptome is left)` : ''}` : `${scope} scope: changed ${lost.join(', ')} left ${left.join(', ')} traces in ${traces.join(', ')}` });
}
const os = /PRETTY_NAME="(.+)"/.exec(fs.readFileSync('/etc/os-release', 'utf8'))?.[1] ?? 'Linux';
const synaptome = execFileSync('node', ['/opt/synaptome/synaptome.mjs', '--version'], { encoding: 'utf8' }).trim();
console.log(`@@EVIDENCE ${JSON.stringify({ host: spec.id, hostVersion: version, synaptome, os: `${os} (container)`, date: new Date().toISOString().slice(0, 10), method: 'host', checks })}`);
console.log(`@@TRANSCRIPT ${JSON.stringify(transcript)}`);
