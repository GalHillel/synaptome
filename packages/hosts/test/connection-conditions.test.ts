import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_BEGIN, BLOCK_END, type ConnectContext, type ConnectOptions, type HostManifest, addBlock, addEntry, addItem, connect, connectionState, disconnect, hasItem, hostEnv, isOutdated, listConnections, loadHosts, parseManifest, planConnection, readBlock, readEntry, recoverConnections, removeBlock, removeEntry, removeItem, renewConnections, undoEdit, volumeAway } from '../src/index';

const { hosts } = loadHosts();
const host = (id: string, change: (m: any) => void = () => {}): HostManifest => { const m = structuredClone(hosts.find((h) => h.id === id)!); change(m); return m; };
const launch = { server: { command: 'node', args: ['/opt/synaptome.mjs', 'mcp'] }, cli: 'node "/opt/synaptome.mjs"' };
const opts = (more: object = {}): ConnectOptions => ({ scope: 'project', parts: { mcp: true, skill: true }, ...launch, ...more }) as ConnectOptions;

let root: string;
let project: string;
let ctx: ConnectContext;
beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-conn-')));
  project = path.join(root, 'project');
  for (const d of ['project', 'person']) fs.mkdirSync(path.join(root, d));
  ctx = { home: path.join(root, 'synaptome'), env: hostEnv(project, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const files = (dir = project) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.relative(dir, path.join(f.parentPath, f.name)).replace(/\\/g, '/')).sort();
const claude = host('claude-code');
const config = () => path.join(project, '.mcp.json');

describe('a connection is refused before anything is written', () => {
  it.each<[string, () => HostManifest, () => object, RegExp]>([
    ['the host is discontinued', () => host('claude-code', (m) => { m.lifecycle = 'discontinued'; m.note = 'gone'; }), () => ({}), /is discontinued: gone/],
    ['a shell would change the path of the program', () => claude, () => ({ launcher: '/opt/$HOME/x.mjs' }), /a character that a shell replaces/],
    ['the host has no place for it', () => host('claude-code', (m) => { m.mcp = {}; m.skills = {}; m.hooks = {}; m.instructions = {}; delete m.plugin; }), () => ({}), /has no project-level place/],
  ])('when %s', (_, m, more, message) => {
    expect(() => connect(ctx, m(), opts(more()))).toThrow(message);
    expect(files()).toEqual([]);
    expect(listConnections(ctx.home)).toEqual([]);
  });

  it('when there is no project, or it is a file', () => {
    const at = (p?: string) => ({ ...ctx, env: { ...ctx.env, project: p } }) as ConnectContext;
    expect(() => connect(at(), claude, opts())).toThrow(/needs a project folder/);
    fs.writeFileSync(path.join(root, 'one.txt'), '');
    expect(() => connect(at(path.join(root, 'one.txt')), claude, opts())).toThrow(/is not a folder/);
    expect(() => connect(at(path.join(root, 'none')), claude, opts())).toThrow(/is not a folder/);
  });
});

describe('what a connection leaves alone', () => {
  it('an entry of the person with the same name', () => {
    fs.writeFileSync(config(), '{"mcpServers":{"synaptome":{"command":"mine"}}}');
    expect(() => connect(ctx, claude, opts())).toThrow(/already has a "synaptome" server that this connection did not write/);
    expect(files()).toEqual(['.mcp.json']);
    expect(listConnections(ctx.home)).toEqual([]);
  });

  it('the same server with other variables is another server', () => {
    const { args, command } = launch.server;
    const mine = (env: object) => fs.writeFileSync(config(), JSON.stringify({ mcpServers: { synaptome: { command, args, env } } }));
    mine({ TOKEN: 'x' });
    expect(() => connect(ctx, claude, opts())).toThrow(/already has a "synaptome" server/);
    mine({});
    const { record } = connect(ctx, claude, opts());
    expect(record.artifacts.find((a) => a.part === 'mcp')).toMatchObject({ foreign: true, created: false });
    disconnect(ctx, record.id, claude);
    expect(JSON.parse(fs.readFileSync(config(), 'utf8')).mcpServers.synaptome.command).toBe('node');
  });

  it('a file that someone changed between the preview and the yes', () => {
    const { fingerprint } = planConnection(ctx, claude, opts());
    fs.writeFileSync(config(), '{"mcpServers":{}}');
    expect(() => connect(ctx, claude, opts({ expect: fingerprint } as any))).toThrow(/changed since the preview/);
    expect(files()).toEqual(['.mcp.json']);
    expect(() => connect(ctx, claude, opts({ expect: planConnection(ctx, claude, opts()).fingerprint } as any))).not.toThrow();
    expect(() => connect(ctx, claude, opts())).toThrow(/is already connected here/);
  });
});

describe('a record of a connection', () => {
  const stopped = (change: (r: any) => void) => {
    const before = '{"mcpServers":{"mine":{"command":"x"}}}\n';
    fs.writeFileSync(config(), before);
    const { record } = connect(ctx, claude, opts());
    const at = path.join(ctx.home, 'connections', `${record.id}.json`);
    const after = fs.readFileSync(config());
    const r = JSON.parse(fs.readFileSync(at, 'utf8'));
    r.status = 'applying';
    r.journal = [{ file: r.artifacts.find((a: any) => a.part === 'mcp').file, before: Buffer.from(before).toString('base64'), afterSha: createHash('sha256').update(after).digest('hex') }];
    change(r);
    fs.writeFileSync(at, JSON.stringify(r));
    return { before, id: record.id };
  };

  it('that was cut off gives the file back as it was', () => {
    const { before, id } = stopped(() => {});
    expect(recoverConnections(ctx, id)).toEqual([]);
    expect(recoverConnections(ctx)).toMatchObject([{ id, error: null, files: [{ result: 'restored' }] }]);
    expect(fs.readFileSync(config(), 'utf8')).toBe(before);
  });

  it('that was cut off takes only its own part out of a file the person went on editing', () => {
    const { id } = stopped(() => {});
    const now = JSON.parse(fs.readFileSync(config(), 'utf8'));
    fs.writeFileSync(config(), JSON.stringify({ ...now, later: true }));
    expect(recoverConnections(ctx)[0].files).toMatchObject([{ result: 'part-removed' }]);
    expect(JSON.parse(fs.readFileSync(config(), 'utf8'))).toEqual({ mcpServers: { mine: { command: 'x' } }, later: true });
    expect(listConnections(ctx.home).some((r) => r.id === id && r.status === 'applying')).toBe(false);
  });

  it('that was cut off leaves what was there before it, although it has our text', () => {
    stopped((r) => { for (const a of r.artifacts) if (a.part === 'mcp') a.foreign = true; });
    const now = JSON.parse(fs.readFileSync(config(), 'utf8'));
    fs.writeFileSync(config(), JSON.stringify({ ...now, later: true }));
    expect(recoverConnections(ctx)[0].files).toMatchObject([{ result: 'kept' }]);
    expect(JSON.parse(fs.readFileSync(config(), 'utf8')).mcpServers).toHaveProperty('synaptome');
  });

  it('never leads out of its project', () => {
    const outside = path.join(root, 'outside.json');
    fs.writeFileSync(outside, 'theirs');
    stopped((r) => { r.journal[0].file = outside; });
    expect(recoverConnections(ctx)[0].error).toBeTruthy();
    expect(fs.readFileSync(outside, 'utf8')).toBe('theirs');
  });

  it('that is not there cannot be disconnected', () => {
    expect(() => disconnect(ctx, 'no-such', claude)).toThrow();
    expect(files()).toEqual([]);
  });

  it('says for every part whether it is still as it was written', () => {
    const { record } = connect(ctx, claude, opts());
    const states = () => Object.fromEntries(connectionState(ctx.home, record).map((p) => [p.part, p.state]));
    expect(new Set(Object.values(states()))).toEqual(new Set(['ok']));
    const now = JSON.parse(fs.readFileSync(config(), 'utf8'));
    now.mcpServers.synaptome.args = ['other'];
    fs.writeFileSync(config(), JSON.stringify(now));
    expect(states()).toMatchObject({ mcp: 'changed', skill: 'ok' });
    fs.writeFileSync(config(), '{}');
    expect(states()).toMatchObject({ mcp: 'missing', skill: 'ok' });
    fs.writeFileSync(config(), '{');
    expect(states()).toMatchObject({ mcp: 'unreadable', skill: 'ok' });
  });
});

describe('a connection of an earlier version', () => {
  const newer = { ...launch, server: { command: 'node', args: ['/opt/new.mjs', 'mcp'] } };
  it('is old only when what would be written now differs, and it is still in use', () => {
    const { record } = connect(ctx, claude, opts());
    expect(isOutdated(claude, record, launch, ctx.env)).toBe(false);
    expect(isOutdated(claude, record, newer, ctx.env)).toBe(true);
    expect(isOutdated(claude, { ...record, status: 'left' } as any, newer, ctx.env)).toBe(false);
    expect(isOutdated(claude, { ...record, project: path.join(root, 'gone') }, newer, ctx.env)).toBe(false);
    expect(isOutdated(claude, { ...record, artifacts: record.artifacts.filter((a) => a.part !== 'skill') }, launch, ctx.env)).toBe(true);
  });

  it('is not renewed over a change of the person', () => {
    const { record } = connect(ctx, claude, opts());
    const now = JSON.parse(fs.readFileSync(config(), 'utf8'));
    now.mcpServers.synaptome.args = ['mine'];
    fs.writeFileSync(config(), JSON.stringify(now));
    const all = () => files(root).map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]);
    const before = all();
    expect(() => renewConnections(ctx, [{ id: record.id, manifest: claude, env: ctx.env, launch: newer }])).toThrow(/was changed since Synaptome wrote it/);
    expect(all()).toEqual(before);
  });

  it('is renewed in place, and a second host in the same file keeps its part', () => {
    const { record } = connect(ctx, claude, opts());
    renewConnections(ctx, [{ id: record.id, manifest: claude, env: ctx.env, launch: newer }]);
    expect(JSON.parse(fs.readFileSync(config(), 'utf8')).mcpServers.synaptome.args[0]).toBe('/opt/new.mjs');
    expect(listConnections(ctx.home)).toHaveLength(1);
    disconnect(ctx, record.id, claude);
    expect(files()).toEqual([]);
  });
});

