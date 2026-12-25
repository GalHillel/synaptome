import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashFiles } from '@synaptome/core';
import { hostEnv, loadHosts } from '@synaptome/hosts';
import { buildAdapterRegistry, claudeCodeAdapter, dirOps, fileOps, manifestAdapter, mcpEntryFor, mcpOps, shapeFor, sidecarOf, treeDigest, unsupportedHosts } from '../src/index';

const file = (p: string, content: string) => ({ path: p, content, size: content.length });
const cap = (kind: string, name = 'notes', more: object = {}) => ({ id: `acme.${name}`, name, kind, provenance: { url: 'https://example.test' }, license: { spdx: 'MIT' }, commit: 'a', ...more }) as any;
const text = (head: string) => `---\n${head}\n---\n# Notes\n`;
const GOOD = 'name: notes\ndescription: Writes notes.';
const server = (more: object) => [file('server.json', JSON.stringify({ name: 'acme/docs', ...more }))];
const docs = server({ remotes: [{ type: 'http', url: 'https://docs.example.com/mcp' }] });

let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-conditions-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const host = () => claudeCodeAdapter({ claudeRoot: dir, projectRoot: dir });
const manifest = (change: (m: any) => void = () => {}) => {
  const m = structuredClone(loadHosts().hosts.find((h) => h.id === 'gemini-cli')!) as any;
  change(m);
  return manifestAdapter(m, [], { env: { ...hostEnv(), home: dir, env: {} } as any, allowUnproven: true });
};

describe('a skill folder', () => {
  const at = () => path.join(dir, 'skills', 'notes');
  const place = (head = GOOD, more = [file('docs/more.md', 'More.')]) => host().materialize(cap('skill'), [file('SKILL.md', text(head)), ...more], at());
  const verdict = () => host().verify(cap('skill'), at());

  it('is right when its files are those that were written', () => {
    place();
    expect(verdict()).toMatchObject({ ok: true, detail: expect.stringContaining('2 file(s) match') });
    expect(fs.readFileSync(path.join(at(), 'docs', 'more.md'), 'utf8')).toBe('More.');
    fs.appendFileSync(path.join(at(), 'docs', 'more.md'), 'x');
    expect(verdict()).toEqual({ ok: false, detail: 'installed files do not match the canonical snapshot' });
  });

  it.each([
    ['name: [a, b]\ndescription: d', /name "a,b" is not a valid skill name/], ['name: Notes\ndescription: d', /not a valid skill name/], [`name: ${'n'.repeat(65)}\ndescription: d`, /not a valid skill name/], ['description: d', /not a valid skill name/],
    ['name: notes', /description missing/], ['name: notes\ndescription: [a, b]', /description missing/], ['name: notes\ndescription: "  "', /description missing/], [`name: notes\ndescription: ${'d'.repeat(1025)}`, /1025 characters \(limit 1024\)/],
  ])('is wrong when it begins with %j', (head, detail) => {
    place(head);
    expect(verdict()).toEqual({ ok: false, detail: expect.stringMatching(detail) });
  });

  it('is wrong without its main file or its record, and is then not removed', () => {
    place();
    fs.rmSync(path.join(at(), '.synaptome.json'));
    expect(verdict()).toEqual({ ok: false, detail: 'management marker missing' });
    expect(() => host().remove(at())).toThrow(/has no Synaptome marker/);
    expect(dirOps.owner(at())).toBeNull();
    expect(fs.existsSync(at())).toBe(true);
    fs.rmSync(path.join(at(), 'SKILL.md'));
    expect(verdict()).toEqual({ ok: false, detail: 'SKILL.md missing after install' });
  });

  it('is never written over another folder, and removing what is not there does nothing', () => {
    host().remove(at());
    fs.mkdirSync(at(), { recursive: true });
    fs.writeFileSync(path.join(at(), 'mine.txt'), 'mine');
    expect(() => place()).toThrow(/Refusing to write into existing directory/);
    expect(fs.readdirSync(at())).toEqual(['mine.txt']);
  });

  it('goes to a copy and back, and the copy replaces what was there', () => {
    place();
    const before = treeDigest(at());
    const kept = path.join(dir, 'kept', 'deep', 'copy');
    dirOps.backup(at(), kept);
    fs.writeFileSync(path.join(at(), 'later.txt'), 'x');
    dirOps.restore(kept, at());
    expect(treeDigest(at())).toBe(before);
    expect(dirOps.payloadHash(at())).toBe(hashFiles([file('SKILL.md', text(GOOD)), file('docs/more.md', 'More.')]));
    expect(dirOps.payloadHash(path.join(dir, 'none'))).toBeNull();
  });

  it('is told apart by the files inside its folders, and a file by its text', () => {
    place();
    const before = treeDigest(at());
    fs.writeFileSync(path.join(at(), 'docs', 'more.md'), 'Less.');
    expect(treeDigest(at())).not.toBe(before);
    const one = path.join(dir, 'one.txt');
    fs.writeFileSync(one, 'a');
    const first = treeDigest(one);
    fs.writeFileSync(one, 'b');
    expect(treeDigest(one)).not.toBe(first);
  });
});

