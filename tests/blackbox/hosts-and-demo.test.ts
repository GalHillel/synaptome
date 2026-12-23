import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { read, syn, tempDir } from './harness';

it('synaptome demo: every step passes, nothing is left behind, and stand-ins are named', { timeout: 90_000 }, () => {
  const root = tempDir('demo');
  const dir = path.join(root, 'demo');
  const r = syn(path.join(root, 'unused-home'), ['--json', 'demo', '--dir', dir]);
  const out = r.json;
  expect(out.steps.filter((s: any) => !s.ok)).toEqual([]);
  expect(out.steps).toHaveLength(9);
  expect(out.steps.filter((s: any) => s.standIn).length).toBeGreaterThanOrEqual(4);
  expect(JSON.stringify(out.steps)).toContain('https://github.com/GalHillel/synaptome/tree/main/docs/evidence');
  expect(fs.existsSync(dir)).toBe(false);
  expect(fs.existsSync(path.join(root, 'unused-home', 'synaptome.db'))).toBe(false);
});

it('hosts: a script must confirm, sees the exact change first, and gets the folder back as it was', { timeout: 90_000 }, () => {
  const root = tempDir('hosts');
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const mine = '{\n  // mine\n  "theme": "x"\n}\n';
  fs.writeFileSync(path.join(project, 'opencode.jsonc'), mine);
  const env = { SYNAPTOME_HOST_HOME: path.join(root, 'person') };
  const refused = syn(home, ['--json', 'hosts', 'connect', 'opencode', '--project', project], { env });
  expect(refused.code).toBe(3);
  expect(refused.json.error.data.reason).toBe('needs-confirmation');
  expect(read(path.join(project, 'opencode.jsonc'))).toBe(mine);
  expect(syn(home, ['--json', 'hosts', 'connect', 'opencode', '--project', project, '--yes'], { env }).code).toBe(0);
  expect(read(path.join(project, 'opencode.jsonc'))).toContain('// mine');
  expect(syn(home, ['--json', 'hosts', 'status'], { env }).code).toBe(0);
  const user = syn(home, ['--json', 'hosts', 'connect', 'codex', '--user', '--yes'], { env });
  expect(user.json.error.data.reason).toBe('needs-fingerprint');
  expect(syn(home, ['hosts', 'disconnect', '--all'], { env }).code).toBe(0);
  expect(fs.readdirSync(project)).toEqual(['opencode.jsonc']);
  expect(read(path.join(project, 'opencode.jsonc'))).toBe(mine);
});