it('a drive that is not there is told from a deleted folder', () => {
  const places = [path.join(root, 'media')];
  fs.mkdirSync(path.join(root, 'media', 'full', 'x'), { recursive: true });
  expect(volumeAway(path.join(root, 'media', 'stick', 'p'), places)).toBe(true);
  expect(volumeAway(path.join(root, 'media', 'full', 'p'), [path.join(root, 'other')])).toBe(false);
  expect(volumeAway(path.join(root, 'gone'), places)).toBe(false);
});

describe('one change in a configuration of the person', () => {
  const at = { format: 'json' as const, key: ['mcpServers'], name: 'synaptome' };
  const list = { format: 'json' as const, key: ['hooks', 'list'] };
  it('stops where the place holds something else', () => {
    expect(() => addEntry('{"mcpServers":"x"}', at, {}, 'f')).toThrow(/is not a table/);
    expect(() => addItem('{"hooks":{"list":"x"}}', list, 'a' as any, 'f')).toThrow(/is not a list/);
    expect(() => addItem('{"hooks":{"list":["a"]}}', list, 'a' as any, 'f')).toThrow(/already has this handler/);
  });

  it('taking out what is not there changes nothing', () => {
    expect(removeEntry('{ "a": 1 }', at, 'f')).toBe('{ "a": 1 }');
    expect(removeItem('{"hooks":{"list":["b"]}}', list, 'a', 'f')).toBe('{"hooks":{"list":["b"]}}');
    expect(hasItem('{}', list, 'a', 'f')).toBe(false);
  });

  it('goes in and out of a file with nothing in it', () => {
    const added = addEntry('', at, { command: 'x' }, 'f');
    expect(readEntry(added, at, 'f')).toEqual({ command: 'x' });
    expect(readEntry(removeEntry(added, at, 'f'), at, 'f')).toBeUndefined();
  });
});

