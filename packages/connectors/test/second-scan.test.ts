import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { type FetchLike, createLocalClaudeConnector, createNpmConnector, findLocalClaudeSkills, loopBTools, readHostPackage } from '../src/index';
import { brainDraft } from '../src/collective-brain';

let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-connect-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

describe('a page behind a redirect', () => {
  type Page = { status?: number; body?: string; location?: string };
  async function read(pages: Record<string, Page>, url: string) {
    const sys = tempSystem();
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (u) => {
      seen.push(u);
      const p = pages[u] ?? { status: 404 };
      const status = p.status ?? 200;
      return { status, ok: status < 400, headers: { get: (n: string) => (n.toLowerCase() === 'location' ? p.location ?? null : null) }, text: async () => p.body ?? '' };
    };
    try {
      return { answer: await loopBTools(sys, { github: {} as any, fetchImpl, sleep: async () => undefined }).httpGet(url), seen };
    } finally {
      sys.dispose();
    }
  }
  const robots = { body: 'User-agent: *\nDisallow: /private\n' };

  it('is not read when robots.txt forbids it, on the same host or on another', async () => {
    for (const host of ['https://a.example', 'https://b.example']) {
      const { answer, seen } = await read({ 'https://a.example/open': { status: 302, location: `${host}/private/x` }, [`${host}/robots.txt`]: robots, [`${host}/private/x`]: { body: 'secret' } }, 'https://a.example/open');
      expect(answer, host).toEqual({ refused: expect.stringContaining('/private/x') });
      expect(seen, host).not.toContain(`${host}/private/x`);
    }
  });

  it('is read when it is allowed, and a loop comes to an end', async () => {
    const { answer } = await read({ 'https://a.example/open': { status: 301, location: '/page' }, 'https://a.example/page': { body: 'text' } }, 'https://a.example/open');
    expect(answer).toMatchObject({ status: 200, body: 'text' });
    expect(answer).not.toHaveProperty('location');
    expect((await read({ 'https://a.example/x': { status: 302, location: '/x' } }, 'https://a.example/x')).answer).toMatchObject({ status: 599, body: expect.stringContaining('redirects') });
  });
});

describe('the npm source', () => {
  const registry = (total: number, held = total) => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      const q = new URL(url).searchParams;
      const from = Number(q.get('from'));
      const objects = Array.from({ length: Math.max(0, Math.min(Number(q.get('size')), held - from)) }, (_, i) => ({ package: { name: `p${from + i}`, version: '1.0.0' } }));
      const text = JSON.stringify({ total, objects });
      return { status: 200, ok: true, headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) } as any;
    };
    return { npm: createNpmConnector({ fetchImpl }), calls };
  };
  it('reads pages up to the limit that was asked for', async () => {
    const { npm, calls } = registry(500);
    const r = await npm.search({ mode: 'broad', limit: 120 });
    expect(new Set(r.drafts.map((d) => d.externalId)).size).toBe(120);
    expect(r).toMatchObject({ requests: 3, cursor: { from: 120 } });
    expect(calls).toHaveLength(3);
  });
  it('starts again after an empty page, although the registry states a larger total', async () => {
    const { npm } = registry(9000, 5000);
    expect((await npm.search({ mode: 'broad', limit: 50, cursor: { from: 5000 } })).cursor).toEqual({ from: 0 });
  });
  it('says which version a README belongs to when it is not the pinned one', async () => {
    const doc = JSON.stringify({ 'dist-tags': { latest: '2.0.0' }, readme: '# New', versions: { '1.0.0': { name: 'p', version: '1.0.0' }, '2.0.0': { name: 'p', version: '2.0.0' } } });
    const npm = createNpmConnector({ fetchImpl: (async () => ({ status: 200, ok: true, headers: { get: () => null }, text: async () => doc, json: async () => JSON.parse(doc) })) as any });
    const at = async (version: string) => (await npm.fetchPackage({ externalId: 'p', raw: { name: 'p', version } })).provenance.method;
    expect(await at('1.0.0')).toContain('README of version 2.0.0');
    expect(await at('2.0.0')).not.toContain('README');
  });
});

it('a catalog link to a SKILL.md in the root of a repository means the root', () => {
  const at = (link: string) => brainDraft({ slug: 'x', sourceLink: link })!.path;
  expect(at('https://github.com/o/r/blob/main/SKILL.md')).toBe('');
  expect(at('https://github.com/o/r/blob/main/skills/a/SKILL.md')).toBe('skills/a');
});

describe('plugins on this computer', () => {
  const skill = '---\nname: x\ndescription: x\n---\nText\n';
  it('one damaged entry does not hide the others, and is reported', async () => {
    for (const n of ['a', 'b']) put(`cache/${n}/skills/${n}/SKILL.md`, skill);
    put('plugins/installed_plugins.json', JSON.stringify({ plugins: { a: [{ installPath: path.join(dir, 'cache', 'a') }], bad: [{ installPath: 5 }], none: null, b: [{ installPath: path.join(dir, 'cache', 'b') }] } }));
    expect(findLocalClaudeSkills(dir).map((s) => s.origin)).toEqual(['plugin:a', 'plugin:b']);
    expect((await createLocalClaudeConnector({ claudeRoot: dir }).health()).detail).toContain('"bad"');
    put('plugins/installed_plugins.json', '{');
    expect((await createLocalClaudeConnector({ claudeRoot: dir }).health()).detail).toContain('cannot be read');
  });
  it('a licence that is too large to read is named', () => {
    put('.claude-plugin/plugin.json', '{"name":"p"}');
    put('LICENSE', 'x'.repeat(2_000_000));
    put('skills/s/SKILL.md', skill);
    expect(readHostPackage(path.join(dir, 'skills', 's')).skipped).toContainEqual({ path: '.upstream/LICENSE', reason: expect.stringContaining('larger than') });
  });
});
