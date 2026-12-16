import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordVerdict, tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { BENCH_TASKS, activate, approvalOf, classifyIntent, evidenceStrategy, lexicalGraphStrategy, near, packVector, recordOutcome, renderHostContext, routeTask, runBenchmark, seedBenchmark, similarityGate, summarize } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
beforeAll(() => {
  sys = tempSystem();
  seedBenchmark(sys);
});
afterAll(() => sys.dispose());

const pick = (task: string, cfg = {}) => evidenceStrategy(sys, cfg).route(task).selected.map((s) => s.capabilityId.replace(/^b\./, ''));

describe('routing benchmark (regression thresholds)', () => {
  it('meets the precision, false-activation, context and latency thresholds on the labelled task set', () => {
    const r = runBenchmark(sys, evidenceStrategy(sys), { render: (d) => renderHostContext(sys, d).text, perCapability: (d) => renderHostContext(sys, d).perCapability });
    expect(BENCH_TASKS.length).toBeGreaterThanOrEqual(150);
    // knowing when not to activate
    expect(r.all.falseActivationRate).toBeLessThanOrEqual(0.05);
    expect(r.all.forbidViolations).toBe(0);
    expect(r.byCategory['must-not-activate'].falseActivations).toBe(0);
    expect(r.byCategory['trivial-admin-meta'].falseActivations).toBe(0);
    // being right when it does
    expect(r.all.precision).toBeGreaterThanOrEqual(0.85);
    // Recall floor is 0.80, not 0.85: the rule that lifted fixture recall to 0.92 caused false activations on the
    // real registry and was removed (docs/DECISIONS.md D-011). Correctness over always selecting something.
    expect(r.all.recall).toBeGreaterThanOrEqual(0.8);
    // the quarter of tasks never used for tuning
    expect(r.heldOut.precision).toBeGreaterThanOrEqual(0.85);
    expect(r.heldOut.forbidViolations).toBe(0);
    expect(r.heldOut.falseActivations).toBeLessThanOrEqual(1);
    // planning is not excluded as a category: substantive planning still gets capabilities
    expect(r.byCategory.planning.recall).toBeGreaterThanOrEqual(0.8);
    expect(r.byCategory.planning.precision).toBeGreaterThanOrEqual(0.85);
    // context overhead
    expect(r.injectedTokens.maxWhenNothingQualifies).toBe(0);
    expect(r.injectedTokens.max).toBeLessThanOrEqual(800);
    expect(r.injectedTokens.maxPerCapability).toBeLessThanOrEqual(300);
    // latency, in-process
    expect(r.latencyMs.p95).toBeLessThan(150);
  });

  it('is measurably better than the previous strategy at not activating', () => {
    const v1 = runBenchmark(sys, lexicalGraphStrategy(sys));
    const v2 = runBenchmark(sys, evidenceStrategy(sys));
    expect(v1.all.falseActivationRate).toBeGreaterThan(0.2); // the measured starting point
    expect(v2.all.falseActivationRate).toBeLessThan(v1.all.falseActivationRate);
    expect(v2.all.precision).toBeGreaterThan(v1.all.precision);
  });
});

