import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { download, placeCrowd } from '../../../scripts/proof/crowd';

let folder = '';
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-crowd-')); });
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(folder, { recursive: true, force: true });
});
const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
const skill = (files: Record<string, string>, more = {}) =>
  ({ source: 'someone/some-skills', commit: 'c1', folder: 'skills/one', name: 'tidy', files: Object.fromEntries(Object.entries(files).map(([file, text]) => [file, sha256(text)])), ...more });
const online = (files: Record<string, string>) => async (address: string) => {
  const text = files[address.replace('someone/some-skills/c1/skills/one/', '')];
  if (text === undefined) throw new Error(`nothing at ${address}`);
  return Buffer.from(text);
};

describe('proof crowd', () => {
  it('lays every file of a chosen skill out under the name of the skill', async () => {
    const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`notes/${i}.md`, `note ${i}`]).concat([['SKILL.md', 'tidy']]));
    expect(await placeCrowd([skill(files)], online(files), path.join(folder, 'skills'))).toBe(41);
    expect(fs.readFileSync(path.join(folder, 'skills', 'tidy', 'SKILL.md'), 'utf8')).toBe('tidy');
    expect(fs.readdirSync(path.join(folder, 'skills', 'tidy', 'notes'))).toHaveLength(40);
    expect(fs.readFileSync(path.join(folder, 'skills', 'tidy', 'notes', '39.md'), 'utf8')).toBe('note 39');
  });

  it('refuses a file that changed after it was chosen, and does not write it', async () => {
    const chosen = skill({ 'SKILL.md': 'tidy', 'run.sh': 'echo' });
    await expect(placeCrowd([chosen], online({ 'SKILL.md': 'tidy', 'run.sh': 'echo changed' }), path.join(folder, 'skills'))).rejects.toThrow(/skills\/one\/run\.sh is not the file that was chosen/);
    expect(fs.existsSync(path.join(folder, 'skills', 'tidy', 'run.sh'))).toBe(false);
  });

  it.each([[{ '../../key.txt': 'k' }, {}], [{ 'SKILL.md': 't' }, { name: '../tidy' }]])('refuses a place outside the folder of the skill, %o %o', async (files: Record<string, string>, more) => {
    const read: string[] = [];
    await expect(placeCrowd([skill(files, more)], async (address) => { read.push(address); return Buffer.from('k'); }, path.join(folder, 'skills'))).rejects.toThrow(/is not a place inside a skill/);
    expect(read).toEqual([]);
    expect(fs.readdirSync(folder)).toEqual([]);
  });
});

describe('one file of a skill', () => {
  const answers = (...statuses: number[]) => {
    const ask = vi.fn(async () => new Response('text', { status: statuses.shift() }));
    vi.stubGlobal('fetch', ask);
    return ask;
  };

  it('is asked for again after a fault of the server, four times at most', async () => {
    const twice = answers(503, 200);
    expect(String(await download('a/b/SKILL.md', 1))).toBe('text');
    expect(twice).toHaveBeenCalledTimes(2);
    const never = answers(500, 502, 503, 504, 200);
    await expect(download('a/b/SKILL.md', 1)).rejects.toThrow('a/b/SKILL.md could not be read: 504');
    expect(never).toHaveBeenCalledTimes(4);
  });

  it.each([404, 403, 429])('is asked for only once when the answer is %i', async (status) => {
    const ask = answers(status, 200);
    await expect(download('a/b/SKILL.md', 1)).rejects.toThrow(`could not be read: ${status}`);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
