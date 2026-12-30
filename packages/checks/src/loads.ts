import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { placeIn } from '@synaptome/code';

const LARGEST = 512 * 1024;
const LONGEST_MS = 2000;
const LONGEST_REASON = 110;
const WITH_COMMENTS = /(?:^|\/)(?:ts|js)config[^/]*\.json$/i;
const COMMENTS = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[^]*?\*\/|,(?=\s*[}\]])/g;
const REQUIRES = /^(?:const|let|var)\s[^=;]*=\s*require\(/m;
const DECLARES_REQUIRE = /createRequire|\brequire\s*[=,}]|function\s+require\b/;
const IMPORTS = /^import\s*(?:(?:[\w$]+\s*,?\s*)?(?:\{[\w$\s,]*\}|\*\s*as\s+[\w$]+)?\s*from\s*)?(['"])[^'"\n]*\1/gm;
const EXPORTS = /^export\s*(?:\{[\w$\s,]*\}|\*(?:\s*as\s+[\w$]+)?)(?:\s*from\s*(['"])[^'"\n]*\1)?/gm;
const EXPORTED = /^export\s+(?=(?:async|class|const|function|let|var)\b)/gm;

export interface Problem { line: number | null; reason: string }

const lineAt = (text: string, position: number) => text.slice(0, position).split('\n').length;
const isScript = (text: string, start = 'function () {') => {
  try {
    new vm.Script(`(${start}${text}\n})`);
    return true;
  } catch {
    return false;
  }
};

const looksLikeModule = (text: string) =>
  isScript(text.replace(IMPORTS, '').replace(EXPORTS, '').replace(EXPORTED, '').replace(/^export\s+default\s/gm, 'void ').replace(/\bimport\.meta\b/g, 'this'), "async function () {'use strict';");

function inJson(name: string, text: string): Problem | null {
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    if (WITH_COMMENTS.test(name)) return null;
    try {
      JSON.parse(text.replace(COMMENTS, '$1'));
      return null;
    } catch {
      const reason = (error as Error).message;
      const position = /at position (\d+)/.exec(reason)?.[1];
      return { line: position ? lineAt(text, Number(position)) : null, reason: `not valid JSON, ${reason.replace(/ (?:in JSON )?at position [^]*$/, '')}` };
    }
  }
}

function saidByNode(file: string): Promise<{ exit: number | null; text: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--check', file], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: LONGEST_MS, env: { ...process.env, NODE_OPTIONS: '' } });
    let text = '';
    child.stderr.setEncoding('utf8').on('data', (part: string) => { text += part; });
    child.once('error', () => resolve({ exit: null, text: '' }));
    child.once('close', (exit) => resolve({ exit, text }));
  });
}

function isModule(root: string, place: string): boolean {
  if (/\.[mc]js$/.test(place)) return place.endsWith('.mjs');
  for (let folder = path.posix.dirname(place); ; folder = path.posix.dirname(folder)) {
    try {
      return JSON.parse(fs.readFileSync(path.join(root, folder, 'package.json'), 'utf8')).type === 'module';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || folder === '.') return false;
    }
  }
}

async function inJavaScript(root: string, place: string, whole: string): Promise<Problem | null> {
  const text = whole.replace(/^#!.*/, '');
  if (isScript(text)) {
    const at = DECLARES_REQUIRE.test(text) ? -1 : text.search(REQUIRES);
    if (at < 0 || !isScript(text.slice(0, at)) || !isModule(root, place)) return null;
    return { line: lineAt(text, at), reason: 'this file is an ES module, where require is not defined: use import' };
  }
  if (isModule(root, place) && looksLikeModule(text)) return null;
  const { exit, text: said } = await saidByNode(path.join(root, place));
  const reason = /^SyntaxError: (.+)$/m.exec(said)?.[1];
  return exit && reason ? { line: Number(/:(\d+)\r?\n/.exec(said)?.[1]) || null, reason } : null;
}

async function problemIn(root: string, place: string): Promise<Problem | null> {
  const text = fs.readFileSync(path.join(root, place), 'utf8').replace(/^\ufeff/, '');
  if (!text.trim()) return null;
  return place.endsWith('.json') ? inJson(place, text) : inJavaScript(root, place, text);
}

export async function doesNotLoad(root: string, file: string): Promise<{ place: string; text: string | null } | null> {
  const place = path.relative(root, path.resolve(root, file)).replaceAll('\\', '/');
  if (!/\.(?:[mc]?js|json)$/.test(place)) return null;
  const found = placeIn(root, place);
  if (!found || found.isFolder || found.size > LARGEST) return null;
  const problem = await problemIn(root, place);
  return { place, text: problem && `[Synaptome] ${place} cannot be loaded${problem.line ? `, line ${problem.line}` : ''}: ${problem.reason.replace(/\p{C}/gu, ' ').slice(0, LONGEST_REASON)}` };
}
