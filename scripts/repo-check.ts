/**
 * Public repository hygiene: everything tracked here is public, so this fails CI when a file holds a secret-like
 * string, a personal path or identifier, a relative Markdown link that does not resolve, or a binary outside the asset
 * folders. Works on the files on disk, so it does not care which version control the checkout uses.
 *
 *   npx tsx scripts/repo-check.ts [--forbid <text>]...
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKIP = new Set(['.deep', '.git', 'node_modules', 'dist', '.tmp', 'coverage', '.claude', '.claude-flow', '.swarm', '.synaptome-dev', 'test-results']);
export const BINARY_DIRS = ['site/assets/', 'branding/', 'docs/media/'];
const MAX_BINARY = 1_500_000;
export const SECRET = /(ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-ant-[A-Za-z0-9-]{20,}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[abp]-[A-Za-z0-9-]{10,}|npm_[A-Za-z0-9]{36})/;
/** A home folder of a real account: placeholders such as /home/user, C:\Users\you and <name> are fine. */
const HOME_PATH = /(?:[A-Za-z]:[\\/]+Users[\\/]+|\/Users\/|\/home\/)([A-Za-z0-9._-]+)/g;
const PLACEHOLDER = /^(you|user|username|name|me|example|alice|bob|dev|node|runner|runneradmin|someone|demo|public|default|test|x|u|owner|fixture.*)$/i;
const LINK = /!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(?:img|a|source|video)\b[^>]*?\b(?:src|href|srcset)="([^"]+)"/g;

export function trackedFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.synaptome-dev')) walk(p);
      } else if (e.isFile() && !/\.log$|^\.mcp\.json$|^\.synaptome-bridge\.json$/.test(p)) out.push(p);
    }
  };
  walk('');
  return out.sort();
}

/** Identifiers of the person and machine running the check; computed here, never written into the repository. */
export function localIdentifiers(): string[] {
  const user = os.userInfo().username;
  return user.length >= 4 && !PLACEHOLDER.test(user) ? [user] : [];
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
    if (SECRET.test(text) && !/\/test\/|repo-check/.test(f)) problems.push(`${f}: secret-like string`);
    for (const id of forbid) if (text.toLowerCase().includes(id.toLowerCase())) problems.push(`${f}: contains a personal identifier`);
    if (!/\/test\/|^tests\//.test(f)) for (const m of text.matchAll(HOME_PATH)) if (!PLACEHOLDER.test(m[1])) problems.push(`${f}: home path of an account ("${m[1]}")`);
    if (!f.endsWith('.md')) continue;
    const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
    for (const m of prose.matchAll(LINK)) {
      const target = (m[1] ?? m[2]).split(/[#?\s]/)[0];
      if (!target || /^([a-z][a-z0-9+.-]*:|\{\{|\/\/)/i.test(target)) continue;
      const to = path.posix.normalize(target.startsWith('/') ? target.slice(1) : path.posix.join(path.posix.dirname(f), decodeURI(target))).replace(/\/$/, '');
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
