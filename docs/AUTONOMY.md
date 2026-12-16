# Autonomous Policy Engine (D-075)

Branch `autonomy/policy-engine` (from the 0.3.0-beta.2 candidate commit `be0bff5`). **Not merged or released.** It
needs the independent review of the authorization boundary that §7 asks for.

## 1. Architecture: who does what

| Role | Component | Can it authorize? |
|---|---|---|
| Recommend and plan | router (`autonomyForTask` proposal), agents, the AI host | **no**: a proposal is recorded as a proposal |
| Evaluate (security, licence, provenance, risk, permissions, isolation, scope, budgets) | `evaluateAutonomy` (`packages/acquisition/src/autonomy.ts`); deterministic, no writes; never reads instructions from a capability's text | — |
| Authorize | `applyAutonomy`: ALLOW / DENY / QUARANTINE / RETRY, attributed to `policy:autonomy` | **yes, only within the owner's profile** |
| Act | existing code: `adoptHostCapability` (binding and snapshot, D-070), `transitionCapability`, staged `install` | runs only after an ALLOW |
| Verify | `verifyHostApproval`, `autonomyVerifyInstalls`, `checkInstallations`; drift leads to SUSPEND or ROLLBACK | — |
| Record | `autonomy_log` (hash chain, `verifyAutonomyLog`) plus the decision ledger and lifecycle history | — |
| Set the scope | the owner, through the owner's channel (`setAutonomyProfile`) | the scope, never a single decision |

## 2. Modes and scope (`autonomy.*`, set once by the owner)

| Mode | Behaviour |
|---|---|
| off (default) | unchanged behaviour |
| observe | decide and record; change nothing |
| autonomous | authorize what policy allows. Install policy-approved discovered skills only into `installRoots`. Route and serve only approved capabilities (`approvedOnly`). Suspend or roll back on drift. Deny or quarantine everything else, without asking |
| extended | as autonomous. Execution-capable capabilities would need a verified isolation provider. **None is available on this machine, so they are quarantined.** Host skills run in the host, outside any isolation Synaptome can enforce, so they are always quarantined if execution-capable |

**Scope:** `localInventory` (host installs), `publishers` (verified code holders for discovered capabilities),
`installRoots`.

**Budgets:** `dailyBudget`, `perTaskBudget` (RETRY when exceeded).

**Safety switches:**
- **Circuit breaker:** `failuresToTrip` rollbacks or suspensions within 24 hours make it act as observe.
- **Emergency stop:** `emergencyStop`, available from any surface; resume is owner-only.
- **Dry run:** `--dry-run` / `autonomy.simulate`, which writes nothing.

## 3. What policy allows automatically

**Host install, ALLOW only when every condition holds:**
- `localInventory` is on;
- Tier A, no executable files, no `allowed-tools`, `hooks` or `mcp` requests, no shell, network, credential or similar
  permission;
- no critical or high finding;
- a compatible licence, **never accepted automatically**;
- no symbolic links;
- unchanged since indexing;
- no deny rule or policy rule against it;
- within the budget.

The approval is the D-070 binding (fingerprint and snapshot), with `approvedBy: policy:autonomy`.

**Discovered capability, ALLOW only when every condition holds:**
- the verified code holder is in `publishers`;
- verified provenance and a compatible licence;
- a promotion gate without blockers, and a passing security check;
- instruction-only;
- within the budget.

**Otherwise:**
- **DENY:** blocked, rejected, critical findings, an incompatible licence, links, deny rules, outside the scope.
- **QUARANTINE:** an unknown licence, execution-capable, provenance not verified, changed since indexing, high findings,
  a rule that requires a person.

## 4. The authorization boundary (one rule, every surface)

- **Owner-only changes:** settings under `policy.*`, `autonomy.*` and `hosts.*`, plus `discovery.sourceAdmission`,
  `discovery.disabledSources` and `routing.minConfidence`. They are changed only through the **owner's channel**: the
  interactive CLI (stdin and stdout are terminals, no `--json`) or the Terminal Workbench.
- **Everything else** (the Web API, a non-interactive CLI, MCP, hooks, workflows, agents) may read them and **tighten**
  them (stop, a lower mode, `approvedOnly` on, `legacyAutoApprove` off), never loosen them.
- **Implementation:** `assertMayChangeSetting` and `assertOwner` in `packages/core/src/authority.ts`, used by the
  service (`settings.set`, `autonomy.*`, `hostReview.approve`), the CLI (`config set`, `policy grant`, `policy
  set-rules`, `autonomy set` and `resume`) and the engine (`setAutonomyProfile`, `resumeAutonomy`).
- **Closes S17:** before this, `settings.set` accepted any key from any origin, so an agent could set
  `policy.legacyAutoApprove`, empty the deny lists or widen the licences through the Web API.
