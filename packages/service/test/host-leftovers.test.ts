import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { view } from '../../../apps/terminal-workbench/src/views/hosts';
import { createApi } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
let api: ReturnType<typeof createApi>;
beforeEach(() => {
  sys = tempSystem();
  api = createApi(sys, { origin: 'tui' });
});
afterEach(() => sys.dispose());

it('does not call a host connected when only what the owner changed is left of it', async () => {
  const project = path.join(sys.home, 'project');
  fs.mkdirSync(project);
  const target = { host: 'claude-code', scope: 'project', project };
  const plan: any = await api.call('hosts.plan', target);
  await api.call('hosts.connect', { ...target, expect: plan.fingerprint });
  const host = async () => ((await api.call('hosts.list')) as any).hosts.find((h: any) => h.id === 'claude-code');
  const [c] = (await host()).connections;
  const file = c.parts.find((p: any) => p.file.endsWith('.mcp.json')).file;
  const mine = JSON.parse(fs.readFileSync(file, 'utf8'));
  mine.mcpServers.synaptome.env = { MINE: '1' };
  fs.writeFileSync(file, JSON.stringify(mine));
  const r: any = await api.call('hosts.disconnect', { id: c.id });
  expect(r.kept).toHaveLength(1);

  expect(await host()).toMatchObject({ connections: [], leftovers: [{ id: c.id, parts: [{ file, state: 'changed' }] }] });
  const h = await host();
  const said = JSON.stringify(await view.inspect!(api as any, { id: 'x', raw: h } as any));
  expect(said).toContain('Still there after disconnecting');
  expect(said).not.toContain('Connected in');

  fs.rmSync(file);
  expect(await host()).toMatchObject({ connections: [], leftovers: [] });
});
