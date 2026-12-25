import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageWith = (entry: object) => `${JSON.stringify({ name: 'synaptome', version: '1.0.0', private: true, type: 'module', ...entry }, null, 2)}\n`;

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCES = [path.join(here, 'plugin'), path.join(here, '..', 'plugin')].find((folder) => fs.existsSync(path.join(folder, 'ask.js')))!;
const source = (name: string) => fs.readFileSync(path.join(SOURCES, name), 'utf8').replaceAll('\r\n', '\n');

const ASKS = "import { ask } from './ask.js';\n";
const LONGEST = 'const LONGEST = 20_000;';
const PLUGIN_FILE = 'index.js';

function oneFile(name: string, longestMs?: number): [string, string][] {
  const ask = source('ask.js').replace(/^export /gm, '');
  const text = source(name).replace(ASKS, () => (longestMs ? ask.replace(LONGEST, `const LONGEST = ${longestMs};`) : ask));
  return [['package.json', packageWith({ main: `./${PLUGIN_FILE}` })], [PLUGIN_FILE, text]];
}

const openCode = (): [string, string][] => [
  ['package.json', packageWith({ main: './server.js', exports: { '.': './server.js', './server': './server.js', './tui': './tui.js' } })],
  ...['server.js', 'ask.js', 'history.js', 'instructions.js', 'results.js', 'searches.js', 'skills.js', 'tools.js', 'tui.js'].map((name): [string, string] => [name, source(name)]),
];
const CLINE_LONGEST_MS = 2500;
const FILES: Record<string, () => [string, string][]> = { opencode: openCode, 'kilo-code': openCode, pi: () => oneFile('pi.js'), cline: () => oneFile('cline.js', CLINE_LONGEST_MS) };

export const pluginsIn = (home: string) => path.join(home, 'plugins');

export const pluginFiles = (home: string, host: string): [string, string][] =>
  (FILES[host]?.() ?? []).map(([name, text]) => [path.join(pluginsIn(home), host, name), text]);