- **Closes S11:** a manual approval through the Web API is refused; it is owner-only.
- **MCP:** exposes no tool that changes policy or approves (unchanged: route, get, search, record outcome).
- **Routing:** the hook, MCP, CLI and service route through one eligibility rule (`effectiveEligibility`).
- **Limit:** a same-user process can fake a terminal or write the database. The decision log is a hash chain without an
  external anchor or key: it detects a row edited in the middle by someone who does not recompute hashes, but not the
  removal of the newest rows, nor a full rewrite (review F7). It was described as tamper-evident (a hash
  chain), not tamper-proof. The real boundary against a hostile local agent is the host's permission system.

## 5. What Claude Code allows without a prompt (investigated; nothing changed)

- **Prompt hook:** `bridge init` puts the hook in the project's `.claude/settings.local.json`. It runs without a prompt
  and adds offers to the context.
- **MCP tools:** `bridge init` writes **no permission entries**. Whether `mcp__synaptome__route_task` or
  `get_capability` prompts depends on the user's own permission mode and allow lists. Synaptome does not change them
  (global settings are never written).
- **Project skills:** placed in `.claude/skills` by bootstrap or materialize, and loaded by Claude Code's Skill tool.
  Loading is the model's decision; real sessions so far show 0/12 native loads of offers.
- **Commands a skill suggests:** these always go through Claude Code's own permission prompts. Synaptome cannot grant
  execution and does not claim to.

## 6. Evidence (2026-11-19)

- **Tests:**
  - `packages/service/test/autonomy.test.ts` (9): legitimate auto-approval with policy attribution; injection and
    "approve me" text; a skill trying to change policy; missing and incompatible licences; source changes before and
    after authorization; execution privileges; install outside and inside roots; rollback on drift; stop, owner-only
    resume and breaker; per-task budget; refusals on the Web API, non-interactive CLI and MCP; a tampered log;
    approved-only routing.
  - `packages/service/test/host-review.test.ts`: fail closed (D-074).
- **CI:** `npm run ci` 8/8 (574 unit, 47 black-box).
- **Simulation on a coherent copy of the real 1,015-skill registry** (dry run, nothing written, 0 approved; 5.4 ms per
  decision; 995 registered entries evaluated):
  - **319 ALLOW:** instruction-only, Tier A, compatible licence.
  - **551 QUARANTINE:** licence not established.
  - **102 QUARANTINE:** execution-capable.
  - **9 QUARANTINE:** ask for shell.
  - **14 DENY:** incompatible licence.
- **End-to-end dogfood** (disposable home, copies of six real skills, CLI as an agent would run it):
  - The agent's `autonomy set` was refused.
  - After the owner's one-time profile (a fixture standing in for the terminal step): `autonomy run` evaluated 6 and
    authorized 1, with 5 quarantined (copied plugin skills lose their plugin's licence).
  - `autonomy task` proposed the two REST skills, quarantined both and served nothing.
  - `activate` served the policy-approved skill.
  - `verify`: log intact.
  - **Zero prompts inside the scope.**
- **Defect found by the dogfood and fixed:** the notice and labels said "reviewed by its owner" and "Owner approval"
  for a **policy** approval. Now "approved by policy … within the owner's autonomy scope" (test asserts it).

**Manual versus autonomous** (same registry):
- **Manual (D-070):** each approval is a review plus a typed confirmation at a terminal, so 319 approvals mean 319
  owner actions.
- **Autonomous:** one owner action (the profile), then 0 prompts. The same 319 are authorized within about 2 s of
  evaluation (5.4 ms each). What is not allowed is decided, not queued: 662 quarantined and 14 denied, each with its
  reason in the log.

**Not measured:**
- **Task benefit with versus without Synaptome:** needs paid real sessions (the A/B/C harness in
  `docs/internal/release-2026-11-19/3-evaluation-baseline.md`). It is not run without the owner's budget, so **no
  benefit is claimed**.
- **A real isolated Claude Code session:** the same budget question; not run.

## 7. Readiness

**Not ready to merge or release.** Ready for the independent review this change requires.

**Open before any release:**
1. An independent review of `authority.ts`, `autonomy.ts`, `effectiveEligibility` and the service and CLI guards.
2. The A/B/C real-session measurement, which needs the owner's budget.
3. The data gate (`scripts/release-gate-data.mjs`) still approves through the Web API as a fixture; on this branch that
   is correctly refused. Its fixture must move to the owner channel before it is run here.
4. Migration 22 (`autonomy_log`) means a rollback to beta.2 uses the pre-upgrade copy.
5. Discovery of capabilities not yet installed (network sources) feeds the same engine through `evaluateCandidate`, but
   that path was not exercised end to end here.