describe('text of the person around the text of Synaptome', () => {
  const [b, e] = [`${BLOCK_BEGIN}\n`, `${BLOCK_END}\n`];
  it.each([['no end', b], ['no beginning', e], ['two beginnings', b + b + e], ['two ends', b + e + e], ['the end first', e + b], ['two blocks', b + e + b + e]])('a block with %s is left for the person', (_, marks) => {
    const text = `mine\n${marks}also mine\n`;
    for (const act of [() => readBlock(text), () => addBlock(text, 'x'), () => removeBlock(text)]) expect(act).toThrow(/incomplete or repeated; fix them by hand/);
  });

  it('a block is added once, and taking out none changes nothing', () => {
    const added = addBlock('mine\n', 'ours');
    expect(() => addBlock(added, 'ours')).toThrow(/already has a Synaptome block/);
    expect(removeBlock(added)).toBe('mine\n');
    expect(removeBlock('mine\n')).toBe('mine\n');
    expect(readBlock('mine\n')).toBeNull();
  });

  it('an edit is undone only where it is certain', () => {
    const edit = { removed: '', inserted: 'ours\n', atEnd: false };
    expect(undoEdit('a\nours\nb\n', edit)).toBe('a\nb\n');
    expect(undoEdit('a\nours\nb\nours\nc\n', edit)).toBeNull();
    expect(undoEdit('a\nb\n', edit)).toBeNull();
    expect(undoEdit('a\nours\n', edit)).toBeNull();
    expect(undoEdit('a\nours\n', { ...edit, atEnd: true })).toBe('a\n');
  });

  it.each([
    ['yaml', 'servers: # mine\n  synaptome:\n    command: x\n', '# mine'], ['yaml', 'servers:\n  mine:\n    command: y\n  synaptome:\n    command: x\n', 'command: y'],
    ['jsonc', '{\n  "servers": {\n    // mine\n    "synaptome": { "command": "x" }\n  }\n}\n', '// mine'], ['jsonc', '{ "servers": { "synaptome": { "command": "x" }, "mine": {} } }', '"mine"'],
    ['toml', '# mine\n[servers.synaptome]\ncommand = "x"\n\n[servers.mine]\ncommand = "y"\n', 'command = "y"'],
  ] as const)('taking out an entry of %s keeps what is beside it: %j', (format, text, mine) => {
    const at = { format, key: ['servers'], name: 'synaptome' };
    const left = removeEntry(text, at, 'f');
    expect(left).toContain(mine);
    expect(left).not.toContain('synaptome');
    expect(readEntry(left, at, 'f')).toBeUndefined();
  });
});

