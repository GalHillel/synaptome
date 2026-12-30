import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Plugin, build } from 'esbuild';
import { PRODUCT } from '@synaptome/core';
import { tokensCss } from '@synaptome/ui-tokens';
import { writeThirdPartyLicenses } from './licenses';
import { fontCss } from '../apps/command-center/src/build';
import { ENCODER_FILES, ENGLISH_WORDS, HEBREW_WORDS } from '@synaptome/language';
import { mayBeNamed } from './release-name.ts';
import { sourceRevision } from './revision.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const t0 = performance.now();
mayBeNamed(PRODUCT.version, root);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'web'), { recursive: true });

const noDevtools: Plugin = {
  name: 'no-react-devtools',
  setup(b) {
    b.onResolve({ filter: /^react-devtools-core$/ }, () => ({ path: 'react-devtools-core', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default { initialize() {}, connectToDevTools() {} };' }));
  },
};

const renameBeside: Plugin = {
  name: 'rename-beside-the-cli',
  setup(b) {
    b.onResolve({ filter: /^@synaptome\/code\/rename$/ }, () => ({ path: './rename/index.mjs', external: true }));
  },
};

const cli = await build({
  entryPoints: [path.join(root, 'apps/cli/src/main.ts')],
  outfile: path.join(out, 'cli.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node24',
  tsconfig: path.join(root, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: "import { createRequire as __synaptomeRequire } from 'node:module'; const require = __synaptomeRequire(import.meta.url);" },
  external: ['esbuild'],
  alias: { 'jsonc-parser': path.join(root, 'node_modules/jsonc-parser/lib/esm/main.js') },
  plugins: [noDevtools, renameBeside],
  legalComments: 'eof',
  charset: 'utf8',
  metafile: true,
  logLevel: 'warning',
});

const codeBeside: Plugin = {
  name: 'code-beside-the-hook',
  setup(b) {
    b.onResolve({ filter: /^@synaptome\/code\/request$/ }, () => ({ path: '../code/index.mjs', external: true }));
    b.onResolve({ filter: /^@synaptome\/code\/data$/ }, () => ({ path: '../data/index.mjs', external: true }));
    b.onResolve({ filter: /^@synaptome\/output$/ }, () => ({ path: '../output/index.mjs', external: true }));
    b.onResolve({ filter: /^\.\/person-status$/ }, () => ({ path: '../status/index.mjs', external: true }));
    b.onResolve({ filter: /^\.\/placing$/ }, () => ({ path: '../placing/index.mjs', external: true }));
    b.onResolve({ filter: /^@synaptome\/(?:capsules|checks)$/ }, ({ path: name }) => ({ path: `../${name.split('/')[1]}/index.mjs`, external: true }));
  },
};

const filesBeside: Plugin = {
  name: 'files-beside-the-code',
  setup(b) {
    b.onResolve({ filter: /^\.\/project-files$/ }, () => ({ path: '../files/index.mjs', external: true }));
  },
};

const codeBundle = await build({
  entryPoints: { 'files/index': path.join(root, 'packages/code/src/project-files.ts'), 'code/index': path.join(root, 'packages/code/src/request.ts'), 'data/index': path.join(root, 'packages/code/src/first-data.ts'), 'output/index': path.join(root, 'packages/output/src/index.ts'), 'capsules/index': path.join(root, 'packages/capsules/src/index.ts'), 'checks/index': path.join(root, 'packages/checks/src/index.ts'), 'status/index': path.join(root, 'apps/cli/src/person-status.ts'), 'placing/index': path.join(root, 'apps/cli/src/placing.ts') },
  outdir: out, outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', format: 'esm', target: 'node24', minify: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  plugins: [filesBeside],
  legalComments: 'eof',
  charset: 'utf8',
  metafile: true,
  logLevel: 'warning',
});

const renameBundle = await build({
  entryPoints: [path.join(root, 'packages/code/src/rename.ts')],
  outfile: path.join(out, 'rename', 'index.mjs'),
  bundle: true, platform: 'node', format: 'esm', target: 'node24', minify: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; import { fileURLToPath as __toPath } from 'node:url'; const require = __createRequire(import.meta.url); const __filename = __toPath(import.meta.url);" },
  plugins: [filesBeside],
  legalComments: 'eof',
  charset: 'utf8',
  metafile: true,
  logLevel: 'warning',
});

const hookBundle = await build({
  entryPoints: { index: path.join(root, 'apps/cli/src/hook-main.ts') },
  outdir: path.join(out, 'hook'),
  splitting: true, chunkNames: 'chunk-[hash]', outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', format: 'esm', target: 'node24', minify: true,
  tsconfig: path.join(root, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['esbuild'],
  plugins: [codeBeside],
  legalComments: 'eof',
  charset: 'utf8',
  metafile: true,
  logLevel: 'warning',
});

const web = await build({
  entryPoints: [path.join(root, 'apps/command-center/src/main.tsx')],
  outfile: path.join(out, 'web', 'app.js'),
  bundle: true, format: 'esm', target: 'es2022', jsx: 'automatic', minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'eof',
  metafile: true,
  logLevel: 'warning',
});
fs.writeFileSync(path.join(out, 'web', 'app.css'), `${fontCss()}\n${tokensCss()}\n${fs.readFileSync(path.join(root, 'apps/command-center/src/styles.css'), 'utf8')}`);

fs.writeFileSync(
  path.join(out, `${PRODUCT.bin}.mjs`),
  `#!/usr/bin/env node
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) {
  process.stderr.write('${PRODUCT.name} needs Node.js 24 or later; this is ' + process.version + '.\\n  hint: install the current LTS from https://nodejs.org and run the command again\\n');
  process.exit(1);
}
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  const type = typeof warning === 'string' ? (typeof rest[0] === 'string' ? rest[0] : rest[0]?.type) : warning?.name;
  if (type === 'ExperimentalWarning') return;
  return emitWarning.call(process, warning, ...rest);
};
const { fileURLToPath } = await import('node:url');
process.env.${PRODUCT.envPrefix}_LAUNCHER ??= fileURLToPath(import.meta.url);
globalThis.__${PRODUCT.envPrefix}_INSTALL__ = { kind: 'package', root: fileURLToPath(new URL('.', import.meta.url)) };
const hookCall = (() => { const a = process.argv.slice(2).filter((x, i, all) => x !== '--home' && all[i - 1] !== '--home' && !x.startsWith('--home=')); return a[0] === 'hook'; })();
if (hookCall) {
  const at = process.argv.indexOf('--home');
  const home = at < 0 ? process.env.${PRODUCT.envPrefix}_HOME : process.argv[at + 1];
  const { existsSync } = await import('node:fs');
  if (home && existsSync(home)) (await import('node:module')).enableCompileCache(home + '/cache/compiled');
}
const { main } = await import(hookCall ? './hook/index.mjs' : './cli.mjs');
await main(process.argv);
`,
);

fs.cpSync(path.join(root, 'packages/service/plugin'), path.join(out, 'plugin'), { recursive: true });
for (const folder of ['encoder', 'language']) fs.mkdirSync(path.join(out, folder));
const encoder = path.join(root, 'packages/language/encoder');
const withEncoder = ENCODER_FILES.every((file) => fs.existsSync(path.join(encoder, file)));
if (withEncoder) for (const file of ENCODER_FILES) fs.copyFileSync(path.join(encoder, file), path.join(out, 'encoder', file));
for (const file of [HEBREW_WORDS, ENGLISH_WORDS]) fs.copyFileSync(path.join(root, 'packages/language/data', file), path.join(out, 'language', file));
fs.copyFileSync(path.join(root, 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm'), path.join(out, 'encoder', 'ort-wasm-simd-threaded.wasm'));

const repoPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(out, 'package.json'),
  JSON.stringify({
    name: PRODUCT.bin, version: PRODUCT.version, description: repoPkg.description, type: 'module', license: 'Apache-2.0',
    repository: repoPkg.repository, homepage: repoPkg.homepage, bugs: repoPkg.bugs,
    engines: { node: '>=24' }, bin: { [PRODUCT.bin]: `${PRODUCT.bin}.mjs` },
    files: [`${PRODUCT.bin}.mjs`, 'cli.mjs', 'hook/', 'capsules/', 'checks/', 'code/', 'data/', 'files/', 'output/', 'placing/', 'status/', 'web/', 'encoder/', 'language/', 'plugin/', 'rename/', 'build-info.json', 'README.md', 'LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.md'],
  }, null, 2) + '\n',
);
fs.copyFileSync(path.join(root, 'packaging', 'README.md'), path.join(out, 'README.md'));
for (const f of ['LICENSE', 'NOTICE']) fs.copyFileSync(path.join(root, f), path.join(out, f));

const bundled = (meta: { inputs: Record<string, { bytes: number }> }) => {
  const m = new Map<string, number>();
  for (const [file, info] of Object.entries(meta.inputs)) {
    const p = file.replace(/\\/g, '/').match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
    if (p) m.set(p[1], (m.get(p[1]) ?? 0) + info.bytes);
  }
  return m;
};
const packages = new Map([...bundled(cli.metafile!), ...bundled(hookBundle.metafile!), ...bundled(codeBundle.metafile!), ...bundled(renameBundle.metafile!)]);
const webPackages = bundled(web.metafile!);
webPackages.set('@fontsource-variable/instrument-sans', Buffer.byteLength(fontCss()));
const { commit, dirty: sourceDirty } = sourceRevision(root);
const size = (f: string) => fs.statSync(path.join(out, f)).size;
const info = {
  name: PRODUCT.name, version: PRODUCT.version, commit, sourceDirty, builtAt: new Date().toISOString(), node: '>=24',
  files: Object.fromEntries(['cli.mjs', `${PRODUCT.bin}.mjs`, 'web/app.js', 'web/app.css'].map((f) => [f, size(f)])),
  missingModels: withEncoder ? [] : ['encoder'],
  bundledPackages: Object.fromEntries([...packages].sort((a, b) => a[0].localeCompare(b[0]))),
  webBundledPackages: Object.fromEntries([...webPackages].sort((a, b) => a[0].localeCompare(b[0]))),
};
fs.writeFileSync(path.join(out, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');
const licences = writeThirdPartyLicenses(out, path.join(out, 'THIRD_PARTY_LICENSES.md'));
if (out === path.join(root, 'dist')) fs.copyFileSync(path.join(out, 'THIRD_PARTY_LICENSES.md'), path.join(root, 'THIRD_PARTY_LICENSES.md'));
process.stdout.write(`built ${out} in ${Math.round(performance.now() - t0)} ms: cli.mjs ${(info.files['cli.mjs'] / 1e6).toFixed(2)} MB, web ${((info.files['web/app.js'] + info.files['web/app.css']) / 1e3).toFixed(0)} kB, ${packages.size} npm packages bundled; licences ${JSON.stringify(licences.counts)}\n`);