describe('an agent or a command', () => {
  const at = (kind = 'agents') => path.join(dir, kind, 'notes.md');
  const verdict = (id = 'acme.notes') => host().verify(cap('agent', 'notes', { id }), at());
  const place = (head = GOOD, more: ReturnType<typeof file>[] = []) => host().materialize(cap('agent'), [file('notes.md', text(head)), ...more], at());

  it('is right when its file and its record agree', () => {
    place();
    expect(verdict()).toMatchObject({ ok: true });
    expect(verdict('acme.other').detail).toContain('names acme.notes, not acme.other');
    fs.appendFileSync(at(), 'x');
    expect(verdict()).toEqual({ ok: false, detail: 'installed file does not match the canonical snapshot' });
    fs.rmSync(sidecarOf(at()));
    expect(verdict()).toEqual({ ok: false, detail: 'management record missing' });
    expect(() => host().remove(at())).toThrow(/has no Synaptome record/);
    fs.rmSync(at());
    expect(verdict()).toEqual({ ok: false, detail: 'notes.md missing after install' });
    host().remove(at());
  });

  it.each([
    ['description: d', /has no name/], ['name: [a, b]\ndescription: d', /has no name/], ['name: " "\ndescription: d', /has no name/],
    ['name: -notes\ndescription: d', /breaks the host's rules/], ['name: "a:b"\ndescription: d', /breaks the host's rules/], [`name: ${'n'.repeat(257)}\ndescription: d`, /breaks the host's rules/],
    ['name: notes', /has no description/], ['name: notes\ndescription: [a, b]', /has no description/], ['name: notes\ndescription: " "', /has no description/],
  ])('is wrong when an agent begins with %j', (head, detail) => {
    place(head);
    expect(verdict()).toEqual({ ok: false, detail: expect.stringMatching(detail) });
  });

  it('is one file: the main one that is named, or the only one', () => {
    const try_ = (files: ReturnType<typeof file>[], more: object = {}) => host().preflight!(cap('agent', 'notes', more), files, at());
    expect(try_([file('a.md', text(GOOD))])).toBeNull();
    expect(try_([file('a.md', text(GOOD)), file('b.md', 'x')])).toMatch(/no single Markdown entry file/);
    expect(try_([file('a.txt', 'x')])).toMatch(/no single Markdown entry file/);
    expect(try_([file('a.md', text(GOOD)), file('b.md', 'x')], { entryFile: 'a.md' })).toMatch(/also contains b\.md/);
    expect(try_([file('a.md', text(GOOD)), file('run.sh', 'x')])).toMatch(/also contains run\.sh/);
    expect(try_([file('a.md', text('description: d'))])).toMatch(/has no name/);
    expect(try_([file('a.md', text('name: [a, b]'))])).toMatch(/has no name/);
    expect(try_([file('a.md', text('name: " "'))])).toMatch(/has no name/);
    expect(host().preflight!(cap('prompt'), [file('a.md', 'x'), file('b.md', 'x')], at('commands'))).toMatch(/a command package has no single/);
  });

  it('is refused when another agent has its name, wherever that one is, and other files do not matter', () => {
    const free = () => host().preflight!(cap('agent'), [file('notes.md', text(GOOD))], at());
    fs.mkdirSync(path.join(dir, 'agents', 'team'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agents', 'team', 'readme.txt'), text(GOOD));
    fs.writeFileSync(at(), text(GOOD));
    expect(free()).toBeNull();
    fs.writeFileSync(path.join(dir, 'agents', 'team', 'other.md'), text(GOOD));
    expect(free()).toMatch(/an agent named "notes" already exists/);
  });

  it('is never written over another file or another record', () => {
    fs.mkdirSync(path.dirname(at()));
    for (const taken of [at(), sidecarOf(at())]) {
      fs.writeFileSync(taken, 'mine');
      expect(() => place()).toThrow(/Refusing to write over existing file/);
      expect(fs.readFileSync(taken, 'utf8')).toBe('mine');
      expect(fileOps.exists(at())).toBe(true);
      fs.rmSync(taken);
    }
    expect(fileOps.exists(at())).toBe(false);
    expect(fileOps.fingerprint(at())).toBeNull();
  });

  it('comes back to a folder that is gone', () => {
    place();
    const before = fileOps.fingerprint(at());
    fileOps.backup(at(), path.join(dir, 'kept'));
    fs.rmSync(path.dirname(at()), { recursive: true });
    fileOps.restore(path.join(dir, 'kept'), at());
    expect(fileOps.fingerprint(at())).toBe(before);
  });
});

describe('a server in a configuration', () => {
  const config = () => path.join(dir, '.mcp.json');
  const at = () => `${config()}#docs`;
  const asked = cap('mcp-server', 'docs');
  const change = (edit: (c: any) => void, where = config()) => { const c = JSON.parse(fs.readFileSync(where, 'utf8')); edit(c); fs.writeFileSync(where, JSON.stringify(c)); };

  it('is right only as it was written, for the one it was written for', () => {
    expect(mcpOps.verify(asked, at()).detail).toMatch(/^no "docs" entry/);
    mcpOps.write(asked, docs, at());
    expect(mcpOps.verify(asked, at()).ok).toBe(true);
    expect(mcpOps.verify(cap('mcp-server', 'other'), at()).detail).toContain('names another capability');
    change((c) => (c.mcpServers.docs.url = 'https://other.example.com/mcp'));
    expect(mcpOps.verify(asked, at()).detail).toBe('entry differs from what Synaptome wrote');
    fs.rmSync(sidecarOf(config()));
    expect(mcpOps.verify(asked, at()).detail).toContain('management record missing');
    expect(() => mcpOps.remove(at(), true)).toThrow(/Synaptome did not add it/);
    mcpOps.remove(at(), false);
    expect(mcpOps.exists(at())).toBe(false);
  });

  it('is never written over an entry or a record, and each of them counts as being there', () => {
    fs.writeFileSync(config(), '{"mcpServers":{"docs":{"command":"mine"}}}');
    expect(mcpOps.exists(at())).toBe(true);
    expect(() => mcpOps.write(asked, docs, at())).toThrow(/Refusing to replace the existing "docs" entry/);
    fs.rmSync(config());
    mcpOps.write(asked, docs, at());
    fs.writeFileSync(config(), '{"mcpServers":{}}');
    expect(mcpOps.exists(at())).toBe(true);
    expect(() => mcpOps.write(asked, docs, at())).toThrow(/A record for "docs" already exists/);
    expect(mcpOps.fingerprint(`${config()}#none`)).toBeNull();
  });

  it('keeps the same mark when only the order inside changed', () => {
    mcpOps.write(asked, docs, at());
    const before = mcpOps.fingerprint(at());
    change((c) => (c.mcpServers.docs = Object.fromEntries(Object.entries(c.mcpServers.docs).reverse())));
    expect(mcpOps.fingerprint(at())).toBe(before);
    change((c) => (c.mcpServers.docs.args = ['a', 'b']));
    const listed = mcpOps.fingerprint(at());
    change((c) => (c.mcpServers.docs.args = ['b', 'a']));
    expect(mcpOps.fingerprint(at())).not.toBe(listed);
  });

  it.each([['a list', []], ['nothing', null], ['a text', 'x'], ['no entries', {}], ['entries as a list', { entries: [] }], ['entries as a text', { entries: 'x' }]])('stops when its record holds %s', (_, record) => {
    fs.writeFileSync(sidecarOf(config()), JSON.stringify(record));
    expect(() => mcpOps.write(asked, docs, at())).toThrow(/it is damaged\. Nothing was changed/);
    expect(fs.existsSync(config())).toBe(false);
  });

  it('is checked before anything is written', () => {
    const look = (files = docs) => host().preflight!(asked, files, at());
    expect(look()).toBeNull();
    expect(look([])).toBe('MCP package has no server.json record');
    fs.writeFileSync(config(), '{ broken');
    expect(look()).toBeTruthy();
  });

  it.each(['write', 'remove', 'restore'])('%s keeps what a person saved after the file was read', (step) => {
    const real = fs.readFileSync;
    const back = path.join(dir, 'kept');
    const work = { write: () => mcpOps.write(asked, docs, at()), remove: () => mcpOps.remove(at(), true), restore: () => mcpOps.restore(back, at()) }[step]!;
    fs.writeFileSync(config(), '{}\n');
    mcpOps.backup(at(), back);
    if (step !== 'write') mcpOps.write(asked, docs, at());
    let reads = 0;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((where: fs.PathOrFileDescriptor, ...rest: [any?]) => {
      const found = real(where, ...rest);
      if (where === config() && ++reads === 1) fs.writeFileSync(config(), '{"mine": "kept"}\n');
      return found;
    }) as typeof fs.readFileSync);
    try {
      expect(work).toThrow(/changed while it was being updated/);
    } finally {
      spy.mockRestore();
    }
    mcpOps.discard(at());
    expect(JSON.parse(fs.readFileSync(config(), 'utf8'))).toEqual({ mine: 'kept' });
    expect(fs.existsSync(sidecarOf(config()))).toBe(false);
  });

  it.each(['write', 'remove', 'restore'])('%s can be done again after a disk refused at any moment', (step) => {
    const own = '{ "mine": "kept" }\n';
    const back = path.join(dir, 'kept');
    let failures = 0;
    for (let n = 1; ; n++) {
      fs.writeFileSync(config(), own);
      fs.rmSync(sidecarOf(config()), { force: true });
      mcpOps.backup(at(), back);
      if (step !== 'write') mcpOps.write(asked, docs, at());
      const work = { write: () => mcpOps.write(asked, docs, at()), remove: () => mcpOps.remove(at(), true), restore: () => mcpOps.restore(back, at()) }[step]!;
      let calls = 0;
      const spies = (['writeFileSync', 'renameSync', 'mkdirSync', 'rmSync'] as const).map((name) => {
        const real = fs[name] as (...a: any[]) => unknown;
        return vi.spyOn(fs, name).mockImplementation(((...a: any[]) => {
          if (++calls === n) throw Object.assign(new Error('EIO: the disk refused'), { code: 'EIO' });
          return real(...a);
        }) as never);
      });
      let failed: unknown = null;
      try {
        work();
      } catch (e) {
        failed = e;
      } finally {
        for (const s of spies) s.mockRestore();
      }
      if (failed) {
        failures++;
        if (step === 'write') mcpOps.discard(at());
        work();
      }
      if (step === 'write') {
        expect(mcpOps.verify(asked, at()).ok, `call ${n}`).toBe(true);
        mcpOps.remove(at(), true);
      }
      expect(fs.readFileSync(config(), 'utf8'), `call ${n}: ${failed}`).toBe(own);
      expect(fs.existsSync(sidecarOf(config())), `call ${n}: ${failed}`).toBe(false);
      expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), `call ${n}`).toEqual([]);
      if (calls < n) break;
    }
    expect(failures).toBeGreaterThan(0);
  });

  it('comes back to a folder that is gone', () => {
    const deep = path.join(dir, 'project', '.mcp.json');
    fs.mkdirSync(path.dirname(deep));
    mcpOps.write(asked, docs, `${deep}#docs`);
    const before = mcpOps.fingerprint(`${deep}#docs`);
    mcpOps.backup(`${deep}#docs`, path.join(dir, 'kept'));
    fs.rmSync(path.dirname(deep), { recursive: true });
    mcpOps.restore(path.join(dir, 'kept'), `${deep}#docs`);
    expect(mcpOps.fingerprint(`${deep}#docs`)).toBe(before);
  });

  it('leaves no file behind when there was none before it, and keeps one that has more in it', () => {
    const back = path.join(dir, 'kept');
    mcpOps.backup(at(), back);
    mcpOps.write(asked, docs, at());
    mcpOps.restore(back, at());
    expect(fs.existsSync(config())).toBe(false);
    mcpOps.write(asked, docs, at());
    change((c) => (c.mcpServers.mine = { command: 'x' }));
    mcpOps.restore(back, at());
    expect(JSON.parse(fs.readFileSync(config(), 'utf8'))).toEqual({ mcpServers: { mine: { command: 'x' } } });
  });

  it.each([
    ['the answer yes', [{ type: 'positional', value: '-y' }], true], ['a long yes', [{ type: 'positional', value: '--yes' }], true],
    ['a named yes', [{ type: 'named', name: '--registry', value: '-y' }], false], ['another word', [{ type: 'positional', value: '--ignore-scripts=false' }], false],
  ])('is started with no flag of its own but %s', (_, runtimeArguments, fine) => {
    const made = () => mcpEntryFor(server({ packages: [{ registryType: 'npm', identifier: 'docs-server', version: '1.2.3', runtimeArguments }] }));
    if (fine) expect(made).not.toThrow();
    else expect(made).toThrow(/needs arguments Synaptome cannot fill in safely/);
  });

  it('is only taken from an address that is safe or a package that can be started', () => {
    expect(() => mcpEntryFor(server({ remotes: [{ type: 'http', url: 'http://docs.example.com/mcp' }] }))).toThrow(/neither an https endpoint/);
    expect(() => mcpEntryFor(server({ remotes: [{ type: 'other', url: 'https://docs.example.com/mcp' }] }))).toThrow(/neither an https endpoint/);
    expect(() => mcpEntryFor(server({ packages: [{ registryType: 'oci', identifier: 'x', version: '1.0.0' }] }))).toThrow(/neither an https endpoint/);
    expect(() => mcpEntryFor(server({ packages: [{ registryType: 'npm', identifier: 'x' }] }))).toThrow('has no pinned version (none)');
    const needs = mcpEntryFor(server({ remotes: [{ type: 'http', url: 'https://docs.example.com/mcp', headers: [{ name: 'X-Key', isRequired: true }, { name: 'X-Extra' }] }] })).needs;
    expect(needs).toEqual(['SYNAPTOME_MCP_ACME_DOCS_X_KEY']);
    expect(() => shapeFor({ format: 'json', key: ['a'] } as any)({ entry: { type: 'http', url: 'https://docs.example.com/mcp' }, needs: [] }, 'docs')).toThrow('this host has no remote MCP servers');
  });
});

