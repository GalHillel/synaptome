import { type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyProviderFailure, getCapabilities, inferDomain, isSealed, killProcessTree, parseFrontmatter, scoreDomains, sealRecord, splitWords, tempSystem, tokenize, upsertCapability } from '../src/index';
import { settingProblem } from '../src/setting-rules';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-parts-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('failures of a model service', () => {
  it('a server error that mentions a quota or billing is still a server error', () => {
    expect(classifyProviderFailure({ status: 503, text: 'billing service unavailable' })).toEqual({ class: 'server', retryable: true });
    expect(classifyProviderFailure({ status: 500, text: 'quota lookup failed' })).toEqual({ class: 'server', retryable: true });
  });

  it('a limit that passes within minutes is retried after the stated time; one that does not is not', () => {
    expect(classifyProviderFailure({ status: 429, text: 'Quota exceeded for quota metric "Requests" and limit "Requests per minute"' })).toEqual({ class: 'rate-limited', retryable: true });
    expect(classifyProviderFailure({ status: 429, text: 'Rate limit reached. Please try again in 350ms.' })).toEqual({ class: 'rate-limited', retryable: true, retryAfterMs: 350 });
    expect(classifyProviderFailure({ status: 429, text: 'Limit reached, try again in 1m30s' })).toEqual({ class: 'rate-limited', retryable: true, retryAfterMs: 90_000 });
    expect(classifyProviderFailure({ status: 429, text: 'Rate limit reached, try again in 2 seconds' })).toMatchObject({ retryAfterMs: 2000 });
    expect(classifyProviderFailure({ status: 429, text: 'Rate limit reached for requests', retryAfter: '5' })).toEqual({ class: 'rate-limited', retryable: true, retryAfterMs: 5000 });
    expect(classifyProviderFailure({ status: 429, text: 'Rate limit reached for requests', retryAfter: '3000' })).toEqual({ class: 'rate-limited', retryable: false });
    expect(classifyProviderFailure({ status: 429, text: 'You exceeded your current quota', retryAfter: '5' })).toEqual({ class: 'quota', retryable: false });
    expect(classifyProviderFailure({ status: 429, text: 'You exceeded your current quota, please check your plan and billing details' })).toEqual({ class: 'quota', retryable: false });
    expect(classifyProviderFailure({ text: 'usage limit reached, try again in 5 hours' })).toEqual({ class: 'rate-limited', retryable: false });
  });
});

describe('the key that marks our records', () => {
  const file = () => path.join(home, 'project.key');
  it.each([['empty', Buffer.alloc(0)], ['cut short', Buffer.alloc(9, 1)]])('a key that is %s never proves a record, and is replaced', (_name, bytes) => {
    fs.writeFileSync(file(), bytes);
    const record = { a: 1, seal: '0'.repeat(64) };
    expect(isSealed(home, home, 'bridge', record)).toBe(false);
    const sealed = sealRecord(home, home, 'bridge', { a: 1 });
    expect(fs.readFileSync(file())).toHaveLength(32);
    expect(isSealed(home, home, 'bridge', sealed)).toBe(true);
    expect(isSealed(home, home, 'bridge', { ...sealed, a: 2 })).toBe(false);
    expect(fs.readdirSync(home)).toEqual(['project.key']);
  });

  it('a key made by another program at the same moment is the one used', () => {
    const theirs = Buffer.alloc(32, 7);
    const link = fs.linkSync;
    vi.spyOn(fs, 'linkSync').mockImplementation((a, b) => {
      fs.writeFileSync(b, theirs);
      link(a, b);
    });
    const sealed = sealRecord(home, home, 'bridge', { a: 1 });
    expect(fs.readFileSync(file())).toEqual(theirs);
    expect(isSealed(home, home, 'bridge', sealed)).toBe(true);
  });
});

it('a key that another program makes while ours is being written stays in use', () => {
  const theirs = Buffer.alloc(32, 9);
  const write = fs.writeFileSync;
  vi.spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
    write(...args);
    if (String(args[0]).endsWith('.tmp')) write(path.join(home, 'project.key'), theirs);
  });
  sealRecord(home, home, 'bridge', { a: 1 });
  expect(fs.readFileSync(path.join(home, 'project.key'))).toEqual(theirs);
  expect(fs.readdirSync(home)).toEqual(['project.key']);
});

it('the key is also made on a drive without hard links', () => {
  vi.spyOn(fs, 'linkSync').mockImplementation(() => {
    throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' });
  });
  const sealed = sealRecord(home, home, 'bridge', { a: 1 });
  expect(isSealed(home, home, 'bridge', sealed)).toBe(true);
  expect(fs.readdirSync(home)).toEqual(['project.key']);
});

