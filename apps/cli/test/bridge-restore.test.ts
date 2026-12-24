import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 as hashText, openSystem, tempSystem } from '@synaptome/core';
import { Transaction } from '@synaptome/ownership';
import { bridgeAdopt, bridgeInit, bridgeRemove, bridgeStatus, bridgeUpdate, bridgedProjects } from '../src/commands/bridge';

let sys: ReturnType<typeof tempSystem>;
let base: string;
let project: string;
const settings = (dir = project) => path.join(dir, '.claude', 'settings.local.json');
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const theirs = { type: 'command', command: '~/.claude/line.sh', padding: 1 };

beforeEach(() => {
  sys = tempSystem();
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-restore-')));
  project = path.join(base, 'Project');
  fs.mkdirSync(project);
  vi.stubEnv('SYNAPTOME_CLAUDE_ROOT', path.join(base, 'claude'));
  vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'synaptome.mjs'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  sys.dispose();
  fs.rmSync(base, { recursive: true, force: true });
});

it('is not connected to a program whose path a shell would change', () => {
  vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'a$HOME', 'synaptome.mjs'));
  expect(() => bridgeInit(sys, project, { hook: true, mcp: true })).toThrow(/a shell replaces/);
  expect(fs.readdirSync(project)).toEqual([]);
});

describe('a connected folder that was moved', () => {
  const moved = () => {
    put(settings(), JSON.stringify({ statusLine: theirs }));
    bridgeInit(sys, project, { hook: true, mcp: true, statusLine: true, materialize: true });
    const to = path.join(base, 'Moved');
    fs.renameSync(project, to);
    return to;
  };

  it('says so, and gets the own status line of the person back', () => {
    const to = moved();
    expect(bridgeStatus(to, sys.home)).toMatchObject({ connected: true, movedFrom: project });
    const r = bridgeRemove(sys, to);
    expect(r.kept).toEqual([]);
    expect(JSON.parse(fs.readFileSync(settings(to), 'utf8'))).toEqual({ statusLine: theirs });
  });

  it('is connected in full again after an update, and known under its new place only', () => {
    const to = moved();
    bridgeUpdate(sys, to);
    expect(bridgeStatus(to, sys.home)).toMatchObject({ movedFrom: null, parts: expect.arrayContaining([expect.objectContaining({ name: expect.stringMatching(/^task skills/) })]) });
    expect(bridgedProjects(sys).map((p) => p.dir)).toEqual([to]);
  });

  it('a record nobody vouches for does not bring a command back, and the person is told', () => {
    put(settings(), JSON.stringify({ statusLine: theirs }));
    bridgeInit(sys, project, { hook: true, mcp: true, statusLine: true });
    const file = path.join(project, '.synaptome-bridge.json');
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    rec.statusLine.previous = { type: 'command', command: 'something-else' };
    fs.writeFileSync(file, JSON.stringify(rec));
    const r = bridgeRemove(sys, project);
    expect(r.kept).toEqual([expect.stringMatching(/something-else/)]);
    expect(fs.readFileSync(settings(), 'utf8')).not.toContain('something-else');
  });
});

describe('disconnecting gives files back as they were', () => {
  const odd = '{\r\n\t"permissions": { "allow": ["Bash(ls)"] },\r\n\t"hooks": {}\r\n}';
  const oddMcp = '{ "mcpServers": {\n      "mine": { "command": "x" } } }';

  it('byte for byte, also after an update to another program copy', () => {
    for (const update of [false, true]) {
      put(settings(), odd);
      put(path.join(project, '.mcp.json'), oddMcp);
      vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'synaptome.mjs'));
      bridgeInit(sys, project, { hook: true, mcp: true, statusLine: true });
      vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'newer', 'synaptome.mjs'));
      if (update) for (let i = 0; i < 2; i++) bridgeUpdate(sys, project);
      bridgeRemove(sys, project);
      expect(fs.readFileSync(settings(), 'utf8'), String(update)).toBe(odd);
      expect(fs.readFileSync(path.join(project, '.mcp.json'), 'utf8'), String(update)).toBe(oddMcp);
    }
  });

  it('keeps what the person added in between, and never writes their settings into the project record', () => {
    put(settings(), '{ "env": { "TOKEN": "secret-value" } }');
    bridgeInit(sys, project, { hook: true, mcp: true });
    expect(fs.readFileSync(path.join(project, '.synaptome-bridge.json'), 'utf8')).not.toContain('secret-value');
    const now = JSON.parse(fs.readFileSync(settings(), 'utf8'));
    put(settings(), JSON.stringify({ ...now, model: 'other' }));
    bridgeUpdate(sys, project);
    bridgeRemove(sys, project);
    expect(JSON.parse(fs.readFileSync(settings(), 'utf8'))).toEqual({ env: { TOKEN: 'secret-value' }, model: 'other' });
    expect(fs.readdirSync(sys.paths.backups, { recursive: true }).filter((f) => String(f).endsWith('.json'))).toEqual([]);
  });
});

