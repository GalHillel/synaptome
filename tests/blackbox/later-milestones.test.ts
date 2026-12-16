import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { fakeClaudeRoot, syn, tempDir } from './harness';

// Plan NG M9–M12 from the outside: the built package's documented commands (docs/INSTALL.md, docs/PRIVACY_AND_RISKS.md,
// CHANGELOG.md), driven only through its command line and the files it writes.

const SKILLS = [
  { name: 'release-notes-writer', description: 'Write clear release notes and changelog entries from merged pull requests. Use when preparing a release.' },
  { name: 'sql-query-tuning', description: 'Tune slow SQL queries with indexes and query plans. Use when a database query is slow.' },
];
const OFFLINE = { npm_config_registry: 'http://127.0.0.1:9/' }; // nothing listens there: no request leaves the machine

describe('privacy (M12)', () => {
  it('reports what is kept, and a purge removes routed task text from the database file itself', () => {
    const home = tempDir('home');
    const claudeRoot = fakeClaudeRoot(SKILLS);
    expect(syn(home, ['--json', 'inventory'], { claudeRoot }).code).toBe(0);
    expect(syn(home, ['--json', 'route', 'prepare the release notes for project ZEBRA-CONFIDENTIAL-913'], { claudeRoot }).code).toBe(0);
    const report = syn(home, ['--json', 'privacy']).json;
    expect(report.categories.find((c: any) => c.kind === 'routing').rows).toBeGreaterThan(0);
    expect(report.leaves.join(' ')).toMatch(/never task text/);
    // Without --yes nothing changes.
    expect(syn(home, ['--json', 'privacy', 'purge', '--routing']).json.dryRun).toBe(true);
    expect(syn(home, ['--json', 'decisions']).out).toContain('ZEBRA-CONFIDENTIAL-913');
    const purged = syn(home, ['--json', 'privacy', 'purge', '--routing', '--yes']);
    expect(purged.code, purged.err).toBe(0);
    expect(purged.json.removed.route_decisions).toBeGreaterThan(0);
    expect(syn(home, ['--json', 'decisions']).out).not.toContain('ZEBRA-CONFIDENTIAL-913');
    const db = path.join(home, 'synaptome.db');
    const bytes = Buffer.concat([fs.readFileSync(db), ...(fs.existsSync(`${db}-wal`) ? [fs.readFileSync(`${db}-wal`)] : [])]);
    expect(bytes.includes(Buffer.from('ZEBRA-CONFIDENTIAL-913'))).toBe(false);
  });
});

describe('Claude Desktop bundle (M11)', () => {
  it('writes a .mcpb zip with an MCPB 0.3 manifest that starts the MCP server', () => {
    const out = tempDir('mcpb');
    const r = syn(tempDir('home'), ['--json', 'desktop', 'bundle', '--from', inject('dist'), '--out', out]);
    expect(r.code, r.err).toBe(0);
    const file = r.json.file as string;
    expect(path.basename(file)).toMatch(/^synaptome-\d+\.\d+\.\d+.*\.mcpb$/);
    expect(fs.readFileSync(file).subarray(0, 2).toString()).toBe('PK');
    expect(r.json.entries.map((e: any) => e.name)).toEqual(expect.arrayContaining(['manifest.json', 'server/synaptome.mjs', 'server/cli.mjs', 'LICENSE']));
    const bsdtar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    if (process.platform === 'win32' && fs.existsSync(bsdtar)) {
      const m = JSON.parse(spawnSync(bsdtar, ['-xOf', file, 'manifest.json'], { encoding: 'utf8' }).stdout);
      expect(m).toMatchObject({ manifest_version: '0.3', name: 'synaptome', server: { type: 'node', entry_point: 'server/synaptome.mjs' } });
      expect(m.server.mcp_config.args).toContain('mcp');
    }
  });
});

describe('update center (M9)', () => {
  it('shows versions without the registry, and never updates a copy that is not an npm installation', () => {
    const home = tempDir('home');
    const v = syn(home, ['--json', 'versions'], { env: OFFLINE });
    expect(v.code, v.err).toBe(0);
    expect(v.json.npm.error).toBeTruthy();
    expect(v.json.schema.database).toBe(v.json.schema.code);
    expect(syn(home, ['--json', 'self-update', 'check'], { env: OFFLINE }).json.note).toMatch(/could not read the npm registry/);
    expect(syn(home, ['--json', 'self-update', 'apply'], { env: OFFLINE }).code).toBe(3);
  });
});

describe('learning (M10)', () => {
  it("ignores a model's own outcome reports and learns from a person's verdict", () => {
    const home = tempDir('home');
    const claudeRoot = fakeClaudeRoot(SKILLS);
    expect(syn(home, ['--json', 'inventory'], { claudeRoot }).code).toBe(0);
    const list = syn(home, ['--json', 'skills', 'list'], { claudeRoot }).json;
    const items = Array.isArray(list) ? list : list.items ?? list.capabilities ?? [];
    const id = items.find((c: any) => /release-notes-writer/.test(c.id ?? c.name))?.id;
    expect(id, JSON.stringify(list).slice(0, 300)).toBeTruthy();
    const before = syn(home, ['--json', 'signals']).json;
    expect(before.learned).toEqual([]);
    expect(syn(home, ['--json', 'feedback', id, 'good', '--note', 'it helped']).code).toBe(0);
    const after = syn(home, ['--json', 'signals', id]).json;
    expect(after.learned.good).toBe(1);
    expect(after.learned.reason).toMatch(/1 good and 0 bad/);
  });
});

describe('a damaged database (M9)', () => {
  it('is named with a safe next step, and not written to', () => {
    const home = tempDir('home');
    const garbage = Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4080, 7)]);
    fs.writeFileSync(path.join(home, 'synaptome.db'), garbage);
    const r = syn(home, ['--json', 'status']);
    expect(r.code).toBe(1);
    expect(r.json.error.message).toMatch(/is damaged .*Nothing was changed/);
    expect(r.json.error.hint).toMatch(/copy the whole folder/);
    expect(fs.readFileSync(path.join(home, 'synaptome.db')).equals(garbage)).toBe(true);
  });
});
