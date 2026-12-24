import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT, isSealed, openSystem, sealRecord, sha256, upsertCapability, writeSnapshot } from '@synaptome/core';
import { connect, hostEnv, loadHosts } from '@synaptome/hosts';
import { newestBackup, notOurs } from '../src/commands/setup';

vi.setConfig({ testTimeout: 90_000 });
const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'synaptome.mjs');
const REPO = path.resolve(path.dirname(BIN), '..', '..', '..');
let root: string;
let home: string;
let project: string;

function cli(...args: string[]): Promise<{ code: number; json: any; out: string; err: string }> {
  return new Promise((resolve) =>
    execFile(process.execPath, [BIN, '--home', home, '--json', ...args], { encoding: 'utf8', maxBuffer: 32 << 20, env: { ...process.env, SYNAPTOME_CLAUDE_ROOT: path.join(root, 'no-claude') } }, (e: any, stdout, stderr) => {
      let json: any = null;
      try {
        json = JSON.parse(stdout);
      } catch {
      }
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, json, out: stdout, err: stderr });
    }),
  );
}
const tree = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).sort() : []);
const installed = async () => (await cli('installs')).json.installations.find((i: any) => i.status === 'installed');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-setup-'));
  home = path.join(root, 'home');
  project = path.join(root, 'project');
  fs.mkdirSync(project);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function seedApproved() {
  const sys = openSystem(home);
  const files = [{ path: 'SKILL.md', content: '---\nname: internal-comms\ndescription: Write internal communications such as status reports\n---\n# Internal comms\nBODY', size: 1 }];
  upsertCapability(sys, { id: 'acme.internal-comms', name: 'internal-comms', description: 'Write internal communications such as status reports', kind: 'skill', domain: 'docs', tags: ['status'], entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(sys, 'acme.internal-comms', files), body: files[0].content });
  sys.close();
}

describe('init', () => {
  it('creates the home, reports system, hosts and promises, verifies, and is safe to run again', async () => {
    const first = await cli('init');
    expect(first.code, first.err).toBe(0);
    expect(first.json).toMatchObject({ ok: true, firstTime: true, home, system: { nodeOk: true } });
    expect(first.json.hosts.map((h: any) => h.id)).toContain('claude-code');
    expect(first.json.permissions.join(' ')).toMatch(/Global Claude Code configuration is never changed/);
    expect(first.json.checks.every((c: any) => c.status !== 'fail')).toBe(true);
    expect(fs.existsSync(path.join(home, 'install.json'))).toBe(true);
    expect(tree(project)).toEqual([]);
    seedApproved();
    const again = await cli('init');
    expect(again.json).toMatchObject({ ok: true, firstTime: false });
    expect((await cli('status')).json.capabilities.total).toBe(1);
  });

  it('connects only the project it is given, and records it', async () => {
    const r = await cli('init', '--project', project);
    expect(r.code, r.err).toBe(0);
    expect(r.json.project).toMatchObject({ dir: project });
    expect(fs.existsSync(path.join(project, PRODUCT.bridgeFile))).toBe(true);
    expect(fs.existsSync(path.join(project, '.mcp.json'))).toBe(false);
    expect((await cli('events', '--type', 'bridge.initialised')).out).toContain(project.replace(/\\/g, '\\\\'));
  });
});