describe('a host that is described by its manifest', () => {
  it('names a place only for what it takes', () => {
    const h = manifest((m) => { m.agents = undefined; m.mcp = undefined; });
    expect(h.supportedKinds).toEqual(['skill']);
    for (const kind of ['agent', 'subagent', 'mcp-server', 'hook']) expect(() => h.targetFor(cap(kind), 'sandbox', dir), kind).toThrow(`cannot place a ${kind}`);
    const none = manifest((m) => { m.skills = undefined; });
    expect(() => none.targetFor(cap('skill'), 'sandbox', dir)).toThrow('cannot place a skill');
  });

  it('puts both kinds of agents into one folder, and a server into the named project', () => {
    const h = manifest((m) => { m.agents = { user: { format: 'markdown', dir: '~/a' } }; });
    for (const kind of ['agent', 'subagent']) expect(h.targetFor(cap(kind), 'sandbox', dir)).toBe(path.join(dir, 'gemini-cli', 'agents', 'notes.md'));
    const local = manifest((m) => { m.mcp.project = m.mcp.project ?? { ...m.mcp.user, file: '.x.json' }; });
    expect(() => local.targetFor(cap('mcp-server'), 'real', dir)).toThrow('name it with --project');
    expect(local.targetFor(cap('mcp-server'), 'sandbox', dir)).toMatch(/#notes$/);
  });

  it('is offered only while it exists and takes something', () => {
    const { hosts } = loadHosts();
    const usable = hosts.filter((m) => m.lifecycle !== 'discontinued' && (m.skills || m.mcp)).map((m) => m.id);
    expect(buildAdapterRegistry({ claudeRoot: dir }).list().map((a) => a.id).sort()).toEqual([...new Set(['claude-code', ...usable])].sort());
    expect(unsupportedHosts().map((h) => h.id).sort()).toEqual(hosts.filter((m) => !usable.includes(m.id)).map((m) => m.id).sort());
    expect(() => buildAdapterRegistry({ claudeRoot: dir }).get('no-such')).toThrow('Unknown host "no-such". Known: claude-code');
  });
});

it('a skill is not placed twice for a host that reads more than one folder', () => {
  const [own, other] = [path.join(dir, 'own'), path.join(dir, 'other')];
  const reads = manifest((m) => { m.skills.user = { dir: '{home}/own', alsoReads: ['{home}/other'] }; });
  const look = (target: string) => reads.preflight!(cap('skill'), [file('SKILL.md', text(GOOD))], target);
  fs.mkdirSync(path.join(other, 'notes'), { recursive: true });
  expect(look(path.join(own, 'notes'))).toBeNull();
  fs.writeFileSync(path.join(other, 'notes', 'SKILL.md'), text(GOOD));
  expect(look(path.join(own, 'notes'))).toMatch(/already has a skill "notes"/);
  expect(look(path.join(other, 'notes'))).toBeNull();
  expect(look(path.join(dir, 'trial', 'notes'))).toBeNull();
  expect(look(path.join(own, 'free'))).toBeNull();
});
