import fs from 'node:fs';
import path from 'node:path';
import { checksIn } from '@synaptome/core/checks';

const INTO_FOLDER = /^cd\s+(?![/\\~])(?!\w:)(?!.*\.\.)[\w./\\-]+$/;
const LEAVES_SOMETHING = /[<>]|\s(?:--(?:fix|write|update|watch|snapshot-update|in-?place)[\w-]*|-[uwi])(?=\s|=|$)/i;
const REACHES_OUT = /\b(?:deploy|publish|release|push|upload|install|delete|drop|migrate)\b/i;
const SCRIPT = /^(?:npm|pnpm|yarn|bun)(?: run)? (?:-\S+ )*([\w:.-]+)/;
const NO_TESTS = /no test specified/;
const RUNNERS: [string, string][] = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun run']];
const TESTS_OF: [string, string][] = [['Cargo.toml', 'cargo test'], ['go.mod', 'go test ./...']];

function scriptsOf(folder: string): Record<string, string> {
  try {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
    return scripts && typeof scripts === 'object' ? scripts : {};
  } catch {
    return {};
  }
}

function staysHere(step: string, scripts: Record<string, string>): boolean {
  const said = SCRIPT.exec(step)?.[1];
  const name = said === 't' ? 'test' : said;
  return ![step, ...(name ? [scripts[`pre${name}`], scripts[name], scripts[`post${name}`]] : [])].some((text) => text && REACHES_OUT.test(text));
}

export function isRepeatable(command: string, folder: string): boolean {
  if (LEAVES_SOMETHING.test(command)) return false;
  const steps = command.split('&&').map((step) => step.trim());
  const scripts = scriptsOf(folder);
  const checks = steps.filter((step) => !INTO_FOLDER.test(step));
  return checks.length > 0 && checks.every((step) => checksIn(step, 0).some((kind) => kind !== 'build') && staysHere(step, scripts));
}

const textOf = (file: string) => fs.readFileSync(file, 'utf8');

function pythonCheck(folder: string): string | null {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const inFolder = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : []);
  const files = ['', 'tests', 'test'].flatMap((dir) => inFolder(path.join(folder, dir)));
  const tests = files.filter((file) => /[\\/](?:test_[^\\/]*|[^\\/]*_test)\.py$/.test(file));
  if (!tests.length) return null;
  const settings = files.filter((file) => /[\\/](?:pytest\.ini|conftest\.py|pyproject\.toml|setup\.cfg|tox\.ini|requirements[\w-]*\.txt)$/.test(file));
  if (settings.some((file) => /pytest\.ini$|conftest\.py$/.test(file) || /\bpytest\b/.test(textOf(file)))) return `${python} -m pytest`;
  return /^\s*(?:import|from) unittest\b/m.test(textOf(tests[0])) ? `${python} -m unittest` : null;
}

export function knownCheck(folder: string): string | null {
  const { test } = scriptsOf(folder);
  const has = (name: string) => fs.existsSync(path.join(folder, name));
  const runner = RUNNERS.find(([lock]) => has(lock))?.[1] ?? 'npm';
  const found = test && !NO_TESTS.test(test) ? `${runner} test` : (TESTS_OF.find(([file]) => has(file))?.[1] ?? pythonCheck(folder));
  return found && isRepeatable(found, folder) ? found : null;
}
