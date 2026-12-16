import fs from 'node:fs';
import path from 'node:path';

/**
 * A read-only profile of a project, from its files (plan NG, M2, arm B): which languages, frameworks and tools it
 * evidently uses, each with the file that shows it. Bounded (depth, entries, bytes read); never runs anything; skips
 * dependency, build and VCS folders. An empty or unrecognised project yields an empty profile, and then nothing is
 * placed: the profile never guesses.
 */
export interface ProjectProfile {
  /** Display names, e.g. ["JavaScript", "TypeScript", "Node.js", "Express", "Vitest"]. */
  stack: string[];
  /** Infrastructure and workflow areas, e.g. ["Docker", "Terraform", "GitHub Actions"]. */
  areas: string[];
  /** Whether the project contains source code (tests, reviews and debugging then apply). */
  hasCode: boolean;
  /** One line per detected item: what and which file shows it. */
  evidence: string[];
}

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.venv', 'venv', '__pycache__', 'target', '.next', '.nuxt', '.claude', '.idea', '.vscode', 'vendor']);
const MAX_ENTRIES = 3000;
const MAX_DEPTH = 4;
const MAX_READ = 256 * 1024;

const CODE_EXT: Record<string, string> = { '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript', '.ts': 'TypeScript', '.tsx': 'TypeScript', '.py': 'Python', '.go': 'Go', '.rs': 'Rust', '.java': 'Java', '.kt': 'Kotlin', '.cs': 'C#', '.rb': 'Ruby', '.php': 'PHP', '.swift': 'Swift', '.sql': 'SQL' };
/** package.json dependency → display name. */
const NPM: Record<string, string> = { typescript: 'TypeScript', react: 'React', next: 'Next.js', vue: 'Vue', svelte: 'Svelte', '@angular/core': 'Angular', express: 'Express', fastify: 'Fastify', '@nestjs/core': 'NestJS', vitest: 'Vitest', jest: 'Jest', mocha: 'Mocha', '@playwright/test': 'Playwright', playwright: 'Playwright', cypress: 'Cypress', prisma: 'Prisma', '@prisma/client': 'Prisma', graphql: 'GraphQL', '@modelcontextprotocol/sdk': 'MCP' };
/** Python requirement → display name. */
const PY: Record<string, string> = { fastapi: 'FastAPI', django: 'Django', flask: 'Flask', pytest: 'pytest', pydantic: 'Pydantic', sqlalchemy: 'SQLAlchemy' };

function readSmall(file: string): string {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(MAX_READ, fs.fstatSync(fd).size));
      fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

export function profileProject(dir: string): ProjectProfile {
  const files: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > MAX_DEPTH || files.length >= MAX_ENTRIES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= MAX_ENTRIES) return;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !(e.name.startsWith('.') && e.name !== '.github')) walk(path.join(d, e.name), depth + 1);
      } else if (e.isFile()) files.push(path.relative(dir, path.join(d, e.name)).replace(/\\/g, '/'));
    }
  };
  walk(dir, 0);

  const stack: string[] = [];
  const areas: string[] = [];
  const evidence: string[] = [];
  const add = (list: string[], name: string, why: string) => {
    if (list.includes(name)) return;
    list.push(name);
    evidence.push(`${name}: ${why}`);
  };
  let hasCode = false;
  for (const f of files) {
    const lang = CODE_EXT[path.extname(f).toLowerCase()];
    if (lang) {
      if (lang !== 'SQL') hasCode = true;
      add(stack, lang, f);
    }
  }
  // The root manifest and workspace manifests up to two folders deep (monorepos: packages/web/package.json).
  for (const pkgFile of files.filter((f) => f === 'package.json' || /^[^/]+\/(?:[^/]+\/)?package\.json$/.test(f))) {
    let pkg: any = {};
    try {
      pkg = JSON.parse(readSmall(path.join(dir, pkgFile)));
    } catch {
      pkg = {};
    }
    add(stack, 'JavaScript', pkgFile);
    add(stack, 'Node.js', pkgFile);
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    for (const [dep, name] of Object.entries(NPM)) if (dep in deps) add(stack, name, `${pkgFile} depends on ${dep}`);
    // Test runners named only in scripts (no dependency yet, as in a fresh project).
    const scripts = Object.values(pkg.scripts ?? {}).join(' ');
    for (const [word, name] of [['vitest', 'Vitest'], ['jest', 'Jest'], ['mocha', 'Mocha'], ['playwright', 'Playwright']] as const) if (new RegExp(`\\b${word}\\b`).test(scripts)) add(stack, name, `${pkgFile} script runs ${word}`);
  }
  if (files.includes('tsconfig.json')) add(stack, 'TypeScript', 'tsconfig.json');
  const pyManifests = files.filter((f) => /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg|requirements[^/]*\.txt|Pipfile)$/.test(f));
  for (const m of pyManifests) {
    add(stack, 'Python', m);
    const text = readSmall(path.join(dir, m)).toLowerCase();
    for (const [req, name] of Object.entries(PY)) if (new RegExp(`(^|[^a-z0-9_-])${req}([^a-z0-9_-]|$)`, 'm').test(text)) add(stack, name, `${m} lists ${req}`);
  }
  if (files.includes('go.mod')) add(stack, 'Go', 'go.mod');
  if (files.includes('Cargo.toml')) add(stack, 'Rust', 'Cargo.toml');
  for (const f of files) {
    const base = path.basename(f);
    if (f.endsWith('.tf')) add(areas, 'Terraform', f);
    if (/^Dockerfile/.test(base) || /^(docker-)?compose[^/]*\.ya?ml$/.test(base)) add(areas, 'Docker', f);
    if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)) add(areas, 'GitHub Actions', f);
    if (/\.ya?ml$/.test(f) && !f.startsWith('.github/') && /^\s*kind:\s*(Deployment|Service|StatefulSet|Ingress|DaemonSet)\b/m.test(readSmall(path.join(dir, f)))) add(areas, 'Kubernetes', f);
  }
  return { stack, areas, hasCode, evidence };
}

