/**
 * Landing page build : `site/src`, the product tokens, the mark and the pictures of the README → `site/dist/`, a static folder any
 * host can serve. SYNAPTOME_REPO_URL names another repository (a fork).
 *
 *   npx tsx scripts/site.ts
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokensCss } from '@synaptome/ui-tokens';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'site', 'src');
const out = path.join(root, 'site', 'dist');
const repo = process.env.SYNAPTOME_REPO_URL ?? 'https://github.com/GalHillel/synaptome';
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'assets'), { recursive: true });
const html = fs.readFileSync(path.join(src, 'index.html'), 'utf8').replace('{{TOKENS}}', tokensCss()).replaceAll('{{REPO}}', repo);
if (/\{\{\w+\}\}/.test(html)) throw new Error('unfilled placeholder in index.html');
fs.writeFileSync(path.join(out, 'index.html'), html);
fs.copyFileSync(path.join(src, 'site.css'), path.join(out, 'site.css'));
fs.copyFileSync(path.join(root, 'branding', 'mark.svg'), path.join(out, 'assets', 'mark.svg'));
for (const f of fs.readdirSync(path.join(root, 'docs', 'media'))) fs.copyFileSync(path.join(root, 'docs', 'media', f), path.join(out, 'assets', f));
fs.copyFileSync(createRequire(import.meta.url).resolve('@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2'), path.join(out, 'assets', 'instrument-sans.woff2'));
process.stdout.write(`site built in ${out}\n`);
