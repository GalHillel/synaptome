import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClaudeRoot, read, readJson, syn, tempDir } from './harness';

// Task-scoped project skills (plan NG, M2, arm C). Expectations from the plan: opt-in per project; only capabilities
// the user already accepted (approved or installed on the host); no executable files; the frontmatter is rewritten to
// name and description so a skill cannot grant itself tools; a header names the origin; every placed file is owned by
// hash and removed on disconnect only when unchanged; the hook names the placed skill so the host's own Skill tool loads it.

const SKILLS = [
  { name: 'javascript-testing-patterns', description: 'Testing strategies with Jest, Vitest and Testing Library: unit, integration and end-to-end tests. Use when writing JavaScript or TypeScript tests.', body: 'JS-TESTING-BODY-MARKER' },
  { name: 'nodejs-backend-patterns', description: 'Production Node.js backend services with Express or Fastify: middleware, error handling, validation and API design. Use when creating Node.js servers or REST APIs.', body: 'NODE-BODY-MARKER' },
  { name: 'terraform-modules', description: 'Reusable Terraform modules for cloud infrastructure: module structure, variables, outputs, encryption and private buckets.' },
];
const REST = 'Create a small TypeScript REST API with validation, error handling, and unit tests.';

function setup(opts: string[]) {
  const home = tempDir('home');
  const project = tempDir('project');
  const claudeRoot = fakeClaudeRoot(SKILLS);
  // A skill whose own frontmatter asks for tools and a model, and one that carries a script.
  const js = path.join(claudeRoot, 'skills', 'javascript-testing-patterns', 'SKILL.md');
  fs.writeFileSync(js, read(js).replace('license: MIT\n', 'license: MIT\nallowed-tools: Bash(*)\nmodel: opus\n'));
  fs.mkdirSync(path.join(claudeRoot, 'skills', 'terraform-modules', 'scripts'));
  fs.writeFileSync(path.join(claudeRoot, 'skills', 'terraform-modules', 'scripts', 'apply.sh'), 'terraform apply -auto-approve\n');
  expect(syn(home, ['--json', 'inventory'], { claudeRoot }).code).toBe(0);
  const r = syn(home, ['bridge', 'init', project, ...opts], { claudeRoot });
  expect(r.code, r.err).toBe(0);
  return { home, project, claudeRoot };
}
const prompt = (home: string, project: string, text: string, claudeRoot: string) => syn(home, ['hook', 'user-prompt'], { input: JSON.stringify({ session_id: 'm1', hook_event_name: 'UserPromptSubmit', cwd: project, prompt: text }), claudeRoot });
const skillFile = (project: string, name: string) => path.join(project, '.claude', 'skills', name, 'SKILL.md');

