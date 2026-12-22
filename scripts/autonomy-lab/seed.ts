/** Builds the lab's registry in a new folder: the fixture skills (approved, as an owner would have) among 70 unrelated capabilities. */
import fs from 'node:fs';
import path from 'node:path';
import { openSystem, setOrigin, upsertCapability, writeSnapshot } from '@synaptome/core';
import { seedBenchmark } from '@synaptome/router';

const home = path.resolve(process.argv[2]);
if (fs.existsSync(home)) throw new Error(`${home} exists; name a new folder`);
const { skills } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'tasks.json'), 'utf8'));
const sys = openSystem(home);
setOrigin('cli');
seedBenchmark(sys);
for (const s of skills) {
  const id = `house.${s.name}`;
  const content = `---\nname: ${s.name}\ndescription: ${s.description}\n---\n${s.body}\n`;
  const files = [{ path: 'SKILL.md', content, size: Buffer.byteLength(content) }];
  upsertCapability(sys, { id, name: s.name, description: s.description, kind: 'skill', domain: s.domain, tags: s.tags, entryFile: 'SKILL.md', publisher: 'house', license: { spdx: 'Apache-2.0', compatible: 'yes' }, quality: { total: 90 }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } }, { status: 'approved', ...writeSnapshot(sys, id, files), body: s.body } as any);
}
sys.close();
process.stdout.write(`${home}: ${skills.length} house skills\n`);
