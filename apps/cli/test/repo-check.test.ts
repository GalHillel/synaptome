import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { checkRepository } from '../../../scripts/repo-check';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function repo(files: Record<string, string | Buffer>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-repo-'));
  dirs.push(dir);
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), c);
  }
  return dir;
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]);

it('accepts placeholders, resolving links, links in code and images in asset folders', () => {
  expect(checkRepository(repo({ 'README.md': 'See [guide](docs/G.md#x), [dir](docs), `[no](nope.md)`\n\n```\n[no](nope.md)\n```\nC:\\Users\\you\\x /home/user/y\n', 'docs/G.md': '[up](../README.md)', 'docs/media/a.png': PNG, 'node_modules/x/y.md': '[b](c.md)' }), ['realperson'])).toEqual([]);
});

it('reports secrets, personal paths and identifiers, broken links and stray binaries', () => {
  const found = checkRepository(repo({ 'a.md': '[x](missing.md) <img src="gone.png"> [y](100%.md)', 'b.ts': `const k = "${'ghp_'}${'a'.repeat(36)}"`, 'c.txt': 'C:\\Users\\janedoe\\notes', 'd.txt': 'written by RealPerson', 'e.bin': PNG }), ['realperson']);
  expect(found).toEqual(['a.md: broken link to missing.md', 'a.md: broken link to gone.png', 'a.md: broken link to 100%.md', 'b.ts: secret-like string', 'c.txt: home path of an account ("janedoe")', 'd.txt: contains a personal identifier', 'e.bin: binary file outside branding/, docs/media/']);
});