describe('the head of a skill file', () => {
  const read = (head: string) => parseFrontmatter(`---\n${head}\n---\nBody`).data;
  it('keeps a value that goes on over several lines', () => {
    expect(read('description: Use this skill when\n  the user asks for a plan').description).toBe('Use this skill when the user asks for a plan');
    expect(read('description: "Use when\n  asked"\nname: x')).toEqual({ description: 'Use when asked', name: 'x' });
    expect(read('tags: [a,\n  b]').tags).toEqual(['a', 'b']);
    expect(read('text: |2\n  one\n  two').text).toBe('one\ntwo');
  });

  it('reads escapes and comments the way a YAML reader does', () => {
    expect(read('"allowed\\x2dtools": Bash')).toEqual({ 'allowed-tools': 'Bash' });
    expect(read('allowed-tools: "\\x42ash \\\\x42"')).toEqual({ 'allowed-tools': 'Bash \\x42' });
    expect(read('allowed-tools: [Read, # ] # x\n  Bash]')).toEqual({ 'allowed-tools': ['Read', 'Bash'] });
    expect(read('allowed-tools: [Read, # one\n  "a # b", don\'t, # ] \'\n  Bash]')).toEqual({ 'allowed-tools': ['Read', 'a # b', "don't", 'Bash'] });
  });

  it('reads quotes and leaves comments out', () => {
    expect(read("a: 'it''s'\nb: \"say \\\"hi\\\" # not a comment\" # comment\nc: pdf-tools # main\nd: C#\ne: 'x' # y")).toEqual({ a: "it's", b: 'say "hi" # not a comment', c: 'pdf-tools', d: 'C#', e: 'x' });
    expect(read("tags: ['a, b', \"c]\", d] # list\ntools: # below\n  - Read # why\n  - 'Bash # x'")).toEqual({ tags: ['a, b', 'c]', 'd'], tools: ['Read', 'Bash # x'] });
  });
});

describe('the words of a text', () => {
  it('are the same whether or not the text has a letter outside English', () => {
    const plain = 'Fix  the API-v2.0 of C++ and node.js.\tThen RUN tests/unit, twice; use #tags_here...';
    expect(tokenize(`${plain} é`).filter((word) => word !== 'é')).toEqual(tokenize(plain));
    expect(tokenize(plain)).toEqual(expect.arrayContaining(['c++', 'node.js']));
  });

  it('are split at every kind of space, with nothing empty between them', () => {
    expect(splitWords('  one\u00a0two\n\nthree ')).toEqual(['one', 'two', 'three']);
    expect(splitWords('')).toEqual([]);
  });
});

it('skills asked for together come in the order of the question, without those that do not exist', () => {
  const sys = tempSystem();
  for (const id of ['a', 'b', 'c']) upsertCapability(sys, { id: `t.${id}`, name: id, description: `Skill ${id}`, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: 'approved' });
  expect(getCapabilities(sys, ['t.c', 't.none', 't.a']).map((c) => c.name)).toEqual(['c', 'a']);
  expect(getCapabilities(sys, [])).toEqual([]);
  sys.dispose();
});

describe('areas of work', () => {
  const matched = (text: string, id: string) => scoreDomains(text).find((d) => d.id === id)?.matched ?? [];
  it('sees plural and singular forms of a keyword alike', () => {
    expect(matched('update the invoices and budgets', 'finance')).toEqual(expect.arrayContaining(['invoice', 'budget']));
    expect(matched('compare two databases', 'database')).toContain('database');
    expect(matched('weigh the pricing strategies', 'product')).toContain('strategy');
    expect(matched('run the test', 'testing')).toContain('test');
    expect(matched('draw on the canvas', 'frontend')).toContain('canvas');
  });

  it('finds a keyword with a dash or a slash only as a whole', () => {
    expect(matched('fix the ci/cd', 'devops')).toContain('ci/cd');
    expect(matched('the preact-natively thing', 'mobile')).toEqual([]);
    expect(inferDomain('write a function that adds two numbers')).not.toBe('docs');
  });
});

describe('stopping a process', () => {
  it('reports false when nothing was stopped', () => {
    expect(killProcessTree({ pid: undefined } as ChildProcess)).toBe(false);
    expect(killProcessTree({ pid: 2 ** 22 + 4 })).toBe(false);
  });
});

it('reads lists with comments, an empty head, and names every object has, in the head of a skill', () => {
  const data = (head: string) => parseFrontmatter(`---\n${head}\n---\nbody`);
  expect(data("tags:\n  # why\n  - a\n\n# more\n  - b\nname: x").data).toEqual({ tags: ['a', 'b'], name: 'x' });
  expect(parseFrontmatter('---\n---\nname: evil\n\n---\nrest')).toMatchObject({ data: {}, body: 'name: evil\n\n---\nrest', hasFrontmatter: true });
  expect(data('constructor: x\ntoString: y').unread).toEqual([]);
  expect(data('name: x\nname: y').unread).toEqual(['name: y']);
});

it('a limit per minute passes, also in its short spelling', () => {
  for (const unit of ['per minute', 'per min', 'per sec']) expect(classifyProviderFailure({ status: 429, text: `Rate limit reached on tokens ${unit} (TPM)` }), unit).toMatchObject({ class: 'rate-limited', retryable: true });
});

it('knows the plural of a word that ends in a, and leaves other words that end in as alone', () => {
  const matched = (text: string) => scoreDomains(text).flatMap((d) => d.matched);
  expect(matched('design the schemas')).toContain('schema');
  expect(matched('a canva poster')).not.toContain('canvas');
});

it('folders that limit the autonomous mode are whole paths', () => {
  for (const key of ['autonomy.inventoryRoots', 'autonomy.installRoots']) {
    expect(settingProblem(key, ['.']), key).toMatch(/absolute/);
    expect(settingProblem(key, ['']), key).toMatch(/absolute/);
    expect(settingProblem(key, [path.resolve('x')]), key).toBeNull();
  }
});
