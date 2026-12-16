import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { appContainerCopies } from '../src/index';

// Windows packaged apps (MSIX: the Claude desktop app) keep their own copy of files their processes write under
// AppData (Packages\<package>\LocalCache\Local\…). Found on a real machine (2026-11-18): the package's copy of the
// home's main database file shadowed the real one, and SQLite paired it with the real write-ahead log ("malformed").
const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function layout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-virt-'));
  made.push(root);
  const local = path.join(root, 'AppData', 'Local');
  const home = path.join(local, 'synaptome');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(local, 'Packages', 'Other.App_abcdefghijklm'), { recursive: true });
  return { root, local, home, appData: path.join(root, 'AppData', 'Roaming') };
}

describe('home seen through a packaged app (MSIX virtualization)', () => {
  it('finds nothing when no package keeps a copy', () => {
    const { local, home, appData } = layout();
    expect(appContainerCopies(home, { platform: 'win32', localAppData: local, appData })).toEqual({ redirected: false, copies: [] });
  });

  it("names the package that keeps its own copy of the home, and tells when this process's writes land there", () => {
    const { local, home, appData } = layout();
    const shadow = path.join(local, 'Packages', 'Claude_a1b2c3d4e5f6g', 'LocalCache', 'Local', 'synaptome');
    fs.mkdirSync(shadow, { recursive: true });
    fs.writeFileSync(path.join(shadow, 'synaptome.db'), '');
    expect(appContainerCopies(home, { platform: 'win32', localAppData: local, appData })).toEqual({ redirected: false, copies: [{ package: 'Claude', path: shadow }] });
    // A probe written "in the home" by a redirected process appears in the package's copy.
    fs.writeFileSync(path.join(shadow, '.write-probe-1'), 'x');
    expect(appContainerCopies(home, { platform: 'win32', localAppData: local, appData, probe: '.write-probe-1' }).redirected).toBe(true);
  });

  it('ignores homes outside AppData, other platforms, and a home that already is a package folder', () => {
    const { root, local, appData } = layout();
    fs.mkdirSync(path.join(local, 'Packages', 'Claude_a1b2c3d4e5f6g', 'LocalCache', 'Local', 'synaptome'), { recursive: true });
    expect(appContainerCopies(path.join(root, 'profile', '.synaptome'), { platform: 'win32', localAppData: local, appData }).copies).toEqual([]);
    expect(appContainerCopies(path.join(local, 'synaptome'), { platform: 'linux', localAppData: local, appData }).copies).toEqual([]);
    expect(appContainerCopies(path.join(local, 'Packages', 'Claude_a1b2c3d4e5f6g', 'LocalCache', 'Local', 'synaptome'), { platform: 'win32', localAppData: local, appData }).copies).toEqual([]);
  });
});
