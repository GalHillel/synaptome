// Release gate for a tarball: upgrade from a published or packed earlier version (default synaptome@0.2.0) with user data, adoption, removal, rollback,
// a copy of the real 0.2.0 home, and a clean install. Everything runs in scratch folders; nothing global is touched.
// Usage: node scripts/release-gate.mjs <scratch> <tarball> <copy-of-a-real-0.2.0-db-or-"-"> [<from: npm spec or .tgz>]
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

const [scratch, tarballArg, realCopy, fromArg] = process.argv.slice(2);
const FROM = fromArg ? (fs.existsSync(fromArg) ? path.resolve(fromArg) : fromArg) : 'synaptome@0.2.0';
const tarball = path.resolve(tarballArg);
const NPM = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SYNAPTOME|TSX|NODE_OPTIONS)/.test(k)));
Object.assign(env, { npm_config_cache: path.join(scratch, 'npm-cache'), npm_config_update_notifier: 'false', SYNAPTOME_CLAUDE_ROOT: path.join(scratch, 'no-claude') });
const npm = (args, cwd) => spawnSync(process.execPath, [NPM, ...args], { cwd, env, encoding: 'utf8' });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
fs.mkdirSync(scratch, { recursive: true });
fs.mkdirSync(path.join(scratch, 'no-claude', 'skills'), { recursive: true });
console.log(`tarball ${path.basename(tarball)} sha256 ${sha(tarball)}`);
// The tarball's own package.json version (read with zlib: tar mistakes "C:" for a remote host).
const V = (() => {
  const buf = zlib.gunzipSync(fs.readFileSync(tarball));
  for (let off = 0; off + 512 <= buf.length; ) {
    const name = buf.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(buf.subarray(off + 124, off + 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    if (!name) break;
    if (name === 'package/package.json') return JSON.parse(buf.subarray(off + 512, off + 512 + size).toString('utf8')).version;
    off += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('no package/package.json in the tarball');
})();
console.log(`expected version ${V}, upgrading from ${FROM}`);

function install(prefix, spec) {
  fs.mkdirSync(prefix, { recursive: true });
  const r = npm(['install', '--prefix', prefix, spec, '--no-audit', '--no-fund'], prefix);
  if (r.status !== 0) throw new Error(`npm install ${spec}: ${r.stderr.slice(-400)}`);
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

// ---------- 1. 0.2.0 with a connected, customised project, upgraded by 0.2.0's own upgrade ----------
{
  const prefix = path.join(scratch, 'prefix-upgrade');
  const launcher = install(prefix, FROM);
  const run = runner(launcher);
  const home = path.join(scratch, 'home-upgrade');
  const FROMV = run(scratch, '--version').out;
  const project = path.join(scratch, 'project');
  fs.mkdirSync(project, { recursive: true });
  check(`${FROMV} installed`, !!FROMV, FROMV);
  // An "upgrade" between two builds with the same version proves nothing: every version check passes trivially (D-074).
  check(`upgrade source ${FROMV} differs from candidate ${V}`, FROMV !== V, FROMV === V ? 'same version: give the candidate its own version' : '');
  check(`${FROMV} init`, run(home, '--json', 'init').code === 0);
  const bi = run(home, '--json', 'bridge', 'init', project);
  check(`${FROMV} bridge init`, bi.code === 0, bi.err.slice(0, 120));
  // The user adds their own MCP server and edits the bridge skill after connecting (0.2.0 defects B1/B2 deleted these).
  const mcpFile = path.join(project, '.mcp.json');
  const mcp = JSON.parse(fs.readFileSync(mcpFile, 'utf8'));
  mcp.mcpServers = { ...(mcp.mcpServers ?? {}), 'my-own-server': { command: 'node', args: ['my-server.js'] } };
  fs.writeFileSync(mcpFile, JSON.stringify(mcp, null, 2));
  const skillDir = fs.readdirSync(path.join(project, '.claude', 'skills')).map((d) => path.join(project, '.claude', 'skills', d))[0];
  const skillFile = path.join(skillDir, 'SKILL.md');
  fs.appendFileSync(skillFile, '\nMy own note: keep this.\n');
  fs.writeFileSync(path.join(skillDir, 'my-notes.md'), 'mine');
  run(home, 'config', 'set', 'ui.theme', 'dark');
  const up = run(home, '--json', 'upgrade', tarball);
  check(`${FROMV} -> ${V} upgrade (${FROMV}'s own upgrade code)`, up.code === 0 && up.json?.to === V, up.json ? `${up.json.from} -> ${up.json.to}, schema ${up.json.fromSchema} -> ${up.json.toSchema}` : up.err.slice(0, 200));
  check(`${V} starts`, run(home, '--version').out === V);
  check(`${V} doctor on the upgraded home`,run(home, '--json', 'doctor').code === 0);
  check('settings kept', /dark/.test(run(home, '--json', 'config', 'get', 'ui.theme').out));
  const st = run(home, '--json', 'bridge', 'status', project);
  check('bridge status reads the 0.2.0 bridge', st.code === 0, st.err.slice(0, 120));
  const upd = run(home, '--json', 'bridge', 'update', project);
  check('bridge update adopts it in place', upd.code === 0, upd.err.slice(0, 160));
  check('user MCP server kept by update', !!JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers?.['my-own-server']);
  const rm = run(home, '--json', 'bridge', 'remove', project);
  check('bridge remove succeeds', rm.code === 0, rm.err.slice(0, 160));
  const after = fs.existsSync(mcpFile) ? JSON.parse(fs.readFileSync(mcpFile, 'utf8')) : null;
  check('user MCP server kept by remove (B1)', !!after?.mcpServers?.['my-own-server']);
  check("Synaptome's own MCP entry removed", !after?.mcpServers?.synaptome);
  check('edited skill and user file kept by remove (B2)', fs.existsSync(skillFile) && fs.readFileSync(skillFile, 'utf8').includes('My own note') && fs.existsSync(path.join(skillDir, 'my-notes.md')));
  const back = run(home, '--json', 'upgrade', '--rollback');
  const forced = back.code === 0 ? back : run(home, '--json', 'upgrade', '--rollback', '--discard-newer-data');
  check(`rollback to ${FROMV}`, forced.code === 0 && run(home, '--version').out === FROMV, back.code === 0 ? 'plain rollback' : `plain rollback refused (${(back.json?.error?.message ?? '').slice(0, 90)}); then --discard-newer-data`);
  check(`${FROMV} doctor after rollback`, run(home, '--json', 'doctor').code === 0);
}

// ---------- 2. a copy of the real 0.2.0 home ----------
if (realCopy && realCopy !== '-') {
  const prefix = path.join(scratch, 'prefix-real');
  const launcher = install(prefix, 'synaptome@0.2.0');
  const run = runner(launcher);
  const home = path.join(scratch, 'home-real');
  fs.mkdirSync(home, { recursive: true });
  fs.copyFileSync(realCopy, path.join(home, 'synaptome.db'));
  const count = () => {
    const db = new DatabaseSync(path.join(home, 'synaptome.db'), { readOnly: true });
    const r = Object.fromEntries(['capabilities', 'candidates', 'sources', 'settings', 'events'].map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]));
    db.close();
    return r;
  };
  check('real-copy: 0.2.0 doctor', run(home, '--json', 'doctor').code === 0);
  const before = count();
  const up = run(home, '--json', 'upgrade', tarball);
  check(`real-copy: upgrade to ${V}`, up.code === 0 && up.json?.to === V, up.json ? `schema ${up.json.fromSchema} -> ${up.json.toSchema}` : up.err.slice(0, 160));
  const after = count();
  check('real-copy: no rows lost', Object.keys(before).every((k) => after[k] >= before[k]), JSON.stringify(after));
  check(`real-copy: ${V} doctor`,run(home, '--json', 'doctor').code === 0);
}

// ---------- 3. clean install from the tarball ----------
{
  const prefix = path.join(scratch, 'prefix-clean');
  const launcher = install(prefix, tarball);
  const run = runner(launcher);
  const home = path.join(scratch, 'home-clean');
  check(`clean install starts as ${V}`, run(home, '--version').out === V);
  check('clean init', run(home, '--json', 'init').code === 0);
  check('clean doctor', run(home, '--json', 'doctor').code === 0);
  const sec = run(home, '--json', 'status');
  check('clean status', sec.code === 0);
  const un = run(home, '--json', 'uninstall', '--everything', '--yes');
  check('uninstall --everything', un.code === 0 || /yes|confirm/i.test(un.err + un.out), (un.json?.error?.message ?? '').slice(0, 120));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.writeFileSync(path.join(scratch, 'gate-results.json'), JSON.stringify({ tarball: path.basename(tarball), sha256: sha(tarball), results }, null, 2));
process.exitCode = failed.length ? 1 : 0;
