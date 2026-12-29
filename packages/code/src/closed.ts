import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ignore from 'ignore';

export type IsClosed = (place: string) => boolean;
interface Pattern { base: string; pattern: string }
interface Effect { pattern: string; isOpen: boolean }

const KEPT_MS = 1000;
const WHOLE_DISK = '';
const CLAUDE_MANAGED: Partial<Record<NodeJS.Platform, string>> = { win32: 'C:/Program Files/ClaudeCode', darwin: '/Library/Application Support/ClaudeCode' };
const OPENCODE_MANAGED: Partial<Record<NodeJS.Platform, string>> = { win32: `${process.env.ProgramData}/opencode`, darwin: '/Library/Application Support/opencode' };
const ENV_FILES: Effect[] = [{ pattern: '*.env', isOpen: false }, { pattern: '*.env.*', isOpen: false }, { pattern: '*.env.example', isOpen: true }];
const TEXT_OR = (other: string) => new RegExp(`("(?:\\\\.|[^"\\\\])*")|${other}`, 'g');

const slashed = (file: string) => file.replaceAll('\\', '/');
const wholePath = (file: string) => slashed(file).replace(/^([a-z]):/i, (_, drive: string) => `/${drive.toLowerCase()}`);

function read(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code!)) return null;
    throw error;
  }
}

function settings(file: string): any {
  const text = read(file);
  return text === null ? null : JSON.parse(text.replace(/^\uFEFF/, '').replace(TEXT_OR('//[^\\n]*|/\\*[^]*?\\*/'), '$1').replace(TEXT_OR(',(?=\\s*[}\\]])'), '$1'));
}

function upwards(root: string): string[] {
  const folders = [root];
  while (!fs.existsSync(path.join(folders[0], '.git'))) {
    const above = path.dirname(folders[0]);
    if (above === folders[0]) return [root];
    folders.unshift(above);
  }
  return folders;
}

function managedFiles(folder: string): string[] {
  const more = path.join(folder, 'managed-settings.d');
  return [path.join(folder, 'managed-settings.json'), ...(fs.existsSync(more) ? fs.readdirSync(more).filter((name) => name.endsWith('.json')).map((name) => path.join(more, name)) : [])];
}

export function fromClaude(folders: string[], personHome: string, managed = CLAUDE_MANAGED[process.platform] ?? '/etc/claude-code'): Pattern[] {
  const own = process.env.CLAUDE_CONFIG_DIR ?? path.join(personHome, '.claude');
  const files = [...managedFiles(managed), path.join(own, 'settings.json')].map((file) => ({ file, base: own }))
    .concat(folders.flatMap((base) => ['settings.json', 'settings.local.json'].map((name) => ({ file: path.join(base, '.claude', name), base }))));
  return files.flatMap(({ file, base }) => {
    const { deny = [], ask = [] } = settings(file)?.permissions ?? {};
    return [deny, ask].flat().flatMap((rule) => {
      const [, pattern] = /^Read(?:\((.*)\))?$/.exec(rule) ?? [];
      if (pattern === undefined) return rule === 'Read' ? [{ base: WHOLE_DISK, pattern: '*' }] : [];
      if (pattern.startsWith('//')) return [{ base: WHOLE_DISK, pattern: pattern.slice(1) }];
      return [fromHome(pattern, personHome) ?? { base: pattern.startsWith('/') ? base : folders.at(-1)!, pattern: pattern.replace(/^\.\//, '/') }];
    });
  });
}

const fromHome = (pattern: string, personHome: string): Pattern | null => (/^~[\\/]/.test(pattern) ? { base: personHome, pattern: slashed(pattern.slice(1)) } : null);

function fromCodex(folders: string[], personHome: string): Pattern[] {
  const files = ['/etc/codex', process.env.CODEX_HOME ?? path.join(personHome, '.codex'), ...folders.map((folder) => path.join(folder, '.codex'))].map((folder) => path.join(folder, 'config.toml'));
  return files.flatMap((file) => [...(read(file) ?? '').matchAll(/(?:"([^"\n]+)"|'([^'\n]+)')\s*=\s*["'](?:deny|none)["']/g)].flatMap(([, double, single]) => {
    const pattern = slashed(double?.replaceAll('\\\\', '\\') ?? single);
    if (path.isAbsolute(pattern)) return [{ base: WHOLE_DISK, pattern: wholePath(pattern) }];
    return [fromHome(pattern, personHome) ?? { base: folders.at(-1)!, pattern: `/${pattern}` }];
  }));
}

function effectsIn(config: any): Effect[] {
  const old = typeof config?.permission === 'string' ? { '*': config.permission } : config?.permission ?? {};
  const rules = Object.entries(old).filter(([action]) => action === '*' || action === 'read').flatMap(([, said]) => Object.entries(typeof said === 'string' ? { '*': said } : (said as Record<string, string>)));
  const now = (config?.permissions ?? []).filter(({ action }: any) => action === '*' || action === 'read').map(({ resource, effect }: any) => [resource, effect]);
  return [...rules, ...now].map(([pattern, effect]) => ({ pattern, isOpen: effect === 'allow' }));
}

function fromOpenCode(folders: string[], personHome: string): Effect[] {
  const places = [path.join(personHome, '.config', 'opencode'), ...folders, path.join(folders.at(-1)!, '.opencode'), OPENCODE_MANAGED[process.platform] ?? '/etc/opencode'];
  return [...ENV_FILES, ...places.flatMap((folder) => ['opencode.json', 'opencode.jsonc'].flatMap((name) => effectsIn(settings(path.join(folder, name)))))]
    .map(({ pattern, isOpen }) => ({ pattern: slashed(pattern).replace(/^(?:~|\$HOME)(?=\/|$)/, slashed(personHome)), isOpen }));
}

function fits(pattern: string, value: string): boolean {
  const literal = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^]*').replaceAll('?', '[^]');
  return new RegExp(`^${literal}$`, process.platform === 'win32' ? 'i' : '').test(value);
}

function rulesFor(root: string): IsClosed {
  const personHome = process.env.SYNAPTOME_HOST_HOME ?? os.homedir();
  const folders = upwards(root);
  const patterns = [...fromClaude(folders, personHome), ...fromCodex(folders, personHome)].filter(({ pattern }) => !pattern.startsWith('!'));
  const matchers = [...Map.groupBy(patterns, ({ base }) => base)].map(([base, all]) => ({ base: base && wholePath(base), rules: ignore().add(all.map(({ pattern }) => pattern)) }));
  const effects = fromOpenCode(folders, personHome);
  const wholeEffects = effects.filter(({ pattern }) => path.isAbsolute(pattern));
  const isShut = (all: Effect[], value: string) => all.findLast(({ pattern }) => fits(pattern, value))?.isOpen === false;
  return (place) => {
    const file = path.join(root, place);
    const whole = wholePath(file);
    return matchers.some(({ base, rules }) => whole.startsWith(`${base}/`) && rules.ignores(whole.slice(base.length + 1)))
      || folders.some((folder) => isShut(effects, slashed(path.relative(folder, file))))
      || isShut(wholeEffects, slashed(file));
  };
}

let last: { root: string; at: number; isClosed: IsClosed } | null = null;

export function closedIn(root: string): IsClosed {
  if (last?.root !== root || Date.now() - last.at > KEPT_MS) {
    let isClosed: IsClosed = () => true;
    try {
      isClosed = rulesFor(root);
    } catch {}
    last = { root, at: Date.now(), isClosed };
  }
  return last.isClosed;
}
