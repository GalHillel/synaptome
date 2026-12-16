# Next session — exact resume point

Read in this order: this file, `docs/MASTER_PLAN_NG.md` (approved next-generation plan, milestones M0–M13),
`docs/DECISIONS.md` (D-032 onward), `docs/ACCEPTANCE_MATRIX.md`, `docs/PROGRESS.md`.

## RESUME HERE (2026-11-20): autonomy branch `autonomy/policy-engine`: fix D-078 items 1-4 (tests first), then a 4th independent verification

- D-076 and D-077 fixes are committed (`4afbed2`, `cc83df9`); the third review found D-078 (open): bootstrap places host
  skills outside policy, nested node_modules, revocation by exact hash only, CLI workflow approve and install --real
  not owner-gated. NO-GO for real-host autonomous testing until fixed and re-verified.

## Update (2026-11-19, late): autonomous policy engine on branch `autonomy/policy-engine` (D-075; not merged)

- Design, boundary, evidence and readiness: `docs/AUTONOMY.md`. Engine `packages/acquisition/src/autonomy.ts`; one
  authorization rule `packages/core/src/authority.ts` (closes S11 and S17); CLI `synaptome autonomy`; Web "Autonomous
  Operations"; TUI "Autonomy". CI 8/8 (574, 47). Real-registry dry run: 319 allow, 662 quarantine, 14 deny.
- Next: independent review of the boundary; owner budget for the A/B/C sessions; move the data-gate fixture to the owner
  channel. beta.2 candidate and its evidence stay on `hardening/beta2-readiness`, untouched.

## Update (2026-11-19, night): release hardening — 0.3.0-beta.2 candidate (branch `hardening/beta2-readiness`)

- **Report:** `docs/internal/release-2026-11-19/` (readiness, security review, evaluation baseline, evidence).
- **Candidate:** `.tmp/release/0.3.0-beta.2/synaptome-0.3.0-beta.2.tgz`.
  - sha256 `0a625e14…254b`, from `f5085ae`, built in a clean clone, reproducible.
  - Gates 22/22 from 0.2.0, 0.2.1 and beta.1. Data gate 22/22 (from 0.2.1) and 27/27 (from beta.1, plus a read-only
    real-home copy). Smoke 49/49 (fixture v1). CI 8/8.
- **D-074:**
  - approved host installs fail closed;
  - build provenance (full commit, `sourceDirty`);
  - the gate refuses a same-version "upgrade";
  - smoke fixture v1 with preconditions;
  - version 0.3.0-beta.2.
