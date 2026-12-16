import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClaudeRoot, syn, tempDir } from './harness';

// Optional meaning check (plan NG, M2, D-039). Expectations: nothing is downloaded without an explicit --yes, and the
// confirmation says exactly what would be; with the add-on enabled, selections below the similarity threshold are
// dropped and the decision records why; without a usable add-on the hook and `route` behave exactly as before.
// SYNAPTOME_SEMANTIC_TEST_EMBEDDER=1 replaces the model with a deterministic word-hash embedder (no runtime, no model).

const SKILLS = [
  { name: 'fastapi-patterns', description: 'Patterns for FastAPI services: routers, dependencies, response models and validation for Python web APIs.' },
  { name: 'python-testing-patterns', description: 'Testing Python code with pytest: fixtures, parametrisation, mocking and coverage.' },
];
const TASK = 'Build a FastAPI service with routers and response models, and write pytest tests with fixtures for it.';
const test = { SYNAPTOME_SEMANTIC_TEST_EMBEDDER: '1' };

function setup() {
  const home = tempDir('home');
  const claudeRoot = fakeClaudeRoot(SKILLS);
  expect(syn(home, ['--json', 'inventory'], { claudeRoot }).code).toBe(0);
  return { home, claudeRoot };
}

describe('meaning check (semantic add-on)', () => {
  it('enable lists what it would download and changes nothing without --yes', () => {
    const { home } = setup();
    const r = syn(home, ['semantic', 'enable']);
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/@xenova\/transformers@2\.17\.2/);
    expect(r.err).toMatch(/all-MiniLM-L6-v2 at 751bff3 from huggingface\.co: 4 files, 23\.7 MB/);
    expect(fs.existsSync(path.join(home, 'models'))).toBe(false);
    expect(fs.existsSync(path.join(home, 'addons'))).toBe(false);
    expect(syn(home, ['--json', 'semantic', 'status']).json).toMatchObject({ enabled: false, runtime: 'not installed', indexed: 0 });
  });

  it('with the add-on enabled, a selection below the threshold is dropped and the decision says why', () => {
    const { home, claudeRoot } = setup();
    const e = syn(home, ['--json', 'semantic', 'enable', '--yes'], { env: test, claudeRoot });
    expect(e.code, e.err).toBe(0);
    expect(e.json).toMatchObject({ enabled: true });
    expect(e.json.indexed).toBe(e.json.routable);
    // By default only prompts of 60+ words are checked: a short request keeps its selections untouched.
    const short = syn(home, ['--json', 'route', TASK], { env: test, claudeRoot });
    expect(short.json.selected.length).toBeGreaterThan(0);
    expect(short.json.selected.every((s: any) => !s.reasons.some((r: string) => /meaning check/.test(r)))).toBe(true);
    expect(syn(home, ['config', 'set', 'routing.semanticGate.minWords', '1']).code).toBe(0);

    const loose = syn(home, ['--json', 'route', TASK], { env: test, claudeRoot });
    expect(loose.json.selected.length).toBeGreaterThan(0);
    expect(loose.json.selected.every((s: any) => s.reasons.some((r: string) => /meaning check: similarity/.test(r)))).toBe(true);

    expect(syn(home, ['config', 'set', 'routing.semanticGate.minSimilarity', '0.99']).code).toBe(0);
    const strict = syn(home, ['--json', 'route', TASK], { env: test, claudeRoot });
    expect(strict.json.selected).toEqual([]);
    expect(strict.json.excluded.some((x: any) => /meaning check: similarity .* is below 0\.99/.test(x.reason))).toBe(true);

    // The prompt hook applies the same check.
    const hook = syn(home, ['hook', 'user-prompt'], { input: JSON.stringify({ session_id: 's', prompt: TASK }), env: test, claudeRoot });
    expect(hook.code).toBe(0);
    expect(hook.out).toBe('');
  });

  it('when the add-on is not usable, routing and the hook behave exactly as without it', () => {
    const { home, claudeRoot } = setup();
    const before = syn(home, ['--json', 'route', TASK], { claudeRoot }).json.selected.map((s: any) => s.capabilityId);
    expect(before.length).toBeGreaterThan(0);
    // Turned on, but no runtime and no model installed (no test embedder): fail open.
    expect(syn(home, ['config', 'set', 'routing.semanticGate.enabled', 'true']).code).toBe(0);
    expect(syn(home, ['config', 'set', 'routing.semanticGate.minWords', '1']).code).toBe(0);
    const after = syn(home, ['--json', 'route', TASK], { claudeRoot });
    expect(after.code).toBe(0);
    expect(after.json.selected.map((s: any) => s.capabilityId)).toEqual(before);
    const hook = syn(home, ['hook', 'user-prompt'], { input: JSON.stringify({ session_id: 's', prompt: TASK }), claudeRoot });
    expect(hook.code).toBe(0);
    expect(JSON.parse(hook.out).hookSpecificOutput.additionalContext).toContain(SKILLS[0].name);
    expect(fs.readFileSync(path.join(home, 'logs', 'hook.log'), 'utf8')).toMatch(/meaning check skipped: semantic add-on runtime is not installed/);
  });
});
