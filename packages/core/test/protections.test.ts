import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type SpoolRecord, appendSpool, clipToTokens, collectHostEvents, estimateTokens, exportPostMigrationDelta, isInside, listCapabilities, loadedForDecision, migrateHome, openSystem, tempSystem, upsertCapability } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => { sys = tempSystem(); });
afterEach(() => sys.dispose());
const spool = (minute: number, r: Partial<SpoolRecord>) => appendSpool(sys.home, { ts: `2026-12-01T10:${String(minute).padStart(2, '0')}:00.000Z`, host: 'claude-code', sid: 's1', ...r } as SpoolRecord);

it('a skill of the host with a dangerous audit is never offered', () => {
  for (const tier of ['A', 'C']) upsertCapability(sys, { id: `local.${tier}`, name: `skill-${tier}`, description: 'x', kind: 'skill', domain: 'docs', tags: [], entryFile: 'SKILL.md', security: { tier } } as any, { status: 'registered', origin: 'host-inventory', contentHash: tier });
  expect(listCapabilities(sys, { offerable: true }).items.map((c) => c.id)).toEqual(['local.A']);
});

describe('events of a session', () => {
  it('an older event that is read later does not move the session back', () => {
    spool(30, { ev: 'prompt' });
    collectHostEvents(sys);
    spool(5, { ev: 'tool', tool: 'Bash' });
    collectHostEvents(sys);
    expect(sys.db.get<any>("SELECT last_seen_at FROM host_sessions WHERE id='s1'").last_seen_at).toBe('2026-12-01T10:30:00.000Z');
  });

  it('a skill that was loaded after the next message does not belong to the earlier decision', () => {
    upsertCapability(sys, { id: 'c.sql', name: 'sql', description: 'x', kind: 'skill', domain: 'docs', tags: [], entryFile: 'SKILL.md', security: { tier: 'A' } } as any, { status: 'approved', contentHash: 'h' });
    for (const n of [1, 2, 3]) spool(n * 10, { ev: 'prompt', decision: n, offered: ['c.sql'] });
    spool(25, { ev: 'tool', tool: 'mcp__synaptome__get_capability', subject: 'c.sql' });
    expect(loadedForDecision(sys, 1).capabilityIds).toEqual([]);
    expect(loadedForDecision(sys, 2).capabilityIds).toEqual(['c.sql']);
  });
});

it.runIf(process.platform === 'win32')('a folder on another drive is not inside', () => {
  expect(isInside('D:\\other\\x', 'C:\\Users\\me\\.claude')).toBe(false);
  expect(isInside('C:\\Users\\me\\.claude\\skills', 'C:\\Users\\me\\.claude')).toBe(true);
});

it('waits for other programs as long as before after it could not have the database alone', () => {
  const other = openSystem(sys.home);
  other.db.raw.exec('BEGIN IMMEDIATE');
  expect(sys.db.seize()).toBe(false);
  other.db.raw.exec('ROLLBACK');
  other.close();
  expect(sys.db.get<{ timeout: number }>('PRAGMA busy_timeout')!.timeout).toBe(5000);
});

it('a clipped text with its mark stays within the limit', () => {
  for (const text of ['a'.repeat(100), 'one two three '.repeat(30), 'שלום עולם '.repeat(30), '東京都'.repeat(40)]) {
    for (let max = 2; max < 25; max++) expect(estimateTokens(clipToTokens(text, max)), `${text.slice(0, 5)} in ${max}`).toBeLessThanOrEqual(max);
  }
});

it('a file that is not text is kept byte for byte in the export after a migration', async () => {
  const root = fs.mkdtempSync(path.join(path.dirname(sys.home), 'synaptome-export-'));
  try {
    const [from, to] = ['from', 'to'].map((n) => path.join(root, n));
    openSystem(from).close();
    await migrateHome({ from, to });
    const bytes = Buffer.from([0x89, 0x50, 0xff, 0xfe, 0x41, 0x0a]);
    const file = path.join(to, 'capabilities', 'acme.icon', 'icon.bin');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    const entry = JSON.parse(fs.readFileSync(exportPostMigrationDelta(to).file, 'utf8')).files.find((x: any) => x.path.endsWith('icon.bin'));
    expect(Buffer.from(entry.base64 ?? entry.text, entry.base64 ? 'base64' : 'utf8').equals(bytes)).toBe(true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
