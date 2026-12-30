import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { besideEdit } from '../src/index';
import { doesNotLoad } from '../src/loads';

let project: string;
let sent: Record<string, string>;
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-loads-'));
  sent = {};
});
afterEach(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 }));

const put = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  fs.writeFileSync(path.join(project, name), text);
};
const said = async (name: string, text: string) => {
  put(name, text);
  return (await doesNotLoad(project, name))?.text ?? null;
};
async function edited(...files: string[]): Promise<string | null> {
  const input = files.length === 1 ? { filePath: path.join(project, files[0]) } : { patchText: files.map((f) => `*** Update File: ${f}`).join('\n') };
  const found = await besideEdit(project, { tool: files.length === 1 ? 'write' : 'apply_patch', input, exit: undefined }, sent);
  sent = { ...sent, ...found?.sent };
  return found?.text ?? null;
}

const MODULE = '{"type":"module"}';
const COMMON = "#!/usr/bin/env node\n// prints\nconst fs = require('fs');\nfs.readdirSync('.');\n";

describe('a file that cannot be loaded', () => {
  it.each([
    ['CommonJS in a package of modules', MODULE, 'tree.js', COMMON, 'tree.js cannot be loaded, line 3: this file is an ES module, where require is not defined: use import'],
    ['CommonJS in a module file', '{}', 'tree.mjs', COMMON, 'tree.mjs cannot be loaded, line 3: this file is an ES module, where require is not defined: use import'],
    ['JavaScript that does not parse', MODULE, 'a.js', "import fs from 'node:fs';\n\nwake: walk(;\n", "a.js cannot be loaded, line 3: Unexpected token ';'"],
    ['a module in a CommonJS file', '{}', 'a.cjs', "import fs from 'node:fs';\n", 'a.cjs cannot be loaded, line 1: Cannot use import statement outside a module'],
    ['JSON', '{}', 'src/answer.json', "{\n  total: 115\n}\n", "src/answer.json cannot be loaded, line 2: not valid JSON, Expected property name or '}'"],
  ])('is named with its line and the reason: %s', async (_, pack, name, text, expected) => {
    put('package.json', pack);
    expect(await said(name, text)).toBe(`[Synaptome] ${expected}`);
  });

  it.each([
    ['an import that is not finished', "import { a from './a.js';\n", 1],
    ['a body that is not finished', "export function f() {\n  return 1;\n", 3],
    ['an export that is not finished', "const a = 1;\nexport { a\n", 3],
    ['a word that a module may not use', "export const a = 1;\nwith (a) {}\n", 2],
  ])('is named in a module: %s', async (_, text, line) => {
    put('package.json', MODULE);
    expect(await said('a.js', text)).toMatch(new RegExp(`^\\[Synaptome\\] a\\.js cannot be loaded, line ${line}`));
  });
});

describe('nothing is said', () => {
  it.each([
    ['CommonJS without a package', '', 'a.js', COMMON],
    ['CommonJS in a package that says nothing', '{}', 'a.js', COMMON],
    ['a CommonJS file in a package of modules', MODULE, 'a.cjs', COMMON],
    ['a module', MODULE, 'a.js', "import fs from 'node:fs';\nexport default await fs.promises.readFile('x');\n"],
    ['every form of import and export', MODULE, 'a.js', "import a, { b as c } from './a.js';\nimport * as d from 'd';\nimport 'e';\nimport {\n  f,\n} from 'f';\nexport * from 'g';\nexport * as h from 'h';\nexport { c, d as i };\nexport { j } from 'j';\nexport const k = import.meta.url, l = () => import('./m.js');\nexport async function n() {}\nexport default class extends a {}\nawait n();\n"],
    ['Python, which would take too long', '{}', 'a.py', 'a = 1\n    b = 2\n'],
    ['a module that makes its own require', MODULE, 'a.js', "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nconst x = require('x');\n"],
    ['a require that it was given', MODULE, 'a.js', "const { require } = globalThis.loader;\nconst x = require('x');\n"],
    ['a require of its own', MODULE, 'a.js', "function require(x) {}\nconst x = require('x');\n"],
    ['require in the text of a program that it writes', MODULE, 'a.js', "const banner = `\nconst fs = require('fs');\n`;\nconsole.log(banner);\n"],
    ['require in a comment', MODULE, 'a.js', "/*\nconst fs = require('fs');\n*/\nconsole.log(1);\n"],
    ['require in a branch', MODULE, 'a.js', "if (typeof require !== 'undefined') {\n  const fs = require('fs');\n}\n"],
    ['JSON with comments and a last comma', '{}', 'settings.json', '{\n  // the port\n  "url": "http://x", /* y */\n  "port": 1,\n}\n'],
    ['the settings of TypeScript', '{}', 'tsconfig.base.json', '{ "extends": x }'],
    ['an empty file', '{}', 'a.json', '\n'],
    ['another language', '{}', 'a.ts', 'const a: = 1;'],
    ['a hidden file', '{}', '.cache/a.json', '{'],
    ['a very large file', '{}', 'a.json', `{${' '.repeat(600_000)}`],
  ])('about %s', async (_, pack, name, text) => {
    if (pack) put('package.json', pack);
    expect(await said(name, text)).toBeNull();
  });

  it('about a file outside the project, one that is gone, or one that the agent may not read', async () => {
    put('.gitignore', 'out\n');
    put('out/a.json', '{');
    expect(await Promise.all(['../a.json', 'gone.json', 'out/a.json'].map((file) => doesNotLoad(project, file)))).toEqual([null, null, null]);
  });
});

describe('beside an edit', () => {
  it('says a problem once, and again when it returns after it was gone', async () => {
    put('a.json', '{');
    expect(await edited('a.json')).toContain('a.json cannot be loaded, line 1');
    expect(await edited('a.json')).toBeNull();
    put('a.json', '{}');
    expect(await edited('a.json')).toBeNull();
    put('a.json', '{');
    expect(await edited('a.json')).toContain('a.json cannot be loaded, line 1');
  });

  it('reads every file of a patch, and keeps nothing about files that load', async () => {
    put('a.json', '{');
    put('b.json', '[');
    put('c.json', '[]');
    expect((await edited('a.json', 'b.json', 'c.json'))!.split('\n')).toHaveLength(2);
    expect(Object.keys(sent)).toEqual(['loads a.json', 'loads b.json']);
  });

  it('never runs the code, and not what the environment asks Node to load first', async () => {
    const mark = path.join(project, 'ran.txt');
    const writes = `require('fs').writeFileSync(${JSON.stringify(mark)}, '');\n`;
    put('first.cjs', writes);
    process.env.NODE_OPTIONS = `--require ${path.join(project, 'first.cjs').replaceAll('\\', '/')}`;
    try {
      expect(await said('a.cjs', `${writes}\nlet a = ;\n`)).toContain('line 3');
      expect(await said('b.cjs', writes)).toBeNull();
    } finally {
      delete process.env.NODE_OPTIONS;
    }
    expect(fs.existsSync(mark)).toBe(false);
  });

  it('ignores tools that change no file', async () => {
    put('a.json', '{');
    expect(await besideEdit(project, { tool: 'read', input: { filePath: 'a.json' }, exit: undefined }, {})).toBeNull();
  });
});
