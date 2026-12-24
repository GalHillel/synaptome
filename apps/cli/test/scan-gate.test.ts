import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { buildRecord, fullScan } from '../../../scripts/v2-gate/scan.mjs';

const files = [{ file: 'a.ts', package: 'a', sha256: 'f1', functions: [{ function: 'open', sha256: 'n1' }] }];
const entry = { does: 'opens the file of a person', breaks: 'nothing opens', callers: 'main', tests: 'a.test.ts', result: 'ok' };
const register = { entries: [{ ...entry, file: 'a.ts', sha256: 'f1', does: 'holds what opens files' }, { ...entry, file: 'a.ts', function: 'open', sha256: 'n1' }], findings: [{ id: 'A-1', status: 'fixed', test: 'a.test.ts', summary: 's' }] };
const record = { commit: 'c1', sourceDirty: false, missingModels: [] };
const revision = { commit: 'c1', dirty: false };

it('passes when everything is reviewed, nothing is open, and the package was built from this source', () => {
  expect(fullScan(record, revision, files, register)).toEqual({ ok: true, detail: '1 files, 1 functions, 1 findings, none open' });
});

it.each([
  ['a package without a record', null, revision, 'the package does not say what it was built from'],
  ['unsaved changes in the package', { ...record, sourceDirty: true }, revision, 'the package was built from unsaved changes'],
  ['another source', { ...record, commit: 'c0' }, revision, 'the scanned source is not the one the package was built from'],
  ['a source that changed since', record, { commit: 'c1', dirty: true }, 'the scanned source is not the one the package was built from'],
  ['a source without a commit', { ...record, commit: null }, { commit: null, dirty: false }, 'the scanned source is not the one the package was built from'],
  ['a package without models', { ...record, missingModels: ['encoder'] }, revision, 'the package has no language models'],
  ['a package that does not speak of its models', { commit: 'c1', sourceDirty: false }, revision, 'the package has no language models'],
])('refuses %s', (_, built, now, detail) => {
  expect(fullScan(built, now, files, register)).toEqual({ ok: false, detail });
});

it('refuses open findings, also those that wait for the new screen, and what nobody reviewed', () => {
  const more = [{ id: 'A-2', status: 'open', summary: 'a fault' }, { id: 'UI-1', status: 'screen-requirement', summary: 's' }];
  expect(fullScan(record, revision, files, { entries: [register.entries[0]], findings: more }).detail.split('\n')).toEqual(['A-2: open: a fault', 'a.ts > open: not reviewed', '1 findings still wait for the new screen: UI-1']);
  expect(fullScan(record, revision, files, { entries: [], findings: Array.from({ length: 30 }, (_, i) => ({ id: `B-${i}`, status: 'open', summary: 's' })) }).detail).toContain('and 22 more problems in the register');
});

it('reads the record out of a package, and nothing out of another file', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-gate-'));
  try {
    fs.mkdirSync(path.join(folder, 'package'));
    fs.writeFileSync(path.join(folder, 'package', 'build-info.json'), JSON.stringify(record));
    expect(spawnSync('tar', ['-czf', 'x.tgz', 'package'], { cwd: folder }).status).toBe(0);
    expect(buildRecord(path.join(folder, 'x.tgz'))).toEqual(record);
    expect(buildRecord(path.join(folder, 'package', 'build-info.json'))).toBeNull();
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