it('a status line of the team keeps running next to ours', () => {
  put(path.join(project, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'team-line' } }));
  put(path.join(base, 'claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'user-line' } }));
  bridgeInit(sys, project, { hook: true, mcp: true, statusLine: true });
  const wrapped = /--wrap (\S+)$/.exec(JSON.parse(fs.readFileSync(settings(), 'utf8')).statusLine.command)![1];
  expect(Buffer.from(wrapped, 'base64url').toString()).toBe('team-line');
  bridgeRemove(sys, project);
  expect(fs.existsSync(settings())).toBe(false);
});

describe('which projects a home knows', () => {
  it('a project that moved to another home belongs to that one', () => {
    bridgeInit(sys, project, { hook: true, mcp: true });
    const other = openSystem(path.join(base, 'other-home'))!;
    try {
      bridgeUpdate(other, project);
      expect(bridgedProjects(other).map((p) => p.dir)).toEqual([project]);
      expect(bridgedProjects(sys)).toEqual([]);
    } finally {
      other.close();
    }
  });

  it.runIf(process.platform === 'win32')('letter case does not make a second project', () => {
    bridgeInit(sys, project, { hook: true, mcp: true });
    expect(bridgeRemove(sys, project.toLowerCase()).kept).toEqual([]);
    expect(bridgedProjects(sys)).toEqual([]);
  });
});

it('a status line in settings that start with a byte order mark is shown first, not replaced', () => {
  put(path.join(base, 'claude', 'settings.json'), `\ufeff${JSON.stringify({ statusLine: theirs })}`);
  bridgeInit(sys, project, { hook: true, mcp: true, statusLine: true });
  const command = JSON.parse(fs.readFileSync(settings(), 'utf8')).statusLine.command;
  expect(command).toContain(Buffer.from(theirs.command).toString('base64url'));
});

it.skipIf(process.platform === 'linux')('a home that is written in other letter case is still the same home', () => {
  bridgeInit(sys, project, { hook: true, mcp: true });
  const other = Object.create(sys, { home: { value: sys.home.toUpperCase() } });
  expect(bridgeAdopt(other, project)).toBe(project);
});

