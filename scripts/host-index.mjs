import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'hosts'));
for (const dir of ['manifests', 'evidence']) {
  const files = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.json')).sort();
  const id = (f) => `h_${f.replace(/\.json$/, '').replace(/\W/g, '_')}`;
  fs.writeFileSync(path.join(root, dir, 'index.ts'), `${files.map((f) => `import ${id(f)} from './${f}';\n`).join('')}\nexport default [${files.map(id).join(', ')}] as unknown[];\n`);
  process.stdout.write(`${dir}: ${files.length}\n`);
}