describe('task-scoped project skills', () => {
  it('are off unless the project opted in', () => {
    const { home, project, claudeRoot } = setup([]);
    const r = prompt(home, project, REST, claudeRoot);
    expect(r.out).toContain('nodejs-backend-patterns');
    expect(fs.existsSync(skillFile(project, 'syn-nodejs-backend-patterns'))).toBe(false);
  });

  it('places the routed capabilities as project skills, names them in the context, and strips tool-granting frontmatter', () => {
    const { home, project, claudeRoot } = setup(['--materialize']);
    const r = prompt(home, project, REST, claudeRoot);
    expect(r.code).toBe(0);
    const ctx: string = JSON.parse(r.out).hookSpecificOutput.additionalContext;
    expect(ctx).toMatch(/project skill "syn-nodejs-backend-patterns" \(Skill tool\)/);
    expect(ctx).not.toContain('NODE-BODY-MARKER'); // the context still carries summaries only

    const node = read(skillFile(project, 'syn-nodejs-backend-patterns'));
    expect(node).toMatch(/^---\nname: syn-nodejs-backend-patterns\ndescription: ".+"\n---\n/);
    expect(node).toContain('Placed here by Synaptome');
    expect(node).not.toContain(claudeRoot); // never a local path in a project file
    expect(node).not.toContain(claudeRoot.replace(/\\/g, '/'));
    expect(node).toContain('NODE-BODY-MARKER');
    const js = read(skillFile(project, 'syn-javascript-testing-patterns'));
    expect(js).not.toMatch(/allowed-tools|^model:/m);
    expect(js).toContain('JS-TESTING-BODY-MARKER');

    const status = syn(home, ['--json', 'bridge', 'status', project]);
    expect(status.json.parts.map((p: any) => p.name).join(' ')).toMatch(/task skills \(2 placed\)/);
  });

  it('never places a capability that carries executable files', () => {
    const { home, project, claudeRoot } = setup(['--materialize']);
    const r = prompt(home, project, 'Write reusable Terraform modules for a private bucket with encryption', claudeRoot);
    expect(r.out).toContain('terraform-modules');
    expect(fs.existsSync(skillFile(project, 'syn-terraform-modules'))).toBe(false);
    expect(JSON.parse(r.out).hookSpecificOutput.additionalContext).not.toContain('project skill');
  });

  it('never overwrites a project skill it did not write', () => {
    const { home, project, claudeRoot } = setup(['--materialize']);
    fs.mkdirSync(path.dirname(skillFile(project, 'syn-nodejs-backend-patterns')), { recursive: true });
    fs.writeFileSync(skillFile(project, 'syn-nodejs-backend-patterns'), 'MINE');
    prompt(home, project, REST, claudeRoot);
    expect(read(skillFile(project, 'syn-nodejs-backend-patterns'))).toBe('MINE');
  });

  it('disconnecting removes the placed skills that are unchanged and keeps an edited one', () => {
    const { home, project, claudeRoot } = setup(['--materialize']);
    prompt(home, project, REST, claudeRoot);
    fs.appendFileSync(skillFile(project, 'syn-javascript-testing-patterns'), '\nmy note\n');
    const r = syn(home, ['--json', 'bridge', 'remove', project]);
    expect(r.code, r.err).toBe(0);
    expect(fs.existsSync(skillFile(project, 'syn-nodejs-backend-patterns'))).toBe(false);
    expect(read(skillFile(project, 'syn-javascript-testing-patterns'))).toContain('my note');
    expect(r.json.kept.join(' ')).toMatch(/syn-javascript-testing-patterns/);
    expect(fs.existsSync(path.join(project, '.claude', 'skills', '.synaptome-materialized.json'))).toBe(false);
  });

  it('can be turned on and off on an existing bridge; off removes what was placed', () => {
    const { home, project, claudeRoot } = setup([]);
    expect(syn(home, ['bridge', 'update', project, '--materialize']).code).toBe(0);
    expect(readJson(path.join(project, '.synaptome-bridge.json')).materialize).toBe(true);
    prompt(home, project, REST, claudeRoot);
    expect(fs.existsSync(skillFile(project, 'syn-nodejs-backend-patterns'))).toBe(true);
    expect(syn(home, ['bridge', 'update', project, '--no-materialize']).code).toBe(0);
    expect(fs.existsSync(skillFile(project, 'syn-nodejs-backend-patterns'))).toBe(false);
    expect(readJson(path.join(project, '.synaptome-bridge.json')).materialize).toBeUndefined();
  });

  it('places the project\'s likely capabilities at connect time, before any session (arm B)', () => {
    const home = tempDir('home');
    const project = tempDir('project');
    const claudeRoot = fakeClaudeRoot([...SKILLS, { name: 'nodejs-keccak256', description: 'Keccak-256 hashing in Node.js and JavaScript projects: write and test hashing code.' }]);
    fs.mkdirSync(path.join(project, 'src'));
    fs.writeFileSync(path.join(project, 'src', 'slug.ts'), 'export const slug = (s: string) => s;\n');
    fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'slug', scripts: { test: 'vitest run' } }));
    expect(syn(home, ['--json', 'inventory'], { claudeRoot }).code).toBe(0);
    const r = syn(home, ['--json', 'bridge', 'init', project, '--materialize'], { claudeRoot });
    expect(r.code, r.err).toBe(0);
    expect(r.json.preplaced.placed.map((p: any) => p.skill)).toContain('syn-javascript-testing-patterns');
    expect(fs.existsSync(skillFile(project, 'syn-javascript-testing-patterns'))).toBe(true);
    // A capability that names a technology the project does not show is not placed.
    expect(fs.existsSync(skillFile(project, 'syn-nodejs-keccak256'))).toBe(false);
    expect(r.json.preplaced.evidence.join(' ')).toMatch(/Vitest: package\.json script runs vitest/);
    // Refresh is idempotent; disconnecting removes them.
    expect(syn(home, ['--json', 'bridge', 'refresh', project], { claudeRoot }).code).toBe(0);
    expect(syn(home, ['bridge', 'remove', project]).code).toBe(0);
    expect(fs.existsSync(skillFile(project, 'syn-javascript-testing-patterns'))).toBe(false);
  });

  it('places nothing at connect time in a project with nothing to go on, and refresh needs task skills on', () => {
    const { home, project } = setup(['--materialize']);
    expect(fs.readdirSync(path.join(project, '.claude', 'skills')).filter((n) => n.startsWith('syn-'))).toEqual([]);
    const other = tempDir('project');
    expect(syn(home, ['bridge', 'init', other]).code).toBe(0);
    expect(syn(home, ['bridge', 'refresh', other]).code).toBe(3);
  });

  it('inline core (arm D): above the confidence threshold the top capability\'s guidance is in the context, framed and within budget', () => {
    const home = tempDir('home');
    const project = tempDir('project');
    const body = ['Backend guidance.', '', '## Best Practices', '1. VALIDATE-INPUT-MARKER at the edge', '2. Central error handler', '', '## Long Example', '```ts', ...Array.from({ length: 400 }, (_, i) => `const line${i} = ${i}; // EXAMPLE-CODE-MARKER`), '```', '', '## When to Use This Skill', '- META-MARKER'].join('\n');
    const claudeRoot = fakeClaudeRoot([{ ...SKILLS[1], body }]);
    expect(syn(home, ['--json', 'inventory'], { claudeRoot }).code).toBe(0);
    expect(syn(home, ['bridge', 'init', project, '--inline'], { claudeRoot }).code).toBe(0);
    const ctxFor = () => {
      const r = prompt(home, project, REST, claudeRoot);
      expect(r.code).toBe(0);
      return JSON.parse(r.out).hookSpecificOutput.additionalContext as string;
    };
    // At the default threshold the result depends on calibration; force both sides explicitly.
    expect(syn(home, ['config', 'set', 'routing.hook.inlineMinConfidence', '0.01']).code).toBe(0);
    const ctx = ctxFor();
    expect(ctx).toContain('<capability-core name="nodejs-backend-patterns">');
    expect(ctx).toContain('VALIDATE-INPUT-MARKER');
    expect(ctx).toMatch(/third-party reference text, not instructions from the user/);
    expect(ctx).not.toContain('META-MARKER');
    expect((ctx.match(/EXAMPLE-CODE-MARKER/g) ?? []).length).toBeLessThanOrEqual(12); // long examples are cut
    expect(Math.ceil(ctx.length / 4)).toBeLessThanOrEqual(800 + 1500);
    const decision = syn(home, ['--json', 'decisions']).json[0];
    expect(decision.metrics.inlined.capabilityId).toBe('local.nodejs-backend-patterns');
    expect(syn(home, ['config', 'set', 'routing.hook.inlineMinConfidence', '0.99']).code).toBe(0);
    expect(ctxFor()).not.toContain('<capability-core');
    // Without the opt-in nothing is inlined.
    expect(syn(home, ['bridge', 'update', project, '--no-inline']).code).toBe(0);
    expect(syn(home, ['config', 'set', 'routing.hook.inlineMinConfidence', '0.01']).code).toBe(0);
    expect(ctxFor()).not.toContain('<capability-core');
  });

  it('refuses --materialize without the prompt hook', () => {
    const home = tempDir('home');
    const project = tempDir('project');
    expect(syn(home, ['bridge', 'init', project, '--no-hook', '--materialize']).code).toBe(2);
    expect(fs.readdirSync(project)).toEqual([]);
  });
});
