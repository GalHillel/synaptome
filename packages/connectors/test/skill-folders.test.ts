import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT, realPathOf } from '@synaptome/core';
import { createLocalClaudeConnector } from '../src/index';

let home: string;
beforeEach(() => { home = realPathOf(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-folders-'))); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const text = (name: string, more = '') => `---\nname: ${name}\ndescription: Write clear notes about ${name}.\n---\n# ${name}\n${more}`;
const put = (folder: string, name: string, more = '', at = name) => {
  fs.mkdirSync(path.join(home, folder, at), { recursive: true });
  fs.writeFileSync(path.join(home, folder, at, 'SKILL.md'), text(name, more));
  return path.join(home, folder, at);
};
const connector = () => createLocalClaudeConnector({ claudeRoot: path.join(home, '.claude'), folders: () => [
  { dir: path.join(home, '.claude', 'skills'), hosts: ['opencode'] },
  { dir: path.join(home, '.agents', 'skills'), hosts: ['codex', 'opencode'] },
  { dir: path.join(home, '.config', 'opencode', 'skills'), hosts: ['opencode'] },
] });
const found = async () => (await connector().search({ mode: 'broad', limit: 100 })).drafts.map((d) => ({ name: d.name, at: d.externalId, hosts: String(d.signals!.hosts).split(','), root: d.signals!.root }));

describe('the skills of every agent on the computer', () => {
  it('are found in the folder of each agent, with the agents that read it', async () => {
    const mine = put('.claude/skills', 'alpha');
    const shared = put('.agents/skills', 'beta');
    const own = put('.config/opencode/skills', 'gamma');
    expect(await found()).toEqual([
      { name: 'alpha', at: mine, hosts: ['claude-code', 'opencode'], root: path.join(home, '.claude') },
      { name: 'beta', at: shared, hosts: ['codex', 'opencode'], root: path.dirname(shared) },
      { name: 'gamma', at: own, hosts: ['opencode'], root: path.dirname(own) },
    ]);
    expect(connector().roots!()).toEqual([path.join(home, '.claude'), path.dirname(shared), path.dirname(own)]);
    expect((await connector().health()).detail).toContain('3 skills');
  });

  it('are found when Claude Code is not on the computer', async () => {
    put('.config/opencode/skills', 'gamma');
    expect((await connector().health()).ok).toBe(true);
    expect(await found()).toHaveLength(1);
  });

  it('are listed once when two folders hold the same files, and twice when the files differ', async () => {
    const first = put('.claude/skills', 'alpha');
    put('.agents/skills', 'alpha');
    put('.config/opencode/skills', 'alpha', 'Other words.\n');
    expect((await found()).map(({ at, hosts }) => ({ at, hosts }))).toEqual([
      { at: first, hosts: ['claude-code', 'opencode', 'codex'] },
      { at: path.join(home, '.config', 'opencode', 'skills', 'alpha'), hosts: ['opencode'] },
    ]);
  });

  it('are listed once when a folder is a link to another', async () => {
    const first = put('.agents/skills', 'beta');
    fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
    fs.symlinkSync(path.join(home, '.agents', 'skills'), path.join(home, '.config', 'opencode', 'skills'), 'junction');
    expect((await found()).map((s) => s.at)).toEqual([first]);
  });

  it('leave out what Synaptome placed there itself', async () => {
    fs.writeFileSync(path.join(put('.agents/skills', 'delta'), PRODUCT.markerFile), '{}');
    put('.agents/skills', 'synaptome');
    put('.agents/skills', 'beta');
    expect((await found()).map((s) => s.name)).toEqual(['beta']);
  });
});
