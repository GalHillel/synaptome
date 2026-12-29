import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { createMcpHandler, offeredSkills } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeEach(() => void (sys = tempSystem()));
afterEach(() => sys.dispose());

const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
const ask = (method: string, params: object = {}) => createMcpHandler(sys)({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: META } }) as any;
function skill(name: string, content = `---\nname: ${name}\ndescription: helps with ${name}\n---\nbody`) {
  const snap = writeSnapshot(sys, `b.${name}`, [{ path: 'SKILL.md', content, size: content.length }]);
  upsertCapability(sys, { id: `b.${name}`, name, description: `helps with ${name}`, kind: 'skill', entryFile: 'SKILL.md' }, { status: 'approved', ...snap });
}
const offered = () => ask('skills/list').result?.skills.map((s: any) => s.frontmatter.name);

it('one skill whose stored copy is gone does not take the others away', () => {
  for (const name of ['kept', 'emptied', 'removed']) skill(name);
  const stored = (name: string) => sys.db.get<{ p: string }>('SELECT snapshot_path p FROM capabilities WHERE id=?', `b.${name}`)!.p;
  fs.rmSync(path.join(stored('emptied'), 'SKILL.md'));
  fs.rmSync(stored('removed'), { recursive: true });
  expect(offered()).toEqual(['kept']);
  for (const method of ['skills/get', 'resources/read']) expect(ask(method, { uri: 'skill://b-removed/removed/SKILL.md' }).error?.code, method).toBe(-32602);
});

it('one skill with an unreadable head does not take the others away', () => {
  skill('kept');
  skill('odd', '---\nname: odd\ndescription: [never closed\n---\nbody');
  skill('headless', 'no head at all');
  expect(offered()).toContain('kept');
  expect(offered()).not.toContain('headless');
});

it('offers the skills of the project first, however many others are approved', () => {
  sys.db.tx(() => {
    for (let i = 0; i < 520; i++) upsertCapability(sys, { id: `a.many-${i}`, name: `many-${i}`, description: 'one of many', kind: 'skill', entryFile: 'SKILL.md' }, { status: 'approved' });
  });
  skill('wanted');
  sys.db.run("UPDATE capabilities SET quality=90 WHERE id LIKE 'a.%'");
  expect(offeredSkills(sys, { prefer: ['b.wanted'] }).map((s) => s.capabilityId)).toEqual(['b.wanted']);
});

it('answers with a tool error when the arguments of a call are no object', () => {
  for (const args of [null, 5, 'x', []]) expect(ask('tools/call', { name: 'route_task', arguments: args }).result?.isError, String(args)).toBe(true);
});

it('returns the selection when a note about it cannot be stored', () => {
  const sys = tempSystem();
  upsertCapability(sys, { id: 'a.release-notes', name: 'release-notes', description: 'Write release notes, a changelog, migration guides and documentation for every package of a project', kind: 'skill', domain: 'docs' }, { status: 'approved' });
  sys.db.raw.exec("CREATE TRIGGER no_near BEFORE INSERT ON events WHEN NEW.type = 'route.near' BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
  const answer = createMcpHandler(sys, 'claude-code')({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'route_task', arguments: { task: 'Order a package of printed guides for the garden project and hang them at the gate' } } }) as any;
  expect(JSON.parse(answer.result.content[0].text).near_matches.map((n: any) => n.capability_id)).toEqual(['a.release-notes']);
  sys.dispose();
});