describe('repair', () => {
  it('finds connections and projects with files of another version, and renews them', async () => {
    await cli('init', '--project', project, '--mcp');
    const skill = path.join(project, '.claude', 'skills', 'synaptome', 'SKILL.md');
    const marker = path.join(project, PRODUCT.bridgeFile);
    const { seal: _, ...record } = JSON.parse(fs.readFileSync(marker, 'utf8'));
    fs.writeFileSync(skill, 'the text of an older version\n');
    record.skill.sha = sha256('the text of an older version\n');
    fs.writeFileSync(marker, JSON.stringify(sealRecord(home, project, 'bridge', record)));
    connect({ home, env: hostEnv(project) }, loadHosts().hosts.find((h) => h.id === 'opencode')!, { scope: 'project', server: { command: 'npx', args: ['-y', 'synaptome@0.9.0', 'mcp'] }, cli: 'npx -y synaptome@0.9.0', launcher: null });

    const panel = (await cli('versions')).json;
    expect(panel.projects[0].stale).toMatch(/written by another version/);
    expect(panel.hosts[0]).toMatchObject({ host: 'opencode', stale: expect.stringMatching(/written by another version/) });
    const found = await cli('repair');
    expect(found.code).toBe(1);
    expect(found.json.findings.map((f: any) => [f.area, !!f.fix, f.fixed]).sort()).toEqual([['host', true, false], ['project', true, false]]);
    const fixed = await cli('repair', '--fix');
    expect(fixed.code, fixed.out).toBe(0);
    expect(fs.readFileSync(skill, 'utf8')).toContain('# Synaptome bridge');
    expect(isSealed(home, project, 'bridge', JSON.parse(fs.readFileSync(marker, 'utf8')))).toBe(true);
    expect(fs.readFileSync(path.join(project, 'opencode.json'), 'utf8')).not.toContain('0.9.0');
    expect((await cli('repair')).json.findings).toEqual([]);
  });

  it('deletes the files of the earlier meaning check, and nothing beside them', async () => {
    await cli('init');
    const old = ['addons/semantic/package.json', 'models/Xenova/all-MiniLM-L6-v2/model.onnx'].map((f) => path.join(home, f));
    const own = [path.join(home, 'addons', 'mine', 'notes.txt'), path.join(home, 'models', 'Xenova', 'other', 'model.onnx')];
    for (const file of [...old, ...own]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'x');
    }
    const found = await cli('repair');
    expect(found.json.findings).toMatchObject([{ item: 'meaning check', fixed: false }]);
    expect(old.every((f) => fs.existsSync(f))).toBe(true);
    expect((await cli('repair', '--fix')).code).toBe(0);
    expect([...old, ...own].map((f) => fs.existsSync(f))).toEqual([false, false, true, true]);
    expect((await cli('repair')).json.findings).toEqual([]);
  });

  it('reports nothing on a healthy home, then finds and fixes a deleted install, a deleted installation record and a broken project link', async () => {
    seedApproved();
    expect((await cli('init', '--project', project, '--mcp')).code).toBe(0);
    expect((await cli('install', 'acme.internal-comms')).code).toBe(0);
    const healthy = await cli('repair');
    expect(healthy.code, healthy.out).toBe(0);
    expect(healthy.json.findings).toEqual([]);

    const inst = await installed();
    fs.rmSync(inst.targetPath, { recursive: true });
    fs.rmSync(path.join(home, 'install.json'));
    fs.rmSync(path.join(project, '.claude', 'skills', 'synaptome'), { recursive: true });

    const found = await cli('repair');
    expect(found.code).toBe(1);
    expect(found.json.findings.map((f: any) => f.area).sort()).toEqual(['home', 'install', 'project']);
    expect(found.json.findings.every((f: any) => f.fix && !f.fixed)).toBe(true);
    expect(fs.existsSync(inst.targetPath)).toBe(false);

    const fixed = await cli('repair', '--fix');
    expect(fixed.code, fixed.out).toBe(0);
    expect(fixed.json.findings.every((f: any) => f.fixed)).toBe(true);
    expect(fs.readFileSync(path.join(inst.targetPath, 'SKILL.md'), 'utf8')).toContain('BODY');
    expect(fs.existsSync(path.join(home, 'install.json'))).toBe(true);
    expect(fs.existsSync(path.join(project, '.claude', 'skills', 'synaptome', 'SKILL.md'))).toBe(true);
    expect((await cli('repair')).json.findings).toEqual([]);
  });

  it('says that the folder of a connected project is not there, instead of blaming its record', async () => {
    expect((await cli('init', '--project', project)).code).toBe(0);
    fs.renameSync(project, path.join(root, 'elsewhere'));
    const found = (await cli('repair')).json.findings;
    expect(found).toEqual([expect.objectContaining({ area: 'project', item: project, problem: expect.stringMatching(/folder is not there/) })]);
  });

  it('never overwrites an installed file that was edited, and never rewrites a damaged snapshot', async () => {
    seedApproved();
    expect((await cli('install', 'acme.internal-comms')).code).toBe(0);
    const inst = await installed();
    fs.appendFileSync(path.join(inst.targetPath, 'SKILL.md'), '\nmy own note');
    const snap = openSystem(home);
    const snapDir = snap.db.get<{ p: string }>("SELECT snapshot_path p FROM capabilities WHERE id='acme.internal-comms'")!.p;
    snap.close();
    fs.appendFileSync(path.join(snapDir, 'SKILL.md'), 'tampered');
    const r = await cli('repair', '--fix');
    expect(r.code).toBe(1);
    expect(r.json.findings.map((f: any) => [f.area, f.fix, f.fixed])).toEqual(expect.arrayContaining([['install', null, false], ['snapshot', null, false]]));
    expect(fs.readFileSync(path.join(inst.targetPath, 'SKILL.md'), 'utf8')).toContain('my own note');
  });
});