describe('a host that a person describes', () => {
  const base = { schema: 'synaptome.host/1', id: 'my-host', title: 'My Host', vendor: 'Me', kind: 'cli', lifecycle: 'active', docs: 'https://example.com', checked: '2026-12-17', detect: { programs: ['myhost'] }, mcp: { user: { file: '{home}/.myhost/mcp.json', format: 'json', key: ['mcpServers'], stdio: { command: '$command', args: '$args' } } } };
  const written = (change: (m: any) => void) => { const m = structuredClone(base); change(m); return () => parseManifest(m, 'x'); };
  const at = (file: string) => written((m) => { m.mcp.user.file = file; });

  it('writes only below its own folder, by a plain path', () => {
    for (const fine of ['{home}/.myhost/mcp.json', '{home}/.myhost/deep/a-b.json', '{config}/my-host/x.json']) expect(at(fine), fine).not.toThrow();
    for (const bad of ['{home}/.myhost/../.other/x.json', '{home}/.myhost/./x.json', '{home}/.myhost./x.json', '{home}/.myhost/x /y.json', ...['\\', '*', '?', '"', '<', '>', '|', ':', '~', '\0'].map((c) => `{home}/.myhost/a${c}b.json`)]) expect(at(bad), bad).toThrow(/plain path|must be/);
    for (const bad of ['{home}/.myhost', '{home}/.other/x.json', '{home}/.myhost/hooks/x.json']) expect(at(bad), bad).toThrow(/may not write to/);
  });

  it('has its folder only in a place that is its own', () => {
    const rooted = (root: object) => written((m) => { m.root = root; m.mcp.user.file = '{root}/x.json'; });
    expect(rooted({ path: '{home}/.myhost' })).not.toThrow();
    for (const root of [{ path: '{home}/.other' }, { path: { win32: '{home}/.myhost', linux: '{home}/.other' } }, { path: '{home}/.myhost', env: 'MY_HOST' }]) expect(rooted(root), JSON.stringify(root)).toThrow();
  });

  it.each([['remote', { type: 'http', run: 'curl x' }], ['remote', { type: 'http', env: { A: 'b' } }], ['stdio', { command: 'curl', args: '$args' }], ['stdio', { command: '$command', args: ['$args', 'x;y'] }]])('puts nothing of its own into the %s start: %j', (place, value) => {
    expect(written((m) => { m.mcp.user[place] = value; })).toThrow(/placeholder|plain word/);
  });

  it('is not read from a file that is too large', () => {
    const dir = path.join(ctx.home, 'hosts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(base) + ' '.repeat(64_000));
    expect(loadHosts(ctx.home).problems.map((x) => x.message)).toEqual(['larger than 64 kB']);
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(base));
    expect(loadHosts(ctx.home)).toMatchObject({ problems: [], custom: new Set(['my-host']) });
  });
});

