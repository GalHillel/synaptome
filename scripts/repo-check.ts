import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOME_PATH, PLACEHOLDER, hasSecret, localIdentifiers } from './proof/private-data';

const SKIP = new Set(['node_modules', 'dist', 'coverage', 'test-results']);
const local = (name: string) => name.startsWith('.') && name !== '.github';
const GENERATED = new Set(['packages/language/pack', 'packages/language/encoder']);
export const BINARY_DIRS = ['branding/', 'docs/media/'];
const MAX_BINARY = 1_500_000;
const LINK = /!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(?:img|a|source|video)\b[^>]*?\b(?:src|href|srcset)="([^"]+)"/g;

export function trackedFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !GENERATED.has(p) && !local(e.name)) walk(p);
      } else if (e.isFile() && !/\.log$|^\.mcp\.json$|^\.synaptome-bridge\.json$/.test(p)) out.push(p);
    }
  };
  walk('');
  return out.sort();
}

function decoded(target: string): string {
  try {
    return decodeURI(target);
  } catch {
    return target;
  }
}

export function checkRepository(root: string, forbid: string[] = localIdentifiers()): string[] {
  const files = trackedFiles(root);
  const known = new Set(files);
  const dirs = new Set(files.flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))));
  const problems: string[] = [];
  for (const f of files) {
    const raw = fs.readFileSync(path.join(root, f));
    if (raw.subarray(0, 8000).includes(0)) {
      if (!BINARY_DIRS.some((d) => f.startsWith(d))) problems.push(`${f}: binary file outside ${BINARY_DIRS.join(', ')}`);
      else if (raw.length > MAX_BINARY) problems.push(`${f}: ${(raw.length / 1e6).toFixed(1)} MB binary (limit ${MAX_BINARY / 1e6} MB; heavy media belongs in a release or outside the repository)`);
      continue;
    }
    const text = raw.toString('utf8');
    if (hasSecret(text) && !/\/test\/|private-data/.test(f)) problems.push(`${f}: secret-like string`);
    for (const id of forbid) if (text.toLowerCase().includes(id.toLowerCase())) problems.push(`${f}: contains a personal identifier`);
    if (!/\/test\/|^tests\//.test(f)) for (const m of text.matchAll(HOME_PATH)) if (!PLACEHOLDER.test(m[1])) problems.push(`${f}: home path of an account ("${m[1]}")`);
    if (!f.endsWith('.md')) continue;
    const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
    for (const m of prose.matchAll(LINK)) {
      const target = (m[1] ?? m[2]).split(/[#?\s]/)[0];
      if (!target || /^([a-z][a-z0-9+.-]*:|\{\{|\/\/)/i.test(target)) continue;
      const to = path.posix.normalize(target.startsWith('/') ? target.slice(1) : path.posix.join(path.posix.dirname(f), decoded(target))).replace(/\/$/, '');
      if (to !== '.' && !known.has(to) && !dirs.has(to)) problems.push(`${f}: broken link to ${target}`);
    }
  }
  return [...new Set(problems)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const extra = process.argv.flatMap((a, i, all) => (a === '--forbid' && all[i + 1] ? [all[i + 1]] : []));
  const problems = checkRepository(root, [...localIdentifiers(), ...extra]);
  for (const p of problems) process.stdout.write(`${p}\n`);
  process.stdout.write(problems.length ? `${problems.length} problem(s)\n` : `${trackedFiles(root).length} files checked, no problem found\n`);
  process.exitCode = problems.length ? 1 : 0;
}