describe('setting up again', () => {
  it('goes on when the project is already connected, and passes on what was left out', async () => {
    expect((await cli('init', '--project', project, '--no-observe')).json.project).toMatchObject({ already: false });
    const settings = path.join(project, '.claude', 'settings.local.json');
    expect(Object.keys(JSON.parse(fs.readFileSync(settings, 'utf8')).hooks)).toEqual(['UserPromptSubmit', 'PreToolUse']);
    const other = path.join(root, 'other');
    fs.mkdirSync(other);
    const shown = execFileSync(process.execPath, [BIN, '--home', home, 'init', '--project', other, '--no-hook'], { encoding: 'utf8' });
    expect(shown).toMatch(/observer hooks \(10\/10\)/);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(other, '.claude', 'settings.local.json'), 'utf8')).hooks)).toHaveLength(10);
    const again = await cli('init', '--project', project);
    expect(again.code, again.out).toBe(0);
    expect(again.json.project).toMatchObject({ dir: project, already: true });
    expect(again.json.checks.length).toBeGreaterThan(0);
  });

  it('a damaged installation record is found and written again', async () => {
    await cli('init');
    const file = path.join(home, 'install.json');
    fs.writeFileSync(file, '{ "product": "Syn');
    const seen = await cli('repair');
    expect(seen.code).toBe(1);
    expect(seen.json.findings).toEqual([expect.objectContaining({ item: 'install.json', problem: 'the installation record is damaged' })]);
    expect((await cli('repair', '--fix')).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).product).toBe('Synaptome');
    fs.writeFileSync(file, 'null');
    expect((await cli('init')).code).toBe(0);
  });
});

describe('bootstrap from the command line', () => {
  it('sets a cloned project up from its own lockfile, keeps the file as it is, and undoes the rest', async () => {
    const lock = path.join(project, 'synaptome.lock.json');
    const text = '{"format":1,"items":[]}';
    fs.writeFileSync(lock, text);
    const plain = await cli('bootstrap', project);
    expect(plain.code).toBe(3);
    expect(plain.json.error.message).toMatch(/bootstrap --from-lock synaptome.lock.json/);
    const r = await cli('bootstrap', project, '--from-lock', lock);
    expect(r.code, r.out).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(fs.readFileSync(lock, 'utf8')).toBe(text);
    expect((await cli('bootstrap', project, '--from-lock', lock)).code).toBe(0);
    const undone = await cli('bootstrap', project, '--rollback');
    expect(undone.json.kept).toEqual([expect.stringMatching(/it was in the project before bootstrap/)]);
    expect(tree(project)).toEqual(['synaptome.lock.json']);
    expect(await cli('bootstrap', project, '--rollback')).toMatchObject({ code: 4 });
  });

  it('answers clearly for a lockfile that is missing, wrong or cannot be reproduced', async () => {
    const lock = path.join(root, 'other.json');
    expect(await cli('bootstrap', project, '--from-lock', lock)).toMatchObject({ code: 4, json: { error: { message: `No such file: ${lock}` } } });
    for (const bad of ['{', '[]', '{"format":1}', '{"format":1,"items":[null]}', '{"format":2,"items":[]}']) {
      fs.writeFileSync(lock, bad);
      expect((await cli('bootstrap', project, '--from-lock', lock)).code, bad).toBe(2);
    }
    expect(tree(project)).toEqual([]);
    fs.writeFileSync(lock, JSON.stringify({ format: 1, items: [{ capabilityId: 'acme.gone', contentHash: 'a'.repeat(64), source: null }] }));
    expect(await cli('bootstrap', project, '--from-lock', lock)).toMatchObject({ code: 1, json: { ok: false, problems: [expect.stringMatching(/acme.gone/)] } });
  });
});

