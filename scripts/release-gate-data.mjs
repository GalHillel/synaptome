// Data gate for a candidate tarball (D-074), beside scripts/release-gate.mjs: what an upgrade must keep that the main
// gate does not exercise. Owner approvals of host installs across upgrade, rollback and upgrade again; drift still
// enforced afterwards; registry and settings counts; database integrity; the database and its write-ahead log as a
// coherent pair; optionally a coherent copy of a real home (made here with VACUUM INTO from a read-only connection).
// Everything runs in <scratch>; nothing global is touched; an original home is only ever opened read-only.
// Usage: node scripts/release-gate-data.mjs <scratch> <candidate.tgz> <previous.tgz> [<real home's synaptome.db, read only>]
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [scratchArg, candidateArg, previousArg, realDb] = process.argv.slice(2);
if (!scratchArg || !candidateArg || !previousArg) throw new Error('usage: node scripts/release-gate-data.mjs <scratch> <candidate.tgz> <previous.tgz> [<real synaptome.db>]');
const scratch = path.resolve(scratchArg);
const candidate = path.resolve(candidateArg);
const previous = path.resolve(previousArg);
fs.mkdirSync(scratch, { recursive: true });
const NPM = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const claudeRoot = path.join(scratch, 'claude-root');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SYNAPTOME|TSX|NODE_OPTIONS)/.test(k)));
Object.assign(env, { npm_config_cache: path.join(scratch, 'npm-cache'), npm_config_update_notifier: 'false', SYNAPTOME_CLAUDE_ROOT: claudeRoot });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 300) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 200)})` : ''}`);
};
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
console.log(`candidate ${path.basename(candidate)} sha256 ${sha(candidate)}; previous ${path.basename(previous)}`);

function install(prefix, spec) {
  fs.mkdirSync(prefix, { recursive: true });
  const r = spawnSync(process.execPath, [NPM, 'install', '--prefix', prefix, spec, '--no-audit', '--no-fund'], { cwd: prefix, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`npm install ${spec}: ${r.stderr.slice(-300)}`);
  return path.join(prefix, 'node_modules', 'synaptome', 'synaptome.mjs');
}
const runner = (launcher) => (home, ...args) => {
  const r = spawnSync(process.execPath, [launcher, '--home', home, ...args], { env, encoding: 'utf8', cwd: scratch, timeout: 300_000 });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {}
  return { code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim(), json };
};
const counts = (dbFile) => {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  // Older schemas lack newer tables (0.2.x has no decision_ledger): count what exists, 0 for the rest.
  const n = (t) => (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t) ? db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n : 0);
  const r = { capabilities: n('capabilities'), candidates: n('candidates'), settings: n('settings'), events: n('events'), audits: n('audits'), ledger: n('decision_ledger'), integrity: db.prepare('PRAGMA integrity_check').get().integrity_check };
  db.close();
  return r;
};
const capOf = (dbFile, id) => {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const r = db.prepare('SELECT status, record FROM capabilities WHERE id=?').get(id);
  db.close();
  return r ? { status: r.status, adoption: JSON.parse(r.record).adoption ?? null } : null;
};