describe('intent gate', () => {
  it.each([
    ['thanks', 'trivial'],
    ['yes, go ahead', 'trivial'],
    ['ok that looks good, commit it', 'trivial'],
    ['run the tests again', 'administrative'],
    ['rename the kubernetes folder to k8s', 'administrative'],
    ['add react to the list of technologies in the README', 'administrative'],
    ['what did you just change?', 'meta'],
    ['which version of postgres do we use?', 'lookup'],
    ['what does WCAG stand for?', 'lookup'],
    ['Run a WCAG accessibility audit of the signup form: contrast, focus order and labels', 'substantive'],
    ['Plan the architecture for a multi-tenant SaaS that must scale to ten thousand tenants', 'substantive'],
    ['What is the best way to design a caching layer with Redis for our catalog?', 'substantive'],
    ['Remove the duplication in the order service, extract functions and keep the behaviour under test', 'substantive'],
  ])('%s -> %s', (task, kind) => {
    expect(classifyIntent(task).kind).toBe(kind);
  });

  it('treats host housekeeping prompts as meta and ignores words that only name Synaptome itself (found in the live host proof)', () => {
    expect(classifyIntent('Below is a conversation log from a Claude Code coding session. Create a short title for it.').kind).toBe('meta');
    expect(classifyIntent('Summarize the following conversation for the session list').kind).toBe('meta');
    // also seen live: automated background-task notices reached the prompt hook and attracted unrelated capabilities
    expect(classifyIntent('<system-reminder>\n[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n<task-notification><task-id>b2</task-id><status>completed</status><summary>Background command "Approve the test step and continue the team run" completed</summary></task-notification>').kind).toBe('meta');
    expect(classifyIntent('[SYSTEM NOTIFICATION - NOT USER INPUT] background specialist run completed').kind).toBe('meta');
    // seen live: this routed to a project-memory skill on "where", "left", "off"
    expect(classifyIntent('Please continue from where you left off and fully implement the plan').kind).toBe('trivial');
    expect(classifyIntent('Keep going with the rest').kind).toBe('trivial');
    // also seen live: the request to continue came after a sentence about something else
    expect(classifyIntent("I hit my usage limit while you were working, but it has reset now. Please continue from where you left off.").kind).toBe('trivial');
    expect(classifyIntent('Continuous integration: set up GitHub Actions to run tests on every pull request').kind).toBe('substantive');
    const plain = pick('Write unit tests for the invoice total calculation, including rounding edge cases');
    const wrapped = pick('Use the synaptome MCP server for this: route the task with route_task, load what it selects with get_capability, then call record_outcome. Task: write unit tests for the invoice total calculation, including rounding edge cases');
    expect(wrapped).toEqual(plain);
  });

  it('selects nothing for a prompt that is not a task, and says why', () => {
    const d = evidenceStrategy(sys).route('rename the kubernetes folder to k8s');
    expect(d.selected).toEqual([]);
    expect(d.analysis.intent).toMatchObject({ kind: 'administrative' });
    expect(d.gaps).toEqual([]);
  });
});

describe('evidence and confidence', () => {
  it('requires the capability to be named by the task, not just to share a common word', () => {
    expect(pick('Write a short story about a lighthouse keeper who collects clocks')).toEqual([]); // "lighthouse" is a tag of a performance skill
    expect(pick('my friend works in security, what should I get him for his birthday?')).toEqual([]);
    expect(pick('Add Redis caching with sensible expiry in front of the product catalog endpoint')).toEqual(['redis-caching']);
  });

  it('keeps substantive planning, architecture and security-design tasks eligible', () => {
    expect(pick('Plan the architecture for a multi-tenant SaaS that must scale to ten thousand tenants: storage, caching, queues and failure modes')).toContain('system-design-scalability');
    expect(pick('Before we write code, do a STRIDE threat model of the payment flow: assets, trust boundaries and mitigations')).toEqual(['threat-modeling-stride']);
    expect(pick('Plan a zero-downtime migration of the users table to a new Postgres schema')).toEqual(['postgres-schema-migrations']);
  });

  it('adds a second capability only when it answers a different part of the task', () => {
    expect(pick('Write unit tests for the invoice total calculation, including rounding edge cases')).toEqual(['unit-test-writing']);
    const multi = pick('Create a FastAPI backend with OAuth login and containerize it with Docker');
    expect(multi).toEqual(expect.arrayContaining(['fastapi-service', 'auth-oauth-jwt', 'docker-containerization']));
  });

  it('returns confidence and the evidence for every selection, and honours the configured floor and limit', () => {
    const d = evidenceStrategy(sys).route('Verify the Stripe webhook signature and make the handler idempotent');
    expect(d.selected[0].confidence).toBeGreaterThanOrEqual(0.55);
    expect(d.selected[0].evidence).toEqual(expect.arrayContaining(['webhook']));
    expect(d.metrics!.ms).toBeGreaterThanOrEqual(0);
    expect(pick('Verify the Stripe webhook signature and make the handler idempotent', { minConfidence: 0.999 })).toEqual([]);
    expect(pick('Build a Next.js dashboard backed by a Postgres schema, with Playwright end-to-end tests and Redis caching and Docker', { maxCapabilities: 2 })).toHaveLength(2);
  });

  it('treats inflections as the same word but not unrelated words with a shared prefix', () => {
    expect(near('profile', 'profiling')).toBe(true);
    expect(near('containerize', 'containerization')).toBe(true);
    expect(near('test', 'tests')).toBe(true);
    expect(near('config', 'configurator')).toBe(false);
    expect(near('auth', 'authoring')).toBe(false);
    expect(near('api', 'apiary')).toBe(false);
  });
});

