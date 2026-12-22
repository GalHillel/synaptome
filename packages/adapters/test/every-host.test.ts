import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { CapabilityRecord } from '@synaptome/core';
import { hostEnv, loadHosts } from '@synaptome/hosts';
import { manifestAdapter } from '../src/index';

/* One skill, one local and one remote MCP server go into every host through its manifest, next to what a person has. */
const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));
const cap = (kind: string, name = 'release-notes') => ({ id: `acme.${name}`, name, kind, provenance: { url: 'https://example.com' }, commit: null, license: { spdx: 'MIT' }, entryFile: 'SKILL.md' }) as unknown as CapabilityRecord;
const file = (p: string, content: string) => ({ path: p, content, size: content.length });
const SKILL = [file('SKILL.md', '---\nname: release-notes\ndescription: Write notes\n---\nbody')];
const LOCAL = [file('server.json', JSON.stringify({ name: 'acme/weather', packages: [{ registryType: 'npm', identifier: '@acme/weather', version: '1.2.3', environmentVariables: [{ name: 'WEATHER_KEY', isRequired: true }] }] }))];
const REMOTE = [file('server.json', JSON.stringify({ name: 'acme/docs', remotes: [{ type: 'streamable-http', url: 'https://docs.example.com/mcp' }] }))];

describe.each(loadHosts().hosts.filter((m) => m.lifecycle !== 'discontinued' && (m.skills || m.mcp)).map((m) => [m.id, m] as const))('%s', (id, m) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-adapter-'));
  roots.push(root);
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const a = manifestAdapter(m, [], { allowUnproven: true, projectRoot: project, env: hostEnv(project, { SYNAPTOME_HOST_HOME: path.join(root, 'person') }) });

  it.runIf(m.skills)('places, verifies, restores and removes a skill in its own folder', () => {
    for (const scope of ['sandbox', 'real'] as const) {
      const t = a.targetFor(cap('skill'), scope, path.join(root, 'staged'));
      expect(t.startsWith(root)).toBe(true);
      a.materialize(cap('skill'), SKILL, t);
      expect(a.verify(cap('skill'), t)).toMatchObject({ ok: true });
      a.ops.backup(t, path.join(root, `backup-${scope}`));
      a.remove(t);
      expect(fs.existsSync(t)).toBe(false);
      a.ops.restore(path.join(root, `backup-${scope}`), t);
      expect(a.verify(cap('skill'), t).ok).toBe(true);
      a.remove(t);
    }
  });

  it.runIf(m.mcp)('writes MCP servers in its own shape, never a secret, and gives the file back', () => {
    const place = (m.mcp!.project ?? m.mcp!.user)!;
    for (const [name, files] of [['weather', LOCAL], ['docs', REMOTE]] as const) {
      const c = cap('mcp-server', name);
      const t = a.targetFor(c, 'real', path.join(root, 'staged'));
      if (name === 'weather' && !place.envRef) {
        expect(a.preflight!(c, files, t)).toMatch(/does not write secrets/);
        continue;
      }
      if (name === 'docs' && !place.remote) continue;
      expect(a.preflight!(c, files, t)).toBeNull();
      const cfg = t.slice(0, t.lastIndexOf('#'));
      a.materialize(c, files, t);
      const text = fs.readFileSync(cfg, 'utf8');
      expect(text).toContain(name === 'weather' ? '@acme/weather@1.2.3' : 'https://docs.example.com/mcp');
      if (name === 'weather') expect(text).toContain(place.envRef!.replace('NAME', 'WEATHER_KEY'));
      expect(a.verify(c, t)).toMatchObject({ ok: true });
      const print = a.ops.fingerprint(t);
      a.ops.backup(t, path.join(root, `b-${name}`));
      a.remove(t);
      expect(fs.existsSync(cfg)).toBe(false);
      a.ops.restore(path.join(root, `b-${name}`), t);
      expect(a.ops.fingerprint(t)).toBe(print);
      a.remove(t);
    }
  });
});