- **Recommendation:** GO for a local beta.2 candidate. NO-GO for publishing until S11 is closed (the Command Center API
  can approve a host install for any local process: make approval CLI-only by default; the owner's decision), then
  re-gate.
- **Next:**
  - S11 (needs the owner's go);
  - sealed set 4 authored independently;
  - the `oracle` arm in `host-bench.ts`;
  - approval of the $8 A/B/C pilot.
- **Untouched:** the dev-home TDD approval stays suspended (ledger #2). Nothing was approved.

## Update (2026-11-19, evening): merged; gaps fixed (D-072, D-073)

- **Merge:** `rebrand/synaptome` was fast-forwarded to `40cb9f3` (D-068 to D-071) in the main checkout, at the
  owner's request. Nothing is pushed.
- **D-072:** an approved capability wins between qualifying ones; selection is otherwise unchanged.
- **D-073:**
  - Plugin skills carry their plugin's LICENSE: compatible licences 131 → 438 on the real inventory.
  - `plugin.json` claims are shown as unverified.
  - Security defect fixed: a host skill that changed after it was indexed was never audited again. It now is, and a
    rejection survives re-indexing.
  - The TUI takes a licence reason.
- **Owner action pending:** the TDD approval in `.synaptome-dev` was suspended by the new fingerprint (ledger #2).
  Re-approve, if wanted, with `synaptome review superpowers.test-driven-development`; no licence acceptance is needed
  now.
- **Release smoke on a locally packed `dist`** (`npm pack ./dist`; nothing published):
  - 49/49 with a REST API skill set: nodejs-backend-patterns, javascript-testing-patterns, typescript-advanced-types,
    api-sdk-generator, api-design-principles, test-driven-development.
  - A first run with only test-driven-development and backend-architect gave 43/49. Its 6 failures all follow from
    "no fitting capability for the REST API task": a fixture choice, not a regression.
- **Before any beta:**
  - Re-run `scripts/release-gate.mjs` (upgrade from 0.2.0 and 0.2.1) on the rebuilt tarball.
  - Routing recall needs a fourth sealed set.

## Update (2026-11-19, later): D-070 and D-071 on `dogfood/first-task`

- **D-070:** owner review and approval of host installs.
  - `synaptome review <id>`, then `synaptome approve <id> --fingerprint …` at an interactive terminal, and
    `synaptome revoke`. Web: the Review tab; TUI: the Review and Approve actions.
  - Bound to the fingerprint and served from a snapshot. Any change suspends it. No migration.
- **One skill approved, by the owner, in `.synaptome-dev`:** `superpowers.test-driven-development`.
  - Loaded as activation #1 and applied to D-071 ("whether" is a stop word).
  - Evidence: `docs/evidence/ng-2/host-approval-dogfood.md`. CI 8/8 (560, 47).
- **Commits:**
  - `753c7d8` D-068;
  - `97f02c3` D-069;
  - `f1331ab` D-070;
  - the D-071 and evidence commit.
- **Not pushed or merged.** Integration into `rebrand/synaptome` and any beta release are the owner's decision.
- **Follow-ups:**
  - plugin licence and repository inheritance in the review;
  - a TUI licence input;
  - routing should prefer approved capabilities, and missed the TDD skill for a test-first task;
  - inflected weak words.

## Update (2026-11-19): first dogfooding cycle (branch `dogfood/first-task`, worktree `Synaptome-Dogfood`)

- **D-068:** routing counted "approved" and "approval" as two strong words, so incidental approval words selected
  `operator-approval-loop`.
  - Fixed in `packages/router/src/v2.ts`, with regression test `D-068`.
  - Evidence: `docs/evidence/ng-2/approval-word-forms.md`.
  - CI 8/8. The benchmark and the real-registry hard, sealed and validation selections are unchanged.
- **Synaptome usage:** 6 capabilities offered, 0 loaded.
  - The beta home has 0 approved capabilities (995 registered, 20 blocked), so none was loaded.
  - Outcomes recorded on decisions #2 and #3; they are stored as reported.
- **Still open (negative results in the evidence note):**
  - `counterparty-channel-discipline` on "routing … approval": trigger-phrase word-sense collision.
  - `ai-loop` on "approved … implement".
  - `operator-approval-loop` for a business approval workflow.
  - `nasiko-control-plane` on function words.
- **Next candidate (done the same day as D-069):** every offer now says "approved" or "not approved".
  - Covered: hook context, MCP `route_task` (`approved`, `approval`), the `get_capability` notice and the MCP
    instructions (no longer "vetted").
  - Selection is unchanged. Real-registry offers cost about 28 more tokens on average (172 → 200), well inside the
    800 limit.
- **Found (owner decision, approval queue):** a host install cannot be approved, because `approve` refuses
  inventory entries.
  - So the beta home can never offer an approved capability.
  - Choose: acquire through `synaptome evaluate`, or add an owner review path for host installs.
- **Owner-only:** the release decisions below are unchanged.

## Update (2026-11-18, evening): 0.2.1 is published

- `synaptome@0.2.1` is npm `latest`. Its bytes are identical to the gated tarball (sha256 `cc8a0b8f…9b3a`).
- GitHub `main` and tag `v0.2.1` are at `5cd64ee`, with a pre-release and the tarball attached.
- `next` is 0.2.1 too (moved by the owner).
- Next release: 0.3.0-beta.1 as `next`.
  - Build its public commit from `rebrand/synaptome` on top of `5cd64ee`, following the same runbook.
  - Rebuild and re-gate its tarball if anything changed since `6d56a95`.

## State (2026-11-18, release validation): two release tracks ready, nothing published

- **Track A, 0.2.1 security hotfix:**
  - Branch `release/0.2.1-hotfix`. The tarball is built from `3c6c23f`; a later docs commit is not in it.
  - Gate 25/25: upgrade from npm 0.2.0 with its own `upgrade`, remove, rollback, real-home copy, clean install.
  - The old candidate (`623a6cb`/`f561076`) lacks D-057 and D-062 and the D-064 licence files. It must not be
    published.
- **Track B, 0.3.0-beta.1:** this branch at `6d56a95`.
  - Gates: 25/25 from 0.2.0, 21/21 from the 0.2.1 tarball.
  - `scripts/release-smoke.mjs` 49/49: the whole journey on the exact tarball, from isolated install to byte-exact
    rollback, with nothing global changed.
- **Defects found and fixed in the validation:**
  - D-065: the lockfile wrote local paths.
  - D-066: on Windows, the Claude desktop app keeps its own copy of a data folder under AppData. This explains the
    installed 0.2.0 home reading as malformed.
  - D-067: exfiltration "with curl -X POST" was not critical.
  - Web history navigation, and an empty state.
- **Reports:** `docs/internal/release-2026-11-18/`, holding the comparison, acceptance, onboarding guide, checklist
  and diagnosis.
- **Waiting on the owner only:**
  - publish 0.2.1, then 0.3.0-beta.1 with dist-tag `next`;
  - one owner-run real session (acceptance report);
  - the read-only check of the installed home in a normal PowerShell;
  - whether the Windows default home should move out of AppData.
- **Next engineering row:** none without one of those decisions. When asked to continue, re-run the two release
  scripts on rebuilt tarballs after any change.

## State (2026-11-13): 0.2.0 public; next-generation plan in progress (M0)

- Branch `rebrand/synaptome`; public history on `public/main` (push only with `git push public`, owner-approved).
- M0 and M1 done (D-032, D-033): separate homes; black-box suite (R1 remains as a known defect for M2);
  ownership-safe bridge with status/update/adopt; fail-safe hook; truthful routing records; process-tree
  cancellation; truthful source status and paged scans; `doctor host`. Open from M1: W6 (budget reservation
  under parallel steps).
- M2 so far: R1 routing fixed; fast hook bundle (hook/; routed prompt ~0.5 s with Node itself ~0.25 s here);
  session observation (schema 10, async observer hooks, spool, `synaptome sessions`), opt-in wrapping status line
  (D-034). C1 (concurrent installs on Windows under load) reduced, still open. Black-box: 25 tests.
- Real-session trial 1 (owner-approved: 12 sessions, Sonnet 5.5, cap $5) measured nothing: every session hit the
  Claude plan's 5-hour usage limit ($0.12 reported). The runner now stops at the first limit. R2 found and fixed.
- Trial 2 (same scope, valid, $1.83): routing right 6/6, offer reached the model 4/4, loaded 0/4. Arm A rejected
  (`docs/evidence/ng-2/host-trial-2.md`). $1.95 of the $5 approval spent; $3.05 left.
- Arm C built (D-035): `bridge init|update --materialize` places routed, already-accepted capabilities as project
  skills `syn-*` (hash ledger, max 12, removed on disconnect). Black-box: 33 tests. The four capabilities offered in
  trial 2 all qualify. `scripts/host-bench.ts --arms control,skills` runs it.
- Trial 3 (arm C, owner-approved, valid, $0.92): skills placed and named in 4/4 relevant sessions, loaded 0/4;
  checks 2/2 (`docs/evidence/ng-2/host-trial-3.md`). Arms A and C together: 0/8 loads. $2.87 of $5 spent.
  Unknown: whether the host listed a skill written mid-session (runner now keeps raw streams).
- Diagnostic 1 (owner-approved, $0.24): a skill written during a `claude -p` session is `Unknown skill` to the host;
  a pre-existing project skill loads fine. Trial 3 therefore measured nothing about choice; arm C as built cannot
  work in Claude Code 2.1.323 (`docs/evidence/ng-2/host-diagnostic-1.md`). $3.11 of $5 spent.
- Arm B built (D-036): read-only project profile at connect / `bridge refresh` places up to 6 likely capabilities
  before any session (name must fit the project). Offline on the baseline tasks: right skill pre-placed for
  vitest-suite, security-review, code-review; nothing for tasks starting from an empty folder.
- Trial 4 (arm B, owner-approved, $0.85): placed skills listed by the host at start in 4/4 relevant sessions
  (each the needed one) and named by the hook; loaded 0/4; checks 2/2 (`docs/evidence/ng-2/host-trial-4.md`).
  Consumption experiment so far: 0/12 relevant sessions loaded a capability (arms A, C, B). $3.96 of $5 spent.
- Arm D built (D-037). Trial 5 (owner-approved new $3 budget, $1.54 spent, $1.46 left): inline core reached
  the model 4/4; pre-registered markers 5/10 with vs 4/10 without; checks equal; +3% cost, +16% time
  (`docs/evidence/ng-2/host-trial-5.md`). No delivery arm showed a measurable benefit on small tasks; automatic use
  stays beta.
- Independent hard set built (`tests/host/tasks/hard/`, 16 tasks, hidden checks, authored without seeing the
  router or skills); `scripts/verify-hard-tasks.ts`: 16/16 fair. Routing on it: right 2/16, nothing 7/16, wrong 7/16
  (wrong picks up to 0.93 confidence). Defects R3–R6 (`docs/evidence/ng-2/hard-set-routing.md`). No trial run.
- Routing fixed for long prompts (D-038): hard set 7/16 right, 0 wrong (was 2 and 7); benchmark recall 86.6%,
  held-out 90.3%, 0/58 false activations. `scripts/route-eval.ts` reproduces it. The hard set is now a development set.
- Sealed validation (`tests/host/tasks/sealed/`, 20 tasks, run once, `docs/evidence/ng-2/sealed-validation.md`):
  after D-038 right 4/16 relevant, wrong first 5 (was 10), any wrong 7 (was 12), plain tasks activated 3/4 (language
  guides from R3). Routing generalises in the right direction but stays far from the plan targets.
- Owner chose to change the routing approach. Feasibility without downloads (`docs/evidence/ng-2/semantic-routing-feasibility.md`):
  meaning-based retrieval finds the right capability in the top 5 for 21/32 dev tasks (lexical 11/32), but a small
  bi-encoder cannot accept/reject on its own; as a gate on lexical it cuts wrong picks 9 to 2. Model load 600 ms per
  fresh process, 75 ms per prompt.
- Option A failed offline. Option C shipped (D-039): optional `synaptome semantic enable` add-on; gate on long
  prompts cuts wrong selections (sealed dev set any-wrong 7 to 2, plain 3/4 to 1/4) at a cost of right picks (4 to 2),
  +0.47 s when it runs. Not enabled in the owner's environment (needs their approval: about 160 MB runtime + 23.7 MB model).
- Third sealed set validated (`docs/evidence/ng-2/validation-routing.md`): D-038 holds (right first 3 to 6 of 16,
  wrong first 11 to 5); the meaning check (D-039) does not (removed 2 right, 0 wrong). Turned off on `.synaptome-dev` by the
  owner after validation (add-on files kept: `semantic enable --yes` turns it back on without downloads); off by default. Remaining errors are mostly on short prompts. Any further routing change needs a fourth sealed set.
- Waiting on the owner: release of 0.2.1 (push the public sync with `--append`, npm publish, GitHub release), each
  approved separately; real-session benchmark budget.
- 2026-11-17 (autonomous completion directive; ledger `docs/internal/NG_EXECUTION_LEDGER.md` is the resume point):
  W6 fixed (D-040, budget reserved atomically before billable calls); C1 fixed (D-041: the cause was a non-atomic
  stale-lock takeover; host locks are now database rows, schema 13; 0 overlaps in 6 loaded traced rounds). CI 7/7,
  398 unit, 40 black-box. Public 0.2.0 audit done (B1/B2 present, no public warning); 0.2.1 candidate ready
  (clean-room 18/18, not published); M2 closed (D-042); M3 slice 1 (sessions in API, Web, TUI) done. Next: M3
  remaining rows. Since then: M3 source state in Web/TUI (58bf10f) and host integration map (066d357). Resume at the
  ledger. Done since: M3.1 evidence classes and M3.5 stale/disconnected (ebced98); M4 full registry sync with
  upstream status and an indexed overlap check (5f5bcf3, D-043: 65,072 servers in 178 s); PyPI via RSS (ea5d57b,
  D-044). Next: M3.6 needs one real session (owner-run); M4 rest: skills.sh sitemap, marketplace manifests,
  Collective Brain, connectors as data (M4.2), identities (M4.4), discover watch (M4.5).
- 2026-11-17 (continued, owner directive: keep executing the whole roadmap): skills.sh via sitemap (cd32272, D-045;
  also fixed duplicate identity for path-less entries, D-046 audit gate split), Anthropic and Ruflo marketplaces (c354d49,
  D-047, Ruflo conflict assessment), Docker MCP catalog (a0d9ae9, D-048), Collective Brain (441923a, D-049), connectors
  as data with crates.io, mcpservers.org and blocked/auth-required directories (4271d85, D-050). 14 productive sources.
  CI 8/8, 451 unit, 42 black-box. Next: M4.4 identities, aliases, lifecycle labels, popularity ranking; M4.5
  `discover watch`; M4 acceptance review; then M5 (Loop B) onward. The ledger names the exact next row.
- 2026-11-17 (later): M4.4 identities/labels/classifier (05ca50c, D-051); M4.5 discover watch with page checkpoints and
  kill-resume (3aec90a, D-052); **M4 VERIFIED** (9e8e519, `docs/evidence/ng-4/m4-acceptance.md`: 13 productive sources,
  registry incremental fixed); **M5 VERIFIED** (53ca387, D-053: Loop B, never-hardcoded test, live 32 marketplaces found,
  20 productive sources). CI 8/8, 468 unit, 42 black-box. M6 VERIFIED afterwards (bb54654, d4533a4; D-054).
- 2026-11-18: M7 bootstrap VERIFIED (D-055); M8 operations service PARTIAL (D-056: 24-hour run and OS task open); M9 update center VERIFIED on its definition of done (D-057, `docs/evidence/ng-9/update-center.md`: `versions`, `self-update`, real-database upgrades and rollbacks; fixed a restore that could leave a half-written package). Found: the installed 0.2.0 home's write-ahead log is malformed (main file intact; nothing changed; owner decides on salvage). M10 slice 1 (D-058): routing no longer learns from model reports; signals from observed events and `synaptome feedback`. M10 comparisons (D-059: `compare`, `supersede`; live: 1 justified suggestion of 48 overlaps). Remaining M10 needs model spend. M11 slice 1 (D-060): workflow side effects at most once (SIGKILL-tested), provider failure classes. M11 slice 2 (D-061): `desktop bundle` (MCPB 0.3, server verified by a real initialize), Claude.ai connector design. M12 adversarial suite (D-062): fixed publisher impersonation (grants and official trust), plain-words exfiltration, trailing cautionary cover. M12 scale and privacy (D-063): search p95 at 10k 9 ms (was 58.6), CI threshold; `synaptome privacy` report and purge. M12 licence audit (D-064): licence files travel with placed skills; unconfirmed licences are not copied. M12 VERIFIED. M13 acceptance review written (`docs/ACCEPTANCE_1_0.md`: 5 VERIFIED, 3 PARTIAL, 1 not met (automatic use, beta), 3 BLOCKED on owner decisions). M3.4 (version panel) and M3.3 (§3 source fields) VERIFIED in Web and TUI. Every remaining row needs the owner: the decision list in `docs/ACCEPTANCE_1_0.md` (release 0.2.1; model spend for the sealed with/without validation and the 40-task benchmark; beta vs 1.0-with-beta-label; Playwright download; owner-run checks: 24-hour service run, one real session with dashboard and TUI open, Desktop bundle install; optional OS task; optional salvage of the malformed 0.2.0 WAL on a copy). Resume by acting on whichever the owner answers.

## Previous resume notes (0.2.0 launch)


Read in this order: this file, `docs/MASTER_PLAN.md` (approved plan, Phases 0–12), `docs/DECISIONS.md`,
`docs/ACCEPTANCE_MATRIX.md`, `docs/PROGRESS.md`.

## State (2026-11-13, Phase 11 closed)

- Branch `rebrand/synaptome`. Tags: `drelqavo-0.1.0`, `phase-N-start`/`phase-N-done` for N = 1–11, `phase-12-start`.
  No remote; nothing pushed or published.
- The repository folder keeps its old name on disk (D-003). Do not rename or move it.
- **Phases 0–11 complete** (with recorded limits); Phase 12 S1–S4 complete. Phase 12 S5 (launch) is gated: every external step
  needs the owner's separate approval.
- `npm test` and `npm run ci` pass (see `docs/PROGRESS.md` for counts). Schema version 9 (search rows keyed by rowid,
  D-029). The development data `.synaptome-dev/` moves to schema 9 the next time anything opens it (a copy goes to its
  `backups/` first).
- Build: `npm run build` → `dist/` (package with `LICENSE`, `NOTICE`, `THIRD_PARTY_LICENSES.md`); `npm pack` in `dist/`.
- Checks that open windows or use the network: `scripts/tui-matrix.ps1` (terminal windows, about a minute),
  `scripts/clean-room.ps1 -Package <tgz>` (one console window; GitHub without credentials: about 10 of the 60 anonymous
  requests an hour), `scripts/perf.ts` (several minutes at 50k).

## Next action: Phase 12 S5, each step approved separately

Update: the owner chose their current Git identity as the public author; `public/main` holds the one parentless
public commit (step 2 below is done). If `rebrand/synaptome` moves on before the push, rebuild it with
`npx tsx scripts/public-tree.ts --commit --replace --author "$(git config user.name) <$(git config user.email)>"`.
Name confirmed by the owner (D-031). The repository `GalHillel/synaptome` exists, **private and empty**; the local remote `public` can push only `public/main` → `main` (no tags). Pushed (owner-approved): the repository holds `public/main` and is still private. First GitHub CI run: Windows (required) green; Ubuntu and macOS (reported) failed because tests looked for npm's script only in the Windows layout. Fixed (`npmCliScript`) and sent as the second public commit (`31f384e`); GitHub CI is then green on Windows, Ubuntu and macOS. From now on public commits are added on top: `npx tsx scripts/public-tree.ts --commit --append --message "…" --author "$(git config user.name) <$(git config user.email)>"`, then `git push public` (a fast-forward of `public/main` → `main`; never `--replace` again). **Public since 2026-11-13** (owner-approved): https://github.com/GalHillel/synaptome, private vulnerability reporting enabled (as `SECURITY.md` says). Checked anonymously: page 200, licence detected as Apache-2.0, a credential-free clone has 2 commits and 217 files. npm publish (approved): the package was built from a clean clone of the public repository at `31f384e` (10 files, 597.6 kB, sha512-tq4s607W…140yw==, scanned clean) and refused by npm with 403: the account must use two-factor authentication to publish. Nothing published. The owner then published it with their own code: `synaptome@0.2.0` is on npm (tags `next` and `latest`; npm sets `latest` on a first publish), integrity identical to the scanned tarball. Installed from the registry in a disposable profile with an empty npm cache: 18/18 (`docs/evidence/phase-12/clean-room-registry.json`). Docs synced (public commit `93d74d9`) and GitHub release `v0.2.0` created (owner-approved): pre-release, tag on `93d74d9`, notes from `docs/RELEASE_NOTES_0.2.0.md` with links pinned to the tag, the npm tarball attached (identical hash). Site published (owner chose GitHub Pages): https://galhillel.github.io/synaptome/, served from branch `gh-pages` (one commit, the built `site/dist/` plus `.nojekyll`, built from `93d74d9`); repository website set to it. **Phase 12 S5 complete.** To update the site: build it from a clone of the public repository with `SYNAPTOME_REPO_URL` set, then push the new `site/dist/` as a commit on `gh-pages`. Local commits after `31f384e` (status docs) go public with the next `--append` sync.

S1–S4 are done. The owner chose **option C, a fresh public history** (D-030). `scripts/public-tree.ts` builds the
public tree from a commit (private record left out, overlay from `packaging/public/`, all checks pass); `npm ci` and
`npm run ci` pass inside an exported copy. Nothing external has happened and no public commit exists yet.

1. The owner gives the public author identity (for example a GitHub no-reply address) and confirms the name after a
   legal check.
2. `npx tsx scripts/public-tree.ts --commit --author "Name <email>"` creates one parentless commit on `public/main`
   from HEAD (commit everything first; the working tree is not included).
3. Then each S5 step with its own approval: create the repository (private first) → `git push <remote>
   public/main:main` (that branch only, no tags) → CI green → `npm publish --tag next` → GitHub release → install from
   public sources → site.

### Phase 12 plan (for reference)

Phase 12 per `docs/MASTER_PLAN.md`:
- S1 docs set: public README (what it is, install, quick start, CLI examples), `CONTRIBUTING.md`, `SECURITY.md`
  (private reporting until there is a public contact), `CODE_OF_CONDUCT.md`, issue and pull-request templates under
  `.github/`, release notes for 0.2.0. Every command in the docs is executed by a test (the quick start already is).
- S2 screenshots and demo from a neutral demo home outside the user folder, so no personal path appears (the Phase 9
  screenshots show the owner's user folder; see below).
- S3 landing page in `site/`, built from `packages/ui-tokens`; no invented metrics, testimonials or platform claims.
- S4 release audit: list every sensitive item in the tree and the full history, and propose options (publish as is,
  exclude paths going forward, fresh public history with the full history kept privately, filtered history). Apply
  nothing without the owner's approval.
- S5 gated, each separately approved: create the GitHub repository → push → CI green → npm publish (prerelease tag
  first; re-check the name on npm first) → GitHub release → install from public sources on a clean environment →
  publish the site if hosting is approved.

## Open items the owner decides

- **Git history:** decided (D-030): this history stays private and unchanged; the public repository starts from
  `public/main`. Never push any other branch or tag of this repository to a public remote.
- **Public author identity:** decided (the owner's current Git identity).
- **Clean-room in a separate Windows account:** this machine runs Windows 11 Home (no Windows Sandbox); creating a local
  account changes the machine. The disposable-profile run passed 18/18.
- **Playwright browsers download** (browser flow tests, 10k-node canvas draw measurement).
- **Name clearance:** confirmed by the owner (D-031).
- `claude` login for headless host proofs; retiring `.drelqavo-dev/`; mouse click-test in Windows Terminal
  (`synaptome tui --mouse`).

## Standing constraints

- Installs, upgrades and rollbacks are tested only in sandbox hosts and disposable homes. The one real-install
  permission is spent. Do not change global Claude Code configuration.
- Not without the owner's approval (D-004): npm publish, creating remotes, pushing, public releases, persistent
  scheduled tasks, installs into personal hosts, history rewriting, creating local accounts.
- The write gate (`GateGuard`) rejects the first write to every new file or directory; exempting this repository with
  `GATEGUARD_EXEMPT_GLOBS` would remove a large per-file overhead.