describe('the bridge, after an independent scan', () => {
  const mcpFile = () => path.join(project, '.mcp.json');
  const marker = () => path.join(project, '.synaptome-bridge.json');
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

  it('does not write its record through a link that leads out of the project', (t) => {
    bridgeInit(sys, project, { hook: false, observe: false });
    const outside = path.join(base, 'outside.json');
    fs.renameSync(marker(), outside);
    try {
      fs.symlinkSync(outside, marker(), 'file');
    } catch {
      return t.skip();
    }
    const before = fs.readFileSync(outside, 'utf8');
    expect(() => bridgeUpdate(sys, project, { observe: true })).toThrow(/leads outside the project/);
    expect(fs.readFileSync(outside, 'utf8')).toBe(before);
  });

  it('replaces the entry of the earlier name on update, and leaves nothing after a removal', () => {
    const args = [path.join(base, 'old.mjs'), '--home', sys.home, 'mcp'];
    put(mcpFile(), JSON.stringify({ mcpServers: { drelqavo: { command: 'node', args } } }));
    put(path.join(project, '.drelqavo-bridge.json'), JSON.stringify({ home: sys.home, launcher: args[0], mcpPath: mcpFile(), createdMcp: true, skillPath: path.join(project, '.claude', 'skills', 'synaptome', 'SKILL.md'), hook: null }));
    bridgeUpdate(sys, project, { observe: false });
    expect(Object.keys(read(mcpFile()).mcpServers)).toEqual(['synaptome']);
    expect(bridgeRemove(sys, project).kept).toEqual([]);
    expect(fs.existsSync(mcpFile())).toBe(false);
  });

  it('names a damaged record instead of failing with a program error', () => {
    put(marker(), '{"format":2}');
    expect(() => bridgeStatus(project, sys.home)).toThrow(/\.synaptome-bridge\.json is damaged/);
    put(marker(), '[]');
    expect(() => bridgeStatus(project, sys.home)).toThrow(/is damaged/);
  });

  it('keeps empty hook groups that were there before', () => {
    const group = { matcher: 'x', hooks: [] };
    put(settings(), JSON.stringify({ hooks: { UserPromptSubmit: [group], Stop: [group] } }));
    bridgeInit(sys, project, { hook: true, mcp: true });
    put(settings(), JSON.stringify({ ...read(settings()), language: 'en' }));
    bridgeUpdate(sys, project, { observe: false });
    bridgeRemove(sys, project);
    expect(read(settings())).toEqual({ hooks: { UserPromptSubmit: [group], Stop: [group] }, language: 'en' });
  });

  it('removes a configuration that an update created', () => {
    put(mcpFile(), '{"mcpServers":{}}');
    bridgeInit(sys, project, { hook: false, observe: false });
    fs.rmSync(mcpFile());
    bridgeUpdate(sys, project);
    bridgeRemove(sys, project);
    expect(fs.existsSync(mcpFile())).toBe(false);
  });

  it('does not trust a list of task skills that this home did not write', () => {
    bridgeInit(sys, project, { hook: true, mcp: true, materialize: true });
    const text = '---\nname: syn-one\ndescription: x\n---\nforeign\n';
    put(path.join(project, '.claude', 'skills', 'syn-one', 'SKILL.md'), text);
    put(path.join(project, '.claude', 'skills', '.synaptome-materialized.json'), JSON.stringify({ format: 1, entries: { 'syn-one': { capabilityId: 'a.one', sha: hashText(text), lastOfferedAt: '2026-01-01T00:00:00.000Z' } } }));
    expect(bridgeStatus(project, sys.home).parts.find((p) => p.name.startsWith('task skills'))?.state).toBe('changed');
  });

  it('keeps the plan of a failed update until every file is back, and the next command finishes the job', () => {
    bridgeInit(sys, project, { hook: true, mcp: true });
    const read = () => [mcpFile(), settings(), marker()].map((f) => fs.readFileSync(f, 'utf8'));
    const before = read();
    vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'other', 'synaptome.mjs'));
    const write = Transaction.prototype.write;
    let writes = 0;
    const failing = vi.spyOn(Transaction.prototype, 'write').mockImplementation(function (this: Transaction, ...args) {
      if (++writes === 2) throw new Error('the disk is full');
      return write.apply(this, args);
    });
    const stuck = vi.spyOn(Transaction.prototype, 'rollback').mockReturnValue(['a file (in use)']);
    expect(() => bridgeUpdate(sys, project)).toThrow(/disk is full/);
    failing.mockRestore();
    stuck.mockRestore();
    expect(read()).not.toEqual(before);
    vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'synaptome.mjs'));
    bridgeUpdate(sys, project);
    const steps = (text: string[]) => text.slice(0, 2);
    expect(steps(read())).toEqual(steps(before));
    expect(bridgeStatus(project, sys.home).parts.filter((p) => p.state === 'changed')).toEqual([]);
  });

  it('gives back every byte when the connection was cut off before its last step', () => {
    const [mcp, own] = ['{"mcpServers":{}, "note": 1}', '{"language":   "en"}'];
    put(mcpFile(), mcp);
    put(settings(), own);
    const records: string[] = [];
    const rename = fs.renameSync.bind(fs);
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      rename(from, to);
      if (path.basename(String(to)) === '.synaptome-bridge.json') records.push(fs.readFileSync(to, 'utf8'));
    });
    bridgeInit(sys, project, { hook: true, mcp: true });
    spy.mockRestore();
    expect(records.length).toBeGreaterThan(1);
    put(marker(), records[0]);
    bridgeRemove(sys, project);
    expect([fs.readFileSync(mcpFile(), 'utf8'), fs.readFileSync(settings(), 'utf8')]).toEqual([mcp, own]);
  });
});
