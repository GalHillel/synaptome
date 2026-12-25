import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as ownership from '@synaptome/ownership';
import { isSealed, sealRecord, tempSystem } from '@synaptome/core';
import { bridgeInit, bridgeRemove, bridgeStatus, bridgeUpdate } from '../src/commands/bridge';

vi.mock('@synaptome/ownership', async (load) => ({ ...(await load<typeof ownership>()) }));

let sys: ReturnType<typeof tempSystem>;
let base: string;
let project: string;
const settings = () => path.join(project, '.claude', 'settings.local.json');
const mcpFile = () => path.join(project, '.mcp.json');
const marker = () => path.join(project, '.synaptome-bridge.json');
const text = (file: string) => fs.readFileSync(file, 'utf8');
const put = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const programAt = (name: string) => vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, name, 'synaptome.mjs'));
const copies = () => {
  const dir = path.join(sys.home, 'backups', 'projects');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

beforeEach(() => {
  sys = tempSystem();
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-cut-')));
  project = path.join(base, 'project');
  fs.mkdirSync(project);
  vi.stubEnv('SYNAPTOME_CLAUDE_ROOT', path.join(base, 'claude'));
  programAt('one');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  sys.dispose();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('an update of a connected project', () => {
  it.each(['.mcp.json', 'SKILL.md', 'settings.local.json'])('that ends without a word after writing %s is taken back before the next change', (last) => {
    const [mcp, own] = ['{"mcpServers":{}, "note": 1}', '{"language":   "en"}'];
    put(mcpFile(), mcp);
    put(settings(), own);
    bridgeInit(sys, project, { hook: true, mcp: true });
    programAt('two');
    const write = ownership.Transaction.prototype.write;
    const rollback = vi.spyOn(ownership.Transaction.prototype, 'rollback').mockReturnValue([]);
    const rm = fs.rmSync.bind(fs);
    const kept = vi.spyOn(fs, 'rmSync').mockImplementation((f, o) => (String(f).includes(path.join('backups', 'projects')) ? undefined : rm(f, o)));
    const writes = vi.spyOn(ownership.Transaction.prototype, 'write').mockImplementation(function (this: ownership.Transaction, file, content) {
      write.call(this, file, content);
      if (file.endsWith(last)) throw new Error('stopped');
    });
    expect(() => bridgeUpdate(sys, project)).toThrow('stopped');
    for (const spy of [writes, rollback, kept]) spy.mockRestore();
    expect(bridgeRemove(sys, project).kept).toEqual([]);
    expect([text(mcpFile()), text(settings())]).toEqual([mcp, own]);
    expect(fs.readdirSync(project).sort()).toEqual(['.claude', '.mcp.json']);
  });

  it('that creates the settings file again removes it again', () => {
    put(settings(), '{}');
    bridgeInit(sys, project, { hook: true, mcp: true });
    fs.rmSync(settings());
    bridgeUpdate(sys, project);
    bridgeRemove(sys, project);
    expect(fs.existsSync(settings())).toBe(false);
  });

  it('keeps a copy of the settings the first time it changes them', () => {
    const own = '{"language":   "en"}';
    put(settings(), own);
    bridgeInit(sys, project, { hook: false, observe: false });
    bridgeUpdate(sys, project, { observe: true });
    expect(text(settings())).toContain('hook observe');
    bridgeRemove(sys, project);
    expect(text(settings())).toBe(own);
    bridgeInit(sys, project, { hook: false, observe: false });
    bridgeUpdate(sys, project, { observe: true });
    bridgeUpdate(sys, project, { observe: false });
    expect(text(settings())).toBe(own);
  });
});

it('settings that only held hooks of Synaptome leave with the last of them', () => {
  bridgeInit(sys, project, { hook: false, observe: true });
  expect(text(settings())).toContain('hook observe');
  bridgeUpdate(sys, project, { observe: false });
  expect(fs.existsSync(settings())).toBe(false);
  bridgeRemove(sys, project);
  expect(fs.readdirSync(project)).toEqual([]);
});

it('a removal that stops at the task skills can be repeated', () => {
  bridgeInit(sys, project, { hook: true, mcp: true });
  const rm = fs.rmSync.bind(fs);
  const stopped = vi.spyOn(fs, 'rmSync').mockImplementation((f, o) => {
    if (path.basename(String(f)) === '.synaptome-materialized.json') throw new Error('stopped');
    return rm(f, o);
  });
  expect(() => bridgeRemove(sys, project)).toThrow('stopped');
  stopped.mockRestore();
  expect(bridgeStatus(project, sys.home).connected).toBe(true);
  expect(bridgeRemove(sys, project).kept).toEqual([]);
  expect(fs.readdirSync(project)).toEqual([]);
});

it('a hook the person changed is named, left in place, and not joined by a second one', () => {
  bridgeInit(sys, project, { hook: true, mcp: true });
  put(settings(), text(settings()).replace('hook user-prompt', 'hook user-prompt --verbose'));
  expect(bridgeStatus(project, sys.home).parts.find((p) => p.name === 'prompt hook')!.state).toBe('changed');
  expect(bridgeUpdate(sys, project).kept).toContainEqual(expect.stringContaining('UserPromptSubmit'));
  expect(JSON.parse(text(settings())).hooks.UserPromptSubmit).toHaveLength(1);
  expect(bridgeRemove(sys, project).kept).toContainEqual(expect.stringContaining('UserPromptSubmit'));
  expect(text(settings())).toContain('--verbose');
});

it.each(['null', '[]', '3', '{"format":2,"mcp":{"path":"a"},"skill":{"path":"b"},"dirs":"x"}'])('the record %s is reported as damaged', (content) => {
  put(marker(), content);
  for (const run of [() => bridgeStatus(project, sys.home), () => bridgeRemove(sys, project), () => bridgeUpdate(sys, project)]) expect(run).toThrow(/is damaged/);
});

describe('the servers a project already had', () => {
  const mine = '{"mcpServers":{"mine":{"command":"x","env":{"TOKEN":"do-not-copy"}}}, "note": 1}';
  it('are never written into the record inside the project, and come back byte for byte', () => {
    put(mcpFile(), mine);
    bridgeInit(sys, project, { hook: true, mcp: true });
    expect(text(marker())).not.toContain('do-not-copy');
    programAt('two');
    bridgeUpdate(sys, project);
    expect(text(marker())).not.toContain('do-not-copy');
    bridgeRemove(sys, project);
    expect(text(mcpFile())).toBe(mine);
    expect(copies()).toEqual([]);
  });

  it('move out of a record that version 1.0.0 wrote', () => {
    put(mcpFile(), mine);
    bridgeInit(sys, project, { hook: true, mcp: true });
    const record = JSON.parse(text(marker()));
    delete record.mcp.kept;
    delete record.seal;
    record.mcp.original = mine;
    record.mcp.written = ownership.sha256(text(mcpFile()));
    const sealed = sealRecord(sys.home, project, 'bridge', record);
    expect(isSealed(sys.home, project, 'bridge', sealed)).toBe(true);
    put(marker(), JSON.stringify(sealed));
    programAt('two');
    bridgeUpdate(sys, project);
    expect(text(marker())).not.toContain('do-not-copy');
    bridgeRemove(sys, project);
    expect(text(mcpFile())).toBe(mine);
  });
});

it('a change of the project waits for another change of the same files', () => {
  const held: string[] = [];
  const run = sys.db.run.bind(sys.db);
  vi.spyOn(sys.db, 'run').mockImplementation((sql: string, ...args: any[]) => {
    if (sql.startsWith('INSERT INTO host_locks')) held.push(String(args[1]));
    return run(sql, ...args);
  });
  bridgeInit(sys, project, { hook: true, mcp: true });
  bridgeUpdate(sys, project);
  bridgeRemove(sys, project);
  expect(held.filter((t) => t === mcpFile())).toHaveLength(3);
});

it('names the record of an update that cannot be read, and writes that record through to the disk', () => {
  bridgeInit(sys, project, { hook: true, mcp: true });
  programAt('two');
  const written = vi.spyOn(ownership, 'writeAtomic');
  bridgeUpdate(sys, project);
  const record = written.mock.calls.find(([file]) => String(file).endsWith('.update.json'))!;
  expect(record[3]).toBe(true);
  put(String(record[0]), '[{"file":');
  expect(() => bridgeUpdate(sys, project)).toThrow(/\.update\.json cannot be read/);
  expect(fs.existsSync(String(record[0]))).toBe(true);
});

it('the place of the program has to be a whole path', () => {
  vi.stubEnv('SYNAPTOME_LAUNCHER', 'bin/synaptome.mjs');
  expect(() => bridgeInit(sys, project, { hook: true, mcp: true })).toThrow(/SYNAPTOME_LAUNCHER must be an absolute path/);
});

describe('a file that a person saves while the bridge works on it', () => {
  const real = fs.readFileSync;
  const theirs = '{"mine": "kept"}\n';
  const steps = {
    init: () => bridgeInit(sys, project, { hook: true, mcp: true }),
    update: () => bridgeUpdate(sys, project, { inline: true, observe: true }),
    remove: () => bridgeRemove(sys, project),
  };
  const savedAtRead = (file: string, n: number, work: () => unknown) => {
    let reads = 0;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((at: fs.PathOrFileDescriptor, ...rest: [any?]) => {
      if (typeof at === 'string' && path.resolve(at) === path.resolve(file) && ++reads === n) fs.writeFileSync(file, theirs);
      return real(at, ...rest);
    }) as typeof fs.readFileSync);
    try {
      work();
    } catch {
    } finally {
      spy.mockRestore();
    }
    return reads;
  };

  it.each(['init', 'update', 'remove'].flatMap((step) => ['.mcp.json', '.claude/settings.local.json'].map((name) => [step, name] as const)))('%s never loses what was saved in %s', (step, name) => {
    const file = path.join(project, name);
    let tried = 0;
    for (let n = 1; ; n++, tried++) {
      fs.rmSync(path.join(project, '.claude'), { recursive: true, force: true });
      for (const f of fs.readdirSync(project)) if (f.startsWith('.')) fs.rmSync(path.join(project, f), { recursive: true, force: true });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '{}\n');
      if (step !== 'init') bridgeInit(sys, project, step === 'update' ? { hook: true, mcp: true, observe: false } : { hook: true, mcp: true });
      if (savedAtRead(file, n, steps[step as keyof typeof steps]) < n) break;
      expect(fs.readFileSync(file, 'utf8'), `read ${n}`).toContain('mine');
    }
    expect(tried).toBeGreaterThan(1);
  });
});

it.each(['init', 'update', 'remove'])('a disk that refuses at any moment of %s leaves the files as they were before or after it', (step) => {
  const state = () => Object.fromEntries(fs.readdirSync(project, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).sort().map((f) => [path.relative(project, f), text(f)]));
  const own = '{"mine": "kept"}\n';
  put(mcpFile(), own);
  put(settings(), own);
  const before = state();
  const hooks = { hook: true, mcp: true, observe: false };
  let failures = 0;
  for (let n = 1; ; n++) {
    if (step !== 'init') bridgeInit(sys, project, hooks);
    const start = state();
    let calls = 0;
    const spies = (['writeFileSync', 'renameSync', 'mkdirSync', 'rmSync'] as const).map((name) => {
      const real = fs[name] as (...a: any[]) => unknown;
      return vi.spyOn(fs, name).mockImplementation(((...a: any[]) => {
        if (++calls === n) throw Object.assign(new Error('EIO: the disk refused'), { code: 'EIO' });
        return real(...a);
      }) as never);
    });
    let failed: unknown = null;
    let named = '';
    try {
      if (step === 'init') bridgeInit(sys, project, hooks);
      else if (step === 'update') named = bridgeUpdate(sys, project, { observe: true }).kept.join('\n');
      else named = bridgeRemove(sys, project).kept.join('\n');
    } catch (e) {
      failed = e;
    } finally {
      for (const s of spies) s.mockRestore();
    }
    if (failed) {
      failures++;
      expect(state(), `call ${n}: ${failed}`).toEqual(start);
    }
    const told = copies().filter((c) => named.includes(c));
    if (fs.existsSync(marker())) bridgeRemove(sys, project);
    expect(state(), `call ${n}: ${failed}`).toEqual(before);
    expect(copies().filter((c) => !told.includes(c)), `call ${n}: ${failed}`).toEqual([]);
    for (const c of told) fs.rmSync(path.join(sys.home, 'backups', 'projects', c), { force: true });
    if (calls < n) break;
  }
  expect(failures).toBeGreaterThan(0);
});