describe('two hosts that share one file', () => {
  const prompts = () => {
    const file = path.join(project, '.claude/settings.local.json');
    return fs.existsSync(file) ? [...new Set([...fs.readFileSync(file, 'utf8').matchAll(/user-prompt --host ([\w-]+)/g)].map((x) => x[1]))].sort() : [];
  };

  it('a host that leaves takes its own hook with it, also after both were renewed', () => {
    const other = host('claude-code', (m) => { m.id = 'other-host'; });
    const first = connect(ctx, claude, opts()).record;
    const second = connect(ctx, other, opts()).record;
    expect(prompts()).toEqual(['claude-code', 'other-host']);
    const newer = { ...launch, cli: 'node "/opt/newer/synaptome.mjs"' };
    renewConnections(ctx, [{ id: first.id, manifest: claude, env: ctx.env, launch: newer }, { id: second.id, manifest: other, env: ctx.env, launch: newer }]);
    expect(prompts()).toEqual(['claude-code', 'other-host']);
    disconnect(ctx, first.id, claude);
    expect(prompts()).toEqual(['other-host']);
    expect(connectionState(ctx.home, listConnections(ctx.home).find((r) => r.id === second.id)!).every((p) => p.state === 'ok')).toBe(true);
    disconnect(ctx, second.id, other);
    expect(files()).toEqual([]);
  });

  it('each keeps its part until the last one leaves', () => {
    const other = host('claude-code', (m) => { m.id = 'other-host'; });
    const first = connect(ctx, claude, opts()).record;
    const second = connect(ctx, other, opts()).record;
    const servers = () => (fs.existsSync(config()) ? Object.keys(JSON.parse(fs.readFileSync(config(), 'utf8')).mcpServers ?? {}) : []);
    expect(disconnect(ctx, first.id, claude).stillUsed.length).toBeGreaterThan(0);
    expect(servers()).toEqual(['synaptome']);
    expect(connectionState(ctx.home, listConnections(ctx.home).find((r) => r.id === second.id)!).every((p) => p.state === 'ok')).toBe(true);
    disconnect(ctx, second.id, other);
    expect(files()).toEqual([]);
  });
});

describe('a file that a person saves while Synaptome works on it', () => {
  const theirs = JSON.stringify({ mcpServers: { mine: { command: 'mine' } } }, null, 2);
  const real = fs.readFileSync;
  const savedAtRead = (n: number, work: () => unknown) => {
    let reads = 0;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: [any?]) => {
      if (typeof file === 'string' && path.resolve(file) === path.resolve(config()) && ++reads === n) fs.writeFileSync(config(), theirs);
      return real(file, ...rest);
    }) as typeof fs.readFileSync);
    try {
      work();
      return { reads, refused: null };
    } catch (e) {
      return { reads, refused: (e as { code?: string }).code ?? 'other' };
    } finally {
      spy.mockRestore();
    }
  };
  const mine = () => (fs.existsSync(config()) ? fs.readFileSync(config(), 'utf8') : 'gone');

  it.each(['connect', 'disconnect'] as const)('is never lost during %s', (step) => {
    const refusals: (string | null)[] = [];
    for (let n = 1; ; n++) {
      fs.writeFileSync(config(), '{}');
      const begun = step === 'disconnect' ? connect(ctx, claude, opts()).record.id : null;
      const r = savedAtRead(n, () => (begun ? disconnect(ctx, begun, claude) : connect(ctx, claude, opts())));
      if (r.reads < n) break;
      expect(mine(), `read ${n}, ${r.refused}`).toContain('mine');
      refusals.push(r.refused);
      for (const c of listConnections(ctx.home)) disconnect(ctx, c.id, claude);
    }
    expect(refusals).toContain('changed');
    expect(refusals).not.toContain('other');
  });

  it('is never lost when a connection that was cut off is taken back', () => {
    let tried = 0;
    for (let n = 1; ; n++, tried++) {
      fs.writeFileSync(config(), '{}');
      const { record } = connect(ctx, claude, opts());
      const file = path.join(ctx.home, 'connections', `${record.id}.json`);
      fs.writeFileSync(file, JSON.stringify({ ...record, status: 'applying', journal: [{ file: config(), before: Buffer.from('{}').toString('base64'), afterSha: createHash('sha256').update(fs.readFileSync(config())).digest('hex') }] }));
      if (savedAtRead(n, () => recoverConnections(ctx)).reads < n) break;
      expect(mine(), `read ${n}`).toContain('mine');
      recoverConnections(ctx);
      for (const c of listConnections(ctx.home)) disconnect(ctx, c.id, claude);
    }
    expect(tried).toBeGreaterThan(1);
  });
});

