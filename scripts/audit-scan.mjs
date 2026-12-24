#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const registry = path.join(root, 'docs', 'evidence', 'audit');

export const EXCLUDED = {
  '.deep': 'version control storage',
  '.git': 'version control storage of the public copy',
  node_modules: 'dependencies, pinned by package-lock.json',
  dist: 'build output of scripts/build.ts and scripts/site.ts',
  '.tmp': 'scratch files of local runs',
  'packages/language/pack': 'built by scripts/language-pack.ts from a model with a pinned checksum',
  'packages/language/encoder': 'built by scripts/encoder-pack.py from a model with a pinned checksum',
  '.swarm': 'local state of a development tool, never tracked',
  'docs/evidence/audit': 'the audit register itself',
};

const CODE = /\.(ts|tsx|js|mjs|cjs)$/;
const BINARY = /\.(webp|png|jpg|ico|woff2|gz|tgz|bin)$/;

export const sha = (value) => createHash('sha256').update(value).digest('hex');

export function listFiles(base = root) {
  const walk = (dir) =>
    fs.readdirSync(path.join(base, dir), { withFileTypes: true }).flatMap((entry) => {
      const relative = dir ? `${dir}/${entry.name}` : entry.name;
      if (EXCLUDED[entry.name] || EXCLUDED[relative]) return [];
      return entry.isDirectory() ? walk(relative) : [relative];
    });
  return walk('').sort();
}

export function readContent(file, base = root) {
  const bytes = fs.readFileSync(path.join(base, file));
  const text = bytes.toString('utf8');
  return BINARY.test(file) || !Buffer.from(text).equals(bytes) ? bytes : text.replace(/\r\n/g, '\n');
}

function scriptKind(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  return file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
}

function nameOf(node) {
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  if (node.name) return node.name.getText();
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) return parent.name.getText();
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return parent.left.getText();
  if (ts.isExportAssignment(parent)) return 'default';
  return node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : null;
}

export function functionsOf(file, content) {
  if (file.endsWith('.py') || file.endsWith('.ps1')) return scriptFunctions(file, content);
  if (!CODE.test(file)) return [];
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.ESNext, true, scriptKind(file));
  const found = [];
  const seen = new Map();
  const visit = (node, scope) => {
    let inner = scope;
    const isClass = ts.isClassLike(node);
    if (isClass || (ts.isFunctionLike(node) && node.body)) {
      const name = nameOf(node);
      if (name !== null) {
        const qualified = [...scope, name].join('.');
        const count = (seen.get(qualified) ?? 0) + 1;
        seen.set(qualified, count);
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        found.push({ function: count > 1 ? `${qualified}#${count}` : qualified, kind: isClass ? 'class' : 'function', line, sha256: sha(node.getText(source)) });
        inner = [...scope, name];
      }
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(source, []);
  return found;
}

const openBrackets = (line) => {
  const code = line.replace(/(['"]).*?\1|#.*$/g, '');
  return (code.match(/[([{]/g)?.length ?? 0) - (code.match(/[)\]}]/g)?.length ?? 0);
};

function scriptFunctions(file, content) {
  const pattern = file.endsWith('.py') ? /^([ \t]*)(?:async )?(?:def|class) (\w+)/ : /^([ \t]*)function ([\w-]+)/i;
  const lines = content.split('\n');
  const seen = new Map();
  return lines.flatMap((text, index) => {
    const match = pattern.exec(text);
    if (!match) return [];
    const count = (seen.get(match[2]) ?? 0) + 1;
    seen.set(match[2], count);
    let end = index + 1;
    if (file.endsWith('.py')) for (let open = openBrackets(text); open > 0 && end < lines.length; end++) open += openBrackets(lines[end]);
    while (end < lines.length && (lines[end].trim() === '' || lines[end].startsWith('}') || /^[ \t]*/.exec(lines[end])[0].length > match[1].length)) end++;
    return [{ function: count > 1 ? `${match[2]}#${count}` : match[2], kind: 'function', line: index + 1, sha256: sha(lines.slice(index, end).join('\n').trimEnd()) }];
  });
}

export function packageOf(file) {
  const parts = file.split('/');
  if (['packages', 'apps', 'tests'].includes(parts[0]) && parts.length > 2) return `${parts[0]}-${parts[1]}`;
  return parts.length > 1 ? parts[0].replace(/^\./, '') : 'root';
}

export function inventory(base = root) {
  return listFiles(base).map((file) => {
    const content = readContent(file, base);
    return { file, package: packageOf(file), sha256: sha(content), functions: typeof content === 'string' ? functionsOf(file, content) : [] };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = inventory();
  const wanted = process.argv[2];
  if (wanted) {
    process.stdout.write(`${JSON.stringify(files.filter((f) => f.package === wanted || f.file.startsWith(wanted)), null, 1)}\n`);
  } else {
    const totals = new Map();
    for (const f of files) {
      const t = totals.get(f.package) ?? { files: 0, functions: 0 };
      totals.set(f.package, { files: t.files + 1, functions: t.functions + f.functions.length });
    }
    console.table(Object.fromEntries(totals));
    console.log(`${files.length} files, ${files.reduce((n, f) => n + f.functions.length, 0)} functions`);
    for (const [name, reason] of Object.entries(EXCLUDED)) console.log(`excluded ${name}: ${reason}`);
  }
}