/** Words a pre-placed capability's name may use besides the project's own stack: general development activities. */
const ACTIVITY = new Set('patterns pattern best practices practice testing test tests unit integration e2e end review reviewer code coding clean quality debugging debug bugs security secure modules module development developer guide guidelines advanced modern backend frontend api apis rest server web ui components workflow workflows ci cd types type typing refactoring refactor error errors handling style standards tdd design architecture skill cc pro expert performance optimization deployment deploy containers container infrastructure iac manifests'.split(' '));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
/** Aliases a capability name may use for a stack item. */
const ALIAS: Record<string, string[]> = { javascript: ['js'], typescript: ['ts'], nodejs: ['node'], nextjs: ['next'], githubactions: ['github', 'actions'], kubernetes: ['k8s'], pytest: ['py'], python: ['py'] };

/**
 * Whether a capability's name is about this project: every word in it is a stack item (or alias) of the project or a
 * general development activity. "nodejs-keccak256" or "temporal-python-testing" in a plain Node.js or Python project
 * are not: they name a technology the project does not show.
 */
export function nameFitsProfile(name: string, p: ProjectProfile): boolean {
  const own = new Set<string>();
  for (const s of [...p.stack, ...p.areas]) {
    own.add(norm(s));
    for (const a of ALIAS[norm(s)] ?? []) own.add(a);
    for (const w of s.toLowerCase().split(/[^a-z0-9]+/)) if (w) own.add(w);
  }
  const words = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return words.length > 0 && words.some((w) => own.has(w) || ACTIVITY.has(w)) && words.every((w) => own.has(w) || ACTIVITY.has(w));
}

/** Developer activities phrased as tasks for the router, one per area the profile supports. */
export function profileQueries(p: ProjectProfile): string[] {
  const queries: string[] = [];
  if (p.stack.length && p.hasCode) {
    const s = p.stack.join(', ');
    // Phrased as real requests are (checked against the registry): one vague "review for bugs, security and
    // maintainability" query found nothing usable, the two specific ones find the security and clean-code skills.
    queries.push(`Implement a new feature in this ${s} project.`, `Write and fix tests for this ${s} code.`, `Do a security review of this ${s} code and fix the vulnerabilities.`, `Do a code review of this ${s} code for readability and maintainability, and refactor it.`, `Debug and fix a failing test in this ${s} project.`);
  }
  const backend = p.stack.filter((s) => ['Express', 'Fastify', 'NestJS', 'FastAPI', 'Django', 'Flask'].includes(s));
  if (backend.length) queries.push(`Build a ${backend.join(' and ')} backend service with REST API endpoints, validation and error handling.`);
  const frontend = p.stack.filter((s) => ['React', 'Next.js', 'Vue', 'Svelte', 'Angular'].includes(s));
  if (frontend.length) queries.push(`Build ${frontend.join(' and ')} UI components and pages.`);
  if (p.areas.includes('Docker')) queries.push('Write and improve the Dockerfile to containerise this application.');
  if (p.areas.includes('Terraform')) queries.push('Write and review reusable Terraform modules for this infrastructure.');
  if (p.areas.includes('Kubernetes')) queries.push('Write and review Kubernetes deployment manifests for this service.');
  if (p.areas.includes('GitHub Actions')) queries.push('Set up and fix the GitHub Actions CI workflow for this repository.');
  return queries;
}