describe('activation and exclusion conditions', () => {
  const seed = (s: typeof sys, id: string, name: string, description: string, extra: Record<string, unknown>) => {
    const files = [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: ${description}\n---\nbody`, size: 1 }];
    const snap = writeSnapshot(s, id, files);
    upsertCapability(s, { id, name, description, kind: 'skill', domain: 'frontend', tags: [name.split('-')[0]], entryFile: 'SKILL.md', quality: { total: 90 }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' }, ...extra }, { status: 'approved', contentHash: snap.contentHash, snapshotPath: snap.snapshotPath, body: 'body' });
  };

  it('honours requires:, never: and exclusion sentences, and reports the reason', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.remotion-video', 'remotion-video', 'Create programmatic video compositions with Remotion in React', { activation: ['requires: remotion, video'], exclusion: ['never: three.js, webgl'] });
      seed(s, 'c.svelte-kit', 'svelte-kit', 'Build SvelteKit applications with routing and server load functions', { exclusion: ['Do not use for Svelte 3 legacy migration work'] });
      const route = (task: string) => evidenceStrategy(s).route(task);

      expect(route('Create a Remotion video composition with animated React captions').selected.map((x) => x.capabilityId)).toEqual(['c.remotion-video']);
      const never = route('Create a Remotion scene that embeds a three.js WebGL canvas in the composition');
      expect(never.selected).toEqual([]);
      expect(never.excluded[0].reason).toMatch(/exclusion condition/);

      expect(route('Build a SvelteKit application with routing and server load functions').selected.map((x) => x.capabilityId)).toEqual(['c.svelte-kit']);
      const sentence = route('Plan the Svelte 3 legacy migration of our SvelteKit application routing');
      expect(sentence.selected).toEqual([]);
      expect(sentence.excluded[0].reason).toMatch(/its own guidance/);
    } finally {
      s.dispose();
    }
  });

  it('counts its own trigger phrases as anchors only when the task hits two words of one phrase', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.internal-comms', 'internal-comms', 'A set of resources to help write internal communications.', { tags: ['agent-skills'], activation: ['Use this skill whenever asked to write internal communications (status reports, leadership updates, 3P updates, company newsletters, incident reports).'] });
      seed(s, 'c.browser-speed', 'browser-speed', 'Make pages fast.', { tags: ['web'], activation: ['Use when the user mentions "page load speed", "render blocking" or "critical rendering path".', 'Also trigger when choosing between WebSocket and SSE.'] });
      const route = (task: string) => evidenceStrategy(s).route(task).selected.map((x) => x.capabilityId);
      seed(s, 'c.billing-ops', 'billing-ops', 'Operate customer billing workflows: subscriptions, refunds and billing status.', { tags: ['billing'] });
      expect(route('Write a 3P status update for the leadership team about the billing migration')).toEqual(['c.internal-comms']);
      const topic = evidenceStrategy(s).route('Write a 3P status update for the leadership team about the billing migration');
      expect(topic.excluded.find((e) => e.capabilityId === 'c.billing-ops')?.reason).toMatch(/what the task is about \(billing\)/);
      expect(route('Reconcile the failed refunds in our billing subscriptions')).toEqual(['c.billing-ops']); // billing is the work here
      expect(route('Calculate the load on this steel beam and choose a section')).toEqual([]); // "load" and "choose" come from different phrases
      expect(route('Find what is render blocking and fix the page load speed of the checkout')).toEqual(['c.browser-speed']);
    } finally {
      s.dispose();
    }
  });

  it("does not learn from a model's own reports, and lowers a capability that people or checks repeatedly judged bad (M10)", () => {
    const s = tempSystem();
    try {
      seed(s, 'c.cobol-batch', 'cobol-batch', 'Write COBOL batch jobs and JCL for mainframe ledgers', {});
      const task = 'Write a COBOL batch job that reconciles the mainframe ledgers';
      const first = evidenceStrategy(s).route(task).selected[0];
      // A model reporting failure (or success) through record_outcome is a claim: nothing changes.
      for (let i = 0; i < 6; i++) {
        const a = activate(s, { capabilityId: 'c.cobol-batch', host: 'test' });
        recordOutcome(s, { activationId: a.activationId, outcome: i % 2 ? 'success' : 'failed' });
      }
      const afterClaims = evidenceStrategy(s).route(task).selected[0];
      expect(afterClaims.confidence).toBe(first.confidence);
      expect(afterClaims.score).toBe(first.score);
      // Three verdicts from a person and a check do.
      recordVerdict(s, { capabilityId: 'c.cobol-batch', verdict: 'bad', evidence: 'user-verdict' });
      recordVerdict(s, { capabilityId: 'c.cobol-batch', verdict: 'bad', evidence: 'user-verdict' });
      recordVerdict(s, { capabilityId: 'c.cobol-batch', verdict: 'bad', evidence: 'test-result' });
      const after = evidenceStrategy(s).route(task).selected[0];
      expect(after?.confidence ?? 0).toBeLessThan(first.confidence!);
      if (after) expect(after.reasons?.some((r) => /learned -0\.0\d+ from 0 good and 3 bad/.test(r))).toBe(true);
    } finally {
      s.dispose();
    }
  });

  it('learning never makes a blocked capability eligible (M10: security and policy outrank it)', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.cobol-batch', 'cobol-batch', 'Write COBOL batch jobs and JCL for mainframe ledgers', {});
      for (let i = 0; i < 10; i++) recordVerdict(s, { capabilityId: 'c.cobol-batch', verdict: 'good', evidence: 'user-verdict' });
      const task = 'Write a COBOL batch job that reconciles the mainframe ledgers';
      expect(evidenceStrategy(s).route(task).selected.map((x) => x.capabilityId)).toEqual(['c.cobol-batch']);
      s.db.run("UPDATE capabilities SET status = 'blocked' WHERE id = 'c.cobol-batch'");
      expect(evidenceStrategy(s).route(task).selected).toEqual([]);
    } finally {
      s.dispose();
    }
  });
});

describe('context sent to a host', () => {
  it('is empty when nothing qualifies and compact when something does', () => {
    const none = routeTask(sys, 'push the branch');
    expect(renderHostContext(sys, none)).toMatchObject({ text: '', tokens: 0, offered: [] });

    const d = routeTask(sys, 'Create a FastAPI backend with OAuth login and containerize it with Docker');
    const sent = renderHostContext(sys, d);
    expect(sent.offered.length).toBe(d.selected.length);
    expect(sent.tokens).toBeLessThanOrEqual(800);
    expect(sent.text).toContain(`decision #${d.id}`);
    expect(sent.text).toContain('get_capability');
    expect(sent.text).not.toContain('Detailed guidance for this capability'); // the body is never inlined
    for (const block of sent.perCapability) expect(Math.ceil(block.length / 4)).toBeLessThanOrEqual(300);
  });

  it('never exceeds the budget: capabilities that do not fit are left out and named', () => {
    const d = routeTask(sys, 'Create a FastAPI backend with OAuth login and containerize it with Docker');
    const tight = renderHostContext(sys, d, { maxTokens: 130 });
    expect(tight.tokens).toBeLessThanOrEqual(130);
    expect(tight.offered.length).toBeLessThan(d.selected.length);
    expect(tight.omitted.length + tight.offered.length).toBe(d.selected.length);
    expect(renderHostContext(sys, d, { maxTokens: 20 }).text).toBe('');
  });

  // D-069 (dogfooding): every offer in the real beta home was a capability the owner had not approved (host installs
  // made outside Synaptome), and nothing in the offer said so, so an agent told "load only approved capabilities" could
  // not tell them apart. Each offer now states its approval status.
  it('D-069: says for each capability whether the owner approved it', () => {
    const s = tempSystem();
    try {
      const files = [{ path: 'SKILL.md', content: '---\nname: x\ndescription: x\n---\nbody', size: 1 }];
      upsertCapability(s, { id: 'c.approved-one', name: 'approved-one', description: 'Write release notes from merged changes.', kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' }, { status: 'approved', ...writeSnapshot(s, 'c.approved-one', files), body: 'body' });
      upsertCapability(s, { id: 'c.host-one', name: 'host-one', description: 'Containerize applications with Docker.', kind: 'skill', domain: 'devops', entryFile: 'SKILL.md' }, { status: 'registered', origin: 'host-inventory', ...writeSnapshot(s, 'c.host-one', files), body: 'body' });
      const sel = (id: string, name: string) => ({ capabilityId: id, name, kind: 'skill' as const, role: 'x', score: 0.8, confidence: 0.8, reasons: [], installed: true, evidence: ['a', 'b'] });
      const base = { task: 't', strategy: 'lexical-graph-v2', analysis: {} as any, excluded: [], gaps: [], plan: [], id: 7 };
      const both = renderHostContext(s, { ...base, selected: [sel('c.approved-one', 'approved-one'), sel('c.host-one', 'host-one')] });
      const [approvedBlock, hostBlock] = both.perCapability;
      expect(approvedBlock).toMatch(/approved-one \[c\.approved-one\], confidence 0\.8, approved:/);
      expect(hostBlock).toMatch(/host-one \[c\.host-one\], confidence 0\.8, not approved:/);
      expect(both.text).toMatch(/Marked "not approved": installed on this host outside Synaptome; the owner has not approved it\./);
      expect(both.tokens).toBeLessThanOrEqual(800);
      // Nothing to warn about when every offer is approved.
      expect(renderHostContext(s, { ...base, selected: [sel('c.approved-one', 'approved-one')] }).text).not.toMatch(/not approved/);
      expect(approvalOf({ status: 'approved', origin: 'host-inventory' })).toEqual({ approved: true, label: 'approved (host install, reviewed by its owner)' });
      expect(approvalOf({ status: 'approved', origin: 'discovered' })).toEqual({ approved: true, label: 'approved' });
      expect(approvalOf({ status: 'registered', origin: 'host-inventory' })).toEqual({ approved: false, label: 'not approved (installed on this host outside Synaptome)' });
    } finally {
      s.dispose();
    }
  });

  it('stays within the budget for a very long prompt that mentions every domain', () => {
    const long = Array.from({ length: 60 }, (_, i) => `Section ${i}: the product needs discovery, a registry, security auditing, routing, a web dashboard with React and a terminal interface, PostgreSQL storage, Docker packaging, Kubernetes deployment, CI with GitHub Actions, tests with Playwright, documentation and a landing page.`).join('\n');
    const d = routeTask(sys, long);
    expect(d.selected.length).toBeLessThanOrEqual(4);
    expect(renderHostContext(sys, d).tokens).toBeLessThanOrEqual(800);
  });

  it('summarises at a sentence or word boundary', () => {
    expect(summarize('Short.')).toBe('Short.');
    const s = summarize(`${'A fairly long first sentence about what this capability does and when to use it.'} ${'More detail. '.repeat(40)}`, 120);
    expect(s.length).toBeLessThanOrEqual(121);
    expect(s).toMatch(/[.…]$/);
  });
});

describe('generalisation to long, realistic prompts (independent hard set: R3-R6)', () => {
  /** An approved capability, or with `as: 'host'` an unapproved host install (eligible for routing, not approved). */
  const seed = (s: ReturnType<typeof tempSystem>, id: string, name: string, description: string, extra: Record<string, unknown> = {}, as: 'approved' | 'host' = 'approved') => {
    const files = [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: ${description}\n---\nbody`, size: 1 }];
    const snap = writeSnapshot(s, id, files);
    upsertCapability(s, { id, name, description, kind: 'skill', domain: 'backend', tags: [], entryFile: 'SKILL.md', quality: { total: 90 }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' }, ...extra }, as === 'host' ? { status: 'registered', origin: 'host-inventory', body: 'body' } : { status: 'approved', contentHash: snap.contentHash, snapshotPath: snap.snapshotPath, body: 'body' });
  };
  // About 90 words: a detailed request as people write them, with incidental words ("exact", "versions", "fails").
  const longPytest = 'Write a thorough pytest suite for semver.py, which implements compare(a, b) for semantic version strings following SemVer 2.0.0 exactly. The suite must pass against the module as it is and fail if any of the numbered rules in its docstring is broken: numeric identifiers compare numerically, a pre-release version has lower precedence than the normal version, build metadata is ignored, leading zeros are rejected, and comparing returns exactly -1, 0 or 1. Use plain pytest with parametrised cases, no plugins, and keep the tests readable so a reviewer can map each case to the rule it checks.';

  it('R4: inflections match, unrelated words that share a few letters do not', () => {
    expect(near('logins', 'logistics')).toBe(false);
    expect(near('config', 'configurator')).toBe(false);
    expect(near('tests', 'testing')).toBe(true);
    expect(near('accessible', 'accessibility')).toBe(true);
    expect(near('containerize', 'containerization')).toBe(true);
  });

  it('R5/R6: in a long prompt, a capability about a product the task never names is excluded, the right one selected', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.python-testing-patterns', 'python-testing-patterns', 'Testing strategies with pytest: fixtures, parametrisation, mocking and test-driven development for Python code.');
      seed(s, 'c.temporal-python-testing', 'temporal-python-testing', 'Testing for Temporal workflows in Python with pytest.', { activation: ['Use when implementing Temporal workflow tests or debugging test failures with pytest.'] });
      seed(s, 'c.flox-environments', 'flox-environments', 'Reproducible developer environments with Flox.', { activation: ['Use when pinning exact package versions for a team or running local services with Flox.'] });
      const d = evidenceStrategy(s).route(longPytest);
      expect(d.selected.map((x) => x.capabilityId)).toEqual(['c.python-testing-patterns']);
      const why = (id: string) => d.excluded.find((e) => e.capabilityId === id)?.reason ?? '';
      expect(why('c.temporal-python-testing')).toMatch(/temporal|trigger sentences/i);
      expect(d.selected.map((x) => x.capabilityId)).not.toContain('c.flox-environments'); // excluded, or never a candidate
    } finally {
      s.dispose();
    }
  });

  it('R3: a framework named outright selects the general guide to it; naming a language does not select a guide to one aspect of it', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.fastapi-patterns', 'fastapi-patterns', 'Patterns for FastAPI services: routers, dependencies, response models and testing with TestClient.');
      seed(s, 'c.typescript-advanced-types', 'typescript-advanced-types', 'Advanced TypeScript types: generics, conditional and mapped types, template literal types.', { domain: 'engineering' });
      const fast = evidenceStrategy(s).route('In app/main.py, implement GET /items in FastAPI with keyset pagination over the in-memory list, returning a next cursor and a Link header, and add tests.');
      expect(fast.selected.map((x) => x.capabilityId)).toEqual(['c.fastapi-patterns']);
      const http = evidenceStrategy(s).route('Implement src/app.ts in TypeScript on the Node standard library: an HTTP server that serves documents with ETags and honours If-Match and If-None-Match preconditions.');
      expect(http.selected.map((x) => x.capabilityId)).not.toContain('c.typescript-advanced-types');
    } finally {
      s.dispose();
    }
  });

  it('short requests keep their behaviour: a standard described without its name still routes', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.owasp-security-review', 'owasp-security-review', 'Security review against the OWASP Top 10: injection, XSS, broken access control, SSRF.', { domain: 'security', tags: ['security', 'owasp', 'xss', 'injection'] });
      expect(evidenceStrategy(s).route('Review the upload endpoint for injection, XSS and broken access control before we ship').selected.map((x) => x.capabilityId)).toEqual(['c.owasp-security-review']);
    } finally {
      s.dispose();
    }
  });

  // D-072: between capabilities that both qualify for the same part of a task, the one its owner approved is chosen over
  // an unapproved host install. Approval never lets an unqualified capability in.
  it('D-072: prefers the owner-approved capability among equally matching ones; never adds one that does not qualify', () => {
    const s = tempSystem();
    try {
      const text = 'Write release notes and a changelog from merged pull requests, grouped by type, leading with user impact.';
      seed(s, 'c.notes-host', 'notes-host', text, { domain: 'docs', tags: ['changelog', 'release-notes'], quality: { total: 91 } }, 'host');
      seed(s, 'c.notes-approved', 'notes-approved', text, { domain: 'docs', tags: ['changelog', 'release-notes'] });
      seed(s, 'c.unrelated-approved', 'kubernetes-operator', 'Operate Kubernetes clusters with helm charts.', { domain: 'devops', tags: ['kubernetes', 'helm'] });
      const d = evidenceStrategy(s).route('Write the changelog and release notes for version 2.3 from the merged pull requests');
      expect(d.selected.map((x) => x.capabilityId)).toEqual(['c.notes-approved']);
      expect(d.excluded.find((e) => e.capabilityId === 'c.notes-host')?.reason).toMatch(/adds nothing|duplicates/);
    } finally {
      s.dispose();
    }
  });

  // D-071, found dogfooding (D-068 evidence, real registry): "Write Vitest tests for the function that checks whether a
  // capability is approved before install" selected nasiko-control-plane (0.747) because its trigger phrase "check
  // whether it is present" was hit by "checks" and "whether": a function word anchored a capability the task never names.
  it('D-071: a function word ("whether") is never evidence; the capability still routes for its own subject', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.nasiko-control-plane', 'nasiko-control-plane', 'Manage the experimental Nasiko CLI lifecycle through ECC — read-only status checks, consent-gated install of the pinned qualified version with dry-run preview, and ownership-checked uninstall, under explicit telemetry and secrets boundaries.', {
        domain: 'ai',
        tags: ['plugin-skill'],
        activation: ['Use when the user asks to install, inspect, or remove the Nasiko CLI or check whether it is present.'],
      });
      const wrong = evidenceStrategy(s).route('Write Vitest tests for the function that checks whether a capability is approved before install.');
      expect(wrong.selected.map((x) => x.capabilityId)).not.toContain('c.nasiko-control-plane');
      const right = evidenceStrategy(s).route('Check whether the Nasiko CLI is present, and install the pinned Nasiko version with a dry-run preview first.');
      expect(right.selected.map((x) => x.capabilityId)).toContain('c.nasiko-control-plane');
    } finally {
      s.dispose();
    }
  });

  // D-068, found dogfooding on the real 1,015-capability registry: "approved" and "approval" are two forms of one word
  // (near() says so), but each counted as its own piece of evidence, so an ordinary engineering task that said both
  // incidentally passed "one word is never enough" and selected operator-approval-loop (0.777 on the real registry).
  it('D-068: two forms of one word are one word of evidence; incidental approval words select nothing, real approval loops still route', () => {
    const s = tempSystem();
    try {
      // As in the real registry: "operator" and "loop" are common words there (45 and 35 capabilities), so only
      // "approval" is distinctive in the name; the fillers recreate that without matching any task below.
      for (let i = 0; i < 12; i++) {
        seed(s, `c.filler-operator-${i}`, `cluster-operator-${i}`, `Kubernetes operator ${i}: a reconciliation loop for custom resources in namespace ${i}.`, { domain: 'devops' });
      }
      seed(s, 'c.operator-approval-loop', 'operator-approval-loop', 'Operator approval contract with internal filing notices for agent-drafted outbound messages, hashed drafts, epoch-keyed decisions, durable delivery claims and receipts, and a pre-draft baseline gate.', {
        domain: 'ai',
        tags: ['plugin-skill'],
        activation: ['Use when an agent drafts messages to external counterparties and a human operator must approve, reject, or steer each send before it leaves.'],
      });
      const route = (t: string) => evidenceStrategy(s).route(t);
      const incidental = [
        'The owner approved the plan; implement the parser fix and update the approval queue in the ledger.',
        'Approval is still pending, but once approved, add retry logic to the HTTP client with tests.',
        'Fix the release script; it needs approval and the tag must be approved by CI before upload.',
        'Refactor the config loader. Approved by the owner; the approval is recorded in the ledger.',
      ];
      for (const t of incidental) {
        const d = route(t);
        expect(d.selected.map((x) => x.capabilityId), t).not.toContain('c.operator-approval-loop');
        expect(d.excluded.find((e) => e.capabilityId === 'c.operator-approval-loop')?.reason, t).toMatch(/one word is never enough/);
      }
      // Legitimate approval-workflow routing is preserved.
      for (const t of [
        'Set up an operator approval loop so a human must approve, reject or steer each outbound email our agent drafts before it is sent to customers.',
        'Our agent drafts messages to external counterparties; add a gate where an operator approves each send, with hashed drafts and delivery receipts.',
        'Design an approval contract for agent-drafted outbound messages: the operator must approve or reject every send before it leaves.',
      ]) {
        expect(route(t).selected.map((x) => x.capabilityId), t).toContain('c.operator-approval-loop');
      }
      // Evidence lists one form per word.
      const legit = route('Set up an operator approval loop so a human must approve, reject or steer each outbound email our agent drafts before it is sent to customers.');
      const ev = legit.selected.find((x) => x.capabilityId === 'c.operator-approval-loop')!.evidence ?? [];
      expect(ev.filter((w) => /^approv/.test(w))).toHaveLength(1);
    } finally {
      s.dispose();
    }
  });
});

describe('similarity gate (D-039)', () => {
  const seed = (s: ReturnType<typeof tempSystem>, id: string, name: string, description: string) => {
    const files = [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: ${description}\n---\nbody`, size: 1 }];
    const snap = writeSnapshot(s, id, files);
    upsertCapability(s, { id, name, description, kind: 'skill', domain: 'backend', tags: [name.split('-')[0]], entryFile: 'SKILL.md', quality: { total: 90 }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } }, { status: 'approved', contentHash: snap.contentHash, snapshotPath: snap.snapshotPath, body: 'body' });
  };
  const vec = (s: ReturnType<typeof tempSystem>, id: string, v: number[]) => s.db.run('INSERT INTO capability_embeddings (capability_id, model, text_hash, dim, vector, created_at) VALUES (?,?,?,?,?,?)', id, 'm', 'h', v.length, packVector(v), new Date().toISOString());

  it('drops a selection whose meaning is far from the task, keeps a close one and one not yet indexed, and stores why', () => {
    const s = tempSystem();
    try {
      seed(s, 'c.fastapi-patterns', 'fastapi-patterns', 'Patterns for FastAPI services: routers, dependencies, response models.');
      seed(s, 'c.python-testing', 'python-testing', 'Testing Python code with pytest: fixtures and parametrisation.');
      seed(s, 'c.python-packaging', 'python-packaging', 'Packaging Python libraries with pyproject and wheels.');
      vec(s, 'c.fastapi-patterns', [1, 0, 0]);
      vec(s, 'c.python-testing', [0, 1, 0]);
      const task = 'Build a FastAPI service in Python with pytest tests and packaging for the routers and response models.';
      const before = evidenceStrategy(s).route(task).selected.map((x) => x.capabilityId);
      expect(before).toEqual(expect.arrayContaining(['c.fastapi-patterns', 'c.python-testing']));
      const d = routeTask(s, task, { origin: 'test', filter: (x) => similarityGate(s, x, [0.9, 0.1, 0], { model: 'm', minSimilarity: 0.35 }).decision });
      const ids = d.selected.map((x) => x.capabilityId);
      expect(ids).toContain('c.fastapi-patterns');
      expect(ids).not.toContain('c.python-testing');
      expect(d.excluded.find((e) => e.capabilityId === 'c.python-testing')?.reason).toMatch(/meaning check: similarity 0\.11 is below 0\.35/);
      if (before.includes('c.python-packaging')) expect(d.selected.find((x) => x.capabilityId === 'c.python-packaging')?.reasons.join(' ')).toMatch(/not indexed yet/);
      const stored = s.db.get<{ selected: string; excluded: string }>('SELECT selected, excluded FROM route_decisions WHERE id = ?', d.id)!;
      expect(JSON.parse(stored.selected).map((x: any) => x.capabilityId)).not.toContain('c.python-testing');
      expect(stored.excluded).toMatch(/meaning check/);
    } finally {
      s.dispose();
    }
  });
});