describe('uninstall --everything', () => {
  it('takes back what bootstrap wrote, and names a connected project it cannot find', async () => {
    const lost = path.join(root, 'lost');
    fs.mkdirSync(lost);
    expect((await cli('bootstrap', project)).code).toBe(0);
    expect((await cli('init', '--project', lost)).code).toBe(0);
    fs.renameSync(lost, path.join(root, 'elsewhere'));
    expect((await cli('uninstall', '--everything')).json.plan).toMatchObject({ projects: [project], missingProjects: [lost] });
    const r = await cli('uninstall', '--everything', '--yes');
    expect(r.code, r.out).toBe(0);
    expect(r.json.missingProjects).toEqual([lost]);
    expect(tree(project)).toEqual([]);
  });

  it('lists without --yes, then rolls back installs and disconnects projects, keeping the data unless asked', async () => {
    seedApproved();
    fs.writeFileSync(path.join(project, 'mine.txt'), 'user file');
    expect((await cli('init', '--project', project)).code).toBe(0);
    expect((await cli('install', 'acme.internal-comms')).code).toBe(0);
    const target = (await installed()).targetPath;

    const dry = await cli('uninstall', '--everything');
    expect(dry.json).toMatchObject({ dryRun: true, plan: { projects: [project], deleteData: false } });
    expect(dry.json.plan.installs).toHaveLength(1);
    expect(fs.existsSync(target)).toBe(true);

    const r = await cli('uninstall', '--everything', '--yes');
    expect(r.code, r.out).toBe(0);
    expect(r.json.installs[0].result).toBe('rolled back');
    expect(fs.existsSync(target)).toBe(false);
    expect(tree(project)).toEqual(['mine.txt']);
    expect(fs.existsSync(path.join(home, 'synaptome.db'))).toBe(true);

    const gone = await cli('uninstall', '--everything', '--yes', '--delete-data');
    expect(gone.code, gone.out).toBe(0);
    expect(fs.existsSync(home)).toBe(false);
  });

  it('keeps an edited install (and then the data) unless forced, and refuses --force with --delete-data', async () => {
    seedApproved();
    expect((await cli('install', 'acme.internal-comms')).code).toBe(0);
    const target = (await installed()).targetPath;
    fs.appendFileSync(path.join(target, 'SKILL.md'), '\nedited');
    const r = await cli('uninstall', '--everything', '--yes', '--delete-data');
    expect(r.code).toBe(3);
    expect(r.json.error.message).toMatch(/1 item\(s\) could not be undone[^]*kept: /);
    expect(r.json.error.data.installs).toHaveLength(1);
    expect(fs.existsSync(path.join(target, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(home)).toBe(true);
    expect((await cli('uninstall', '--everything', '--yes', '--delete-data', '--force')).code).toBe(2);
    expect((await cli('uninstall')).code).toBe(2);
  });

  it('never deletes a data folder that holds files of the person, and names them before anything is undone', async () => {
    expect((await cli('init', '--project', project)).code).toBe(0);
    fs.writeFileSync(path.join(home, 'thesis.docx'), 'mine');
    fs.mkdirSync(path.join(home, 'photos'));
    expect((await cli('uninstall', '--everything', '--delete-data')).json.plan.notOurs).toEqual(['photos', 'thesis.docx']);
    const r = await cli('uninstall', '--everything', '--yes', '--delete-data');
    expect(r.code).toBe(3);
    expect(r.json.error.message).toMatch(/photos, thesis\.docx/);
    expect(fs.readFileSync(path.join(home, 'thesis.docx'), 'utf8')).toBe('mine');
    expect(fs.existsSync(path.join(project, PRODUCT.bridgeFile))).toBe(true);
  });

  it('never deletes a folder that the folder of the person lies in, however the path is written', async () => {
    const person = path.join(home, 'person');
    fs.mkdirSync(person, { recursive: true });
    const env = { ...process.env, USERPROFILE: person, HOME: person, LOCALAPPDATA: path.join(root, 'local') };
    for (const at of [person, home, process.platform === 'linux' ? person : person.toUpperCase()]) {
      const r = spawnSync(process.execPath, [BIN, '--home', at, '--json', 'uninstall', '--everything', '--yes', '--delete-data'], { encoding: 'utf8', env });
      expect(r.status).toBe(3);
      expect(JSON.parse(r.stdout).error.message).toMatch(/does not look like/);
      expect(fs.existsSync(person)).toBe(true);
    }
  });

  it('knows every file and folder that the program puts into its data folder', () => {
    const src = ['apps', 'packages'].flatMap((d) => fs.readdirSync(path.join(REPO, d)).map((p) => path.join(REPO, d, p, 'src'))).filter((d) => fs.existsSync(d));
    const files = src.flatMap((d) => fs.readdirSync(d, { recursive: true }).map((f) => path.join(d, String(f)))).filter((f) => /\.tsx?$/.test(f));
    const names = files.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/path\.join\((?:\w+\.)*home, '([^'\/]+)'/g)].map((m) => m[1]!));
    expect(names.length).toBeGreaterThan(20);
    expect(notOurs(names)).toEqual([]);
    expect(notOurs(['synaptome.db-wal', 'synaptome.db.part', 'autonomy.key', 'autonomy-head.copy.json', 'project.key', 'project.key.12-ab.tmp', 'install.json', '.migration.json', 'desktop.ini'])).toEqual([]);
    expect(notOurs(['notes.txt', 'stores', 'src'])).toEqual(['notes.txt', 'src', 'stores']);
  });
});

it.skipIf(process.platform === 'linux')('a path in other letter case is no other home and no other copy', async () => {
  expect((await cli('init', '--project', project)).code).toBe(0);
  const run = (...args: string[]) => JSON.parse(spawnSync(process.execPath, [BIN, '--home', home.toUpperCase(), '--json', ...args], { encoding: 'utf8', env: { ...process.env, SYNAPTOME_LAUNCHER: BIN.toUpperCase() } }).stdout);
  expect(run('init', '--project', project).project).toMatchObject({ already: true });
  expect(run('repair').findings).toEqual([]);
  for (const dir of [project, project.toUpperCase()]) expect((await cli('bootstrap', dir)).code).toBe(0);
  expect(run('uninstall', '--everything').plan.projects).toHaveLength(1);
});

describe('what a person reads', () => {
  it('shows every time in the time zone of the computer', async () => {
    seedApproved();
    const at = '2026-01-02T20:30:15.123Z';
    const sys = openSystem(home)!;
    const { db } = sys;
    db.run("INSERT INTO events (ts, type, subject, payload, origin) VALUES (?, 'watch.started', 'here', '{}', 'watch')", at);
    db.run("INSERT INTO events (ts, type, subject, payload, origin) VALUES (?, 'workflow.started', 'run-1', '{}', 'cli')", at);
    db.run("INSERT INTO sources (id, kind, title, created_at, last_scan_at) VALUES ('fx', 'fixture', 'fx', ?, ?)", at, at);
    db.run("INSERT INTO scan_runs (source_id, mode, status, started_at) VALUES ('fx', 'broad', 'ok', ?)", at);
    db.run("INSERT INTO publishers (key, display, kind, verified, basis, first_seen_at, last_seen_at) VALUES ('fx/a', 'a', 'person', 0, 'made up', ?, ?)", at, at);
    db.run("INSERT INTO host_sessions (id, host, started_at, last_seen_at) VALUES ('s1', 'claude-code', ?, ?)", at, at);
    db.run("INSERT INTO standing_grants (id, preset, permissions, publishers, projects, risk_classes, kinds, daily_budget, expires_at, created_at, created_by) VALUES ('g1', 'read', '[]', '[]', '[]', '[]', '[]', 1, ?, ?, 'me')", at, at);
    sys.close();
    for (const args of [['sessions', 's1'], ['policy', 'grants'], ['service', 'logs'], ['workflow', 'history', 'run-1'], ['privacy'], ['scans'], ['publishers'], ['status']]) {
      const out = await new Promise<string>((resolve) => execFile(process.execPath, [BIN, '--home', home, ...args], { encoding: 'utf8', env: { ...process.env, TZ: 'Asia/Tokyo', SYNAPTOME_CLAUDE_ROOT: path.join(root, 'no-claude') } }, (_e, stdout, stderr) => resolve(stdout + stderr)));
      expect(out, args.join(' ')).toContain('2026-01-03');
      expect(out, args.join(' ')).not.toMatch(/2026-01-02|20:30/);
    }
  });

  it('is given the newest backup of a damaged database, whatever its name', () => {
    const backups = path.join(home, 'backups');
    fs.mkdirSync(backups, { recursive: true });
    for (const [name, day] of [['synaptome-pre-v23-1.db', 1], ['synaptome-daily-2026-01-05.db', 5]] as const) {
      fs.writeFileSync(path.join(backups, name), 'x');
      fs.utimesSync(path.join(backups, name), day, new Date(Date.UTC(2026, 0, day)));
    }
    expect(newestBackup(backups)).toBe(path.join(backups, 'synaptome-daily-2026-01-05.db'));
    expect(newestBackup(path.join(home, 'nothing'))).toBeNull();
  });

  it('a purge with a wrong date is refused before it is confirmed', async () => {
    const r = await cli('privacy', 'purge', '--routing', '--before', 'soon');
    expect(r.json.error).toMatchObject({ code: 2, message: expect.stringMatching(/not a date: soon/) });
  });
});