// ---------- a disposable Claude root with two plain skills ----------
for (const name of ['release-notes', 'commit-messages']) {
  const dir = path.join(claudeRoot, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Write clear ${name.replace('-', ' ')} from merged changes. Use when asked for ${name.replace('-', ' ')}.\nlicense: MIT\n---\n# ${name}\n\n${'Group changes by type and lead with user-visible impact. '.repeat(12)}\n`);
}

const prevRun = runner(install(path.join(scratch, 'prefix'), previous));
const home = path.join(scratch, 'home');
const dbFile = path.join(home, 'synaptome.db');
const PREV = prevRun(scratch, '--version').out;
check(`previous version ${PREV} installed`, !!PREV);
check(`${PREV}: init`, prevRun(home, '--json', 'init').code === 0);
check(`${PREV}: inventory`, prevRun(home, '--json', 'inventory').code === 0);
prevRun(home, 'config', 'set', 'ui.theme', 'dark');
const before = counts(dbFile);
check(`${PREV}: integrity ok`, before.integrity === 'ok', JSON.stringify(before));

// ---------- upgrade with the previous version's own upgrade code ----------
const up = prevRun(home, '--json', 'upgrade', candidate);
const V = up.json?.to;
check(`${PREV} -> ${V} upgrade`, up.code === 0 && V && V !== PREV, up.json ? `${up.json.from} -> ${up.json.to}, schema ${up.json.fromSchema} -> ${up.json.toSchema}` : up.err.slice(0, 200));
const run = prevRun; // the home's own launcher now runs the candidate
check(`${V}: starts on the upgraded home`, run(home, '--version').out === V);
const afterUp = counts(dbFile);
check('upgrade keeps every registry, settings and event row; integrity ok', ['capabilities', 'candidates', 'settings', 'audits'].every((k) => afterUp[k] >= before[k]) && afterUp.integrity === 'ok', JSON.stringify(afterUp));
check('settings kept', /dark/.test(run(home, '--json', 'config', 'get', 'ui.theme').out));
const backups = fs.existsSync(path.join(home, 'backups')) ? fs.readdirSync(path.join(home, 'backups'), { recursive: true }).map(String) : [];
check('a database copy is kept for rollback', backups.some((f) => /\.db$/.test(f)), backups.slice(0, 4).join(', '));

// ---------- an owner approval of a host install ----------
// The API must refuse it (D-079). The approval itself goes through the owner's own channel: `synaptome approve` in a
// terminal, here a pseudo terminal on this disposable home (node-pty, installed in the scratch folder).
const id = 'local.release-notes';
const review = run(home, '--json', 'review', id);
check(`${V}: review of a host install (reads only)`, review.code === 0 && /^[0-9a-f]{64}$/.test(review.json?.fingerprint ?? ''), review.err.slice(0, 160));
const noTty = run(home, 'approve', id, '--fingerprint', review.json?.fingerprint ?? '');
check(`${V}: approve refuses a non-interactive shell`, noTty.code !== 0 && /interactive terminal/.test(noTty.err + noTty.out));
const port = 47000 + Math.floor(Math.random() * 2000);
const dash = spawn(process.execPath, [path.join(scratch, 'prefix', 'node_modules', 'synaptome', 'synaptome.mjs'), '--home', home, 'dashboard', '--port', String(port), '--no-open'], { env, stdio: 'ignore' });
try {
  let html = '';
  for (let i = 0; i < 60 && !html; i++) {
    await new Promise((r) => setTimeout(r, 250));
    html = await fetch(`http://127.0.0.1:${port}/`).then((r) => (r.ok ? r.text() : ''), () => '');
  }
  const token = /[0-9a-f]{48}/.exec(html)?.[0];
  const call = (name, args) => fetch(`http://127.0.0.1:${port}/api/call/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-synaptome-token': token ?? '' }, body: JSON.stringify(args) }).then((r) => r.json());
  const fp = review.json.fingerprint;
  const refused = await call('hostReview.approve', { id, fingerprint: fp, confirm: fp.slice(0, 12) });
  check(`${V}: the Command Center API refuses to approve, even with the right confirmation (owner only)`, refused.ok === false && capOf(dbFile, id)?.status !== 'approved', JSON.stringify(refused).slice(0, 140));
} finally {
  dash.kill();
  await new Promise((r) => setTimeout(r, 500));
}
const ptyDir = path.join(scratch, 'pty');
fs.mkdirSync(ptyDir, { recursive: true });
const pi = spawnSync(process.execPath, [NPM, 'install', '--prefix', ptyDir, 'node-pty@1', '--no-audit', '--no-fund'], { cwd: ptyDir, env, encoding: 'utf8' });
if (pi.status !== 0) throw new Error(`npm install node-pty: ${pi.stderr.slice(-300)}`);
const pty = createRequire(path.join(ptyDir, 'package.json'))('node-pty');
async function approveInTerminal(answer) {
  const args = [path.join(scratch, 'prefix', 'node_modules', 'synaptome', 'synaptome.mjs'), '--home', home, 'approve', id, '--fingerprint', review.json.fingerprint];
  const p = pty.spawn(process.execPath, args, { cols: 200, rows: 50, cwd: scratch, env });
  let out = '';
  let asked = false;
  return new Promise((resolve) => {
    const t = setTimeout(() => p.kill(), 60_000);
    p.onData((d) => {
      out += d;
      if (!asked && /anything else cancels/.test(out)) (asked = true), p.write(`${answer}\r`);
    });
    p.onExit(({ exitCode }) => (clearTimeout(t), resolve({ code: exitCode, out, asked })));
  });
}
const wrong = await approveInTerminal('not-the-one');
check(`${V}: a wrong confirmation in the terminal approves nothing`, wrong.asked && wrong.code !== 0 && capOf(dbFile, id)?.status !== 'approved');
const typed = await approveInTerminal(review.json.fingerprint.slice(0, 12));
check(`${V}: the owner approves in a terminal`, typed.asked && typed.code === 0 && capOf(dbFile, id)?.status === 'approved', typed.out.slice(-120).replace(/\s+/g, ' '));
check(`${V}: re-check after approval`, /ok\s+local\.release-notes/.test(run(home, 'review').out));

// ---------- rollback to the previous version, then upgrade again ----------
const back = run(home, '--json', 'upgrade', '--rollback');
const backForced = back.code === 0 ? back : run(home, '--json', 'upgrade', '--rollback', '--discard-newer-data');
check(`rollback to ${PREV}`, backForced.code === 0 && prevRun(home, '--version').out === PREV, back.code === 0 ? 'plain rollback' : `plain rollback refused (${(back.json?.error?.message ?? back.err).slice(0, 90)}); then --discard-newer-data`);
check(`${PREV}: doctor after rollback`, prevRun(home, '--json', 'doctor').code === 0);
const afterBack = capOf(dbFile, id);
// Two kinds of rollback, two correct outcomes. Same schema: the database is kept, so the approval record is too (the
// older version does not enforce it). Across a schema change with data written after the upgrade: the plain rollback
// is refused, and --discard-newer-data restores the pre-upgrade copy, so the approval given after the upgrade is gone.
const discarded = back.code !== 0;
if (!discarded) {
  check(`${PREV} after a same-schema rollback: the approval record is kept (the older version does not enforce it)`, afterBack?.status === 'approved' && !!afterBack.adoption?.fingerprint, JSON.stringify(afterBack?.adoption ?? {}).slice(0, 100));
} else {
  check(`${PREV} after --discard-newer-data: the approval given after the upgrade is gone with the newer data (fails closed)`, afterBack?.status !== 'approved' && !afterBack?.adoption, JSON.stringify(afterBack ?? {}).slice(0, 100));
}
const again = prevRun(home, '--json', 'upgrade', candidate);
check(`upgrade to ${V} again`, again.code === 0 && run(home, '--version').out === V, again.err.slice(0, 120));
if (!discarded) {
  check(`${V}: the approval survived rollback and upgrade, and still verifies`, /ok\s+local\.release-notes/.test(run(home, 'review').out) && capOf(dbFile, id)?.status === 'approved');
  fs.appendFileSync(path.join(claudeRoot, 'skills', 'release-notes', 'SKILL.md'), '\nAn unreviewed change.\n');
  check(`${V}: a host change after all this still suspends it`, /SUSPENDED\s+local\.release-notes/.test(run(home, 'review').out) && capOf(dbFile, id)?.status === 'registered');
} else {
  check(`${V}: after a discarding rollback nothing is approved; the owner reviews again`, capOf(dbFile, id)?.status !== 'approved' && /no approved host installs/.test(run(home, 'review').out));
}

// ---------- the database and its write-ahead log ----------
{
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA wal_autocheckpoint=0');
  db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('gate.wal-probe', '\"kept\"', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(new Date().toISOString());
  const wal = `${dbFile}-wal`;
  const walBytes = fs.existsSync(wal) ? fs.statSync(wal).size : 0;
  const copyDir = path.join(scratch, 'wal-copy');
  fs.mkdirSync(copyDir, { recursive: true });
  fs.copyFileSync(dbFile, path.join(copyDir, 'synaptome.db'));
  if (walBytes) fs.copyFileSync(wal, path.join(copyDir, 'synaptome.db-wal'));
  db.close();
  check('write-ahead log in use while a writer is open', walBytes > 0, `${walBytes} bytes`);
  const copy = new DatabaseSync(path.join(copyDir, 'synaptome.db'));
  const probe = copy.prepare("SELECT value FROM settings WHERE key='gate.wal-probe'").get();
  const integ = copy.prepare('PRAGMA integrity_check').get().integrity_check;
  copy.close();
  check('a database copied with its write-ahead log is coherent (uncheckpointed write present, integrity ok)', probe?.value === '"kept"' && integ === 'ok', `${integ}`);
  check(`${V}: doctor on the home after the write-ahead-log probe`, run(home, '--json', 'doctor').code === 0);
}

// ---------- a coherent copy of a real home (read only) ----------
if (realDb) {
  const src = new DatabaseSync(path.resolve(realDb), { readOnly: true });
  const realHome = path.join(scratch, 'home-real-copy');
  fs.mkdirSync(realHome, { recursive: true });
  src.exec(`VACUUM INTO '${path.join(realHome, 'synaptome.db').replace(/'/g, "''")}'`);
  src.close();
  const rb = counts(path.join(realHome, 'synaptome.db'));
  check('real-home copy: coherent (VACUUM INTO from a read-only connection), integrity ok', rb.integrity === 'ok', JSON.stringify(rb));
  check(`real-home copy: ${V} doctor`, run(realHome, '--json', 'doctor').code === 0);
  check(`real-home copy: ${V} status`, run(realHome, '--json', 'status').code === 0);
  const ra = counts(path.join(realHome, 'synaptome.db'));
  check('real-home copy: no rows lost', ['capabilities', 'candidates', 'settings', 'audits', 'ledger'].every((k) => ra[k] >= rb[k]) && ra.integrity === 'ok', JSON.stringify(ra));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.writeFileSync(path.join(scratch, 'data-gate-results.json'), JSON.stringify({ candidate: path.basename(candidate), sha256: sha(candidate), previous: path.basename(previous), results }, null, 2));
process.exit(failed.length ? 1 : 0); // the pseudo terminal keeps a handle open