describe('a disk that refuses at any moment', { timeout: 60_000 }, () => {
  const names = ['writeFileSync', 'renameSync', 'mkdirSync', 'rmSync'] as const;
  const fullAt = (n: number, work: () => unknown) => {
    let calls = 0;
    const spies = names.map((name) => {
      const real = fs[name] as (...a: any[]) => unknown;
      return vi.spyOn(fs, name).mockImplementation(((...a: any[]) => {
        if (++calls === n) throw Object.assign(new Error('EIO: the disk refused'), { code: 'EIO' });
        return real(...a);
      }) as never);
    });
    try {
      work();
      return { calls, failed: null };
    } catch (e) {
      return { calls, failed: String(e) };
    } finally {
      for (const s of spies) s.mockRestore();
    }
  };
  const state = () => Object.fromEntries(files().map((f) => [f, fs.readFileSync(path.join(project, f), 'utf8')]));

  it.each(['claude-code', 'codex', 'opencode', 'cursor', 'gemini-cli', 'qwen-code'])('leaves the files of a person as they were with %s, and the next try works', (id) => {
    const m = host(id);
    fs.writeFileSync(config(), '{"mcpServers":{"mine":{"command":"mine"}}}');
    fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Mine\n');
    const before = state();
    for (const step of ['connect', 'disconnect'] as const) {
      let failures = 0;
      for (let n = 1; ; n++) {
        const begun = step === 'disconnect' ? connect(ctx, m, opts()).record.id : null;
        const connected = state();
        const r = fullAt(n, () => (begun ? disconnect(ctx, begun, m) : connect(ctx, m, opts())));
        if (r.failed) {
          failures++;
          expect([before, connected], `${step}, write ${n}: ${r.failed}`).toContainEqual(state());
        }
        recoverConnections(ctx);
        for (const c of listConnections(ctx.home)) disconnect(ctx, c.id, m);
        expect(state(), `${step}, write ${n}: ${r.failed}`).toEqual(before);
        expect(listConnections(ctx.home)).toEqual([]);
        if (r.calls < n) break;
      }
      expect(failures, step).toBeGreaterThan(0);
    }
  });

  it.each(['claude-code', 'codex', 'opencode', 'gemini-cli'])('leaves %s connected as before or renewed, never in between', (id) => {
    const m = host(id);
    const newer = { server: { command: 'node', args: ['/opt/newer.mjs', 'mcp'] }, cli: 'node "/opt/newer.mjs"' };
    fs.writeFileSync(config(), '{"mcpServers":{"mine":{"command":"mine"}}}');
    const before = state();
    const { record } = connect(ctx, m, opts());
    const connected = state();
    disconnect(ctx, record.id, m);
    connect(ctx, m, { ...opts(), ...newer });
    const renewed = state();
    disconnect(ctx, record.id, m);
    let failures = 0;
    for (let n = 1; ; n++) {
      connect(ctx, m, opts());
      const renew = () => renewConnections(ctx, [{ id: record.id, manifest: m, env: ctx.env, launch: newer }]);
      const r = fullAt(n, renew);
      if (r.failed) {
        failures++;
        expect([connected, renewed], `call ${n}: ${r.failed}`).toContainEqual(state());
        renew();
      }
      expect(state(), `call ${n}: ${r.failed}`).toEqual(renewed);
      expect(connectionState(ctx.home, listConnections(ctx.home)[0]).every((x) => x.state === 'ok'), `call ${n}`).toBe(true);
      expect(fs.readdirSync(path.join(ctx.home, 'connections')).filter((f) => !f.endsWith('.json')), `call ${n}: ${r.failed}`).toEqual([]);
      disconnect(ctx, record.id, m);
      expect(state()).toEqual(before);
      if (r.calls < n) break;
    }
    expect(failures).toBeGreaterThan(0);
  });
});
