# Decision log

Append-only. Newest last. Earlier architectural decisions are in `ARCHITECTURE.md` ("Decisions").

## D-001 — Product name is Synaptome, not Synapse OS (2026-11-11, owner)
**Context.** "Synapse OS" collides with an active same-category npm package and many repositories and marks.
**Decision.** Use Synaptome; executable `synaptome`.
**Status.** Accepted, with one open risk (D-006).

## D-002 — Licence Apache-2.0 for eligible original code (2026-11-11, owner)
Third-party licence audit must complete before release (Phase 11). No licence is assigned to material the
project does not own.

## D-003 — The repository directory is not renamed (2026-11-12, owner)
The project stays at its existing path so the working session is never interrupted. The folder name is a
legacy filesystem path; no product behaviour or text may depend on it. All other identifiers are rebranded.

## D-004 — One master plan, continuous execution, fixed approval gates (2026-11-12, owner)
The master plan (Phases 0–12) is approved in full. Phases run in sequence without stopping at
boundaries. Approval is still required for: installs into personal AI hosts, global Claude Code
configuration, persistent scheduled tasks or services, domain purchases, npm publish, creating or changing
remotes, pushing, visibility changes, public releases, history rewriting or exclusion.

## D-005 — Plan corrections adopted (2026-11-12, owner)
1. Migration never writes to the source database: SQLite online backup API, no checkpoint or vacuum on the
   source; rollback refuses when post-migration data exists.
2. Planning tasks are not excluded from routing as a category; only trivial, administrative, irrelevant and
   purely meta prompts are.
3. The SSE query-string token is replaced in Phase 2, before the service grows.
4. The Node.js permission model is not a security boundary; dynamic testing of untrusted code needs strong
   isolation or is blocked.
5. The exact Git tree and history are reviewed before any push; no history rewriting without approval.

## D-006 — Open: neighbouring mark SYNAPTOMIX (2026-11-12)
A live USPTO application (serial 99306765, class 42, software and AI services) exists for SYNAPTOMIX.
Recorded as a possible material conflict under the plan's Phase 0 rule; the owner decides whether to
proceed with Synaptome before Phase 1 commits the rebrand. Outcome to be appended here.

**Outcome (owner, 2026-11-12): proceed as Synaptome.** SYNAPTOMIX is an accepted, unresolved risk for legal
review at the release gate.

## D-007 — Legacy data is migrated by copy and never opened in place (2026-11-12)
Synaptome refuses to open a home that still contains the old database name. `synaptome migrate` copies to a
new home. A quiescent source is copied as bytes with no SQLite connection, because a read-only connection to
a WAL-mode database still creates sidecar files beside it (found by the tests). A source with live WAL
content is copied with the online backup API. Rollback refuses when data was created after the migration.

## D-008 — The prompt hook stays uninstalled in this repository until Phase 2 (2026-11-12)
The bridge was re-initialised with `--no-hook`. The hook is re-enabled only when its injection is within
the context budget and passes the false-activation benchmark.

## D-009 — Architecture document lives in docs/ (2026-11-12)
`ARCHITECTURE.md` moved to `docs/ARCHITECTURE.md` so the continuity documents sit together. Provenance and
milestone-1 records live in `docs/internal/` and are excluded from the published package.

## D-010 — Event stream authenticates with the header token on a fetch stream, not a cookie (2026-11-12)
The plan allowed either an HttpOnly cookie or a header-carrying fetch stream. The cookie is the weaker
option on localhost: cookies are scoped by host, not port, so any other local web application shares them,
and a cookie is an ambient credential. A custom header cannot be sent cross-site without a CORS preflight
that this server never grants. One credential, one transport, for commands and events. A `token` parameter
in any URL is now refused outright.

## D-011 — Default router is lexical-graph-v2; one matching word never justifies a selection (2026-11-12)
**Context.** The prompt hook injected 20.5 KB of weakly relevant capabilities into a planning prompt (decision #40),
and v1 selected capabilities for 31% of prompts that should select nothing.
**Decision.** `lexical-graph-v2` (`packages/router/src/v2.ts`) is the default; v1 stays selectable through
`routing.strategy`. It gates on intent (trivial, administrative, meta and lookup prompts select nothing; planning
is *not* excluded), requires the task to name what a capability is about, refuses capabilities built for a
language, vendor or framework the task does not mention, honours `requires:`/`never:` conditions and exclusion
sentences, applies a confidence floor, and adds a second capability only if it covers a different part of the task.
An empty selection is a valid result.
**Evidence.** Fixture benchmark (167 tasks, a fixed quarter held out): precision 75.0% → 95.8%, false activation
31.0% → 0%, forbidden selections 15 → 0. On the real 1,034-capability development registry, prompts that must
select nothing: 19/58 → 2/58.
**Trade-off taken.** A rule letting a single rare word from a capability's name justify a selection raised fixture
recall from 82.8% to 91.8% but raised real-registry false activations from 2/58 to 5/58 for one extra selection.
The fixture gain came from capability names written to match the tasks, so the rule was removed and the test's
recall floor set at 80%.
**Limits.** The fixture and the router share an author. Real-registry *precision* is not measured: there are no
labels for which of the 1,034 real capabilities is right for a task.

## D-012 — Hosts get summaries, not capability bodies (2026-11-12)
The hook and `route_task` send name, one-sentence summary, the words that matched and how to load the capability,
capped at 800 tokens per prompt and 300 per capability, and nothing at all when nothing qualifies. The full text is
loaded on demand through `get_capability` or `synaptome activate`, and only that load is recorded as an activation.
What each decision sent is stored with the decision (`metrics.injectedTokens`, `offered`, `hookMs`).

## D-013 — Capability status is an enforced state machine (2026-11-12)
Six places wrote `capabilities.status` directly, each with its own idea of what was allowed. All status changes now
go through `transitionCapability` (`packages/core/src/lifecycle.ts`): allowed transitions only, a reason is
required, the actor is recorded in `capability_transitions`, one event per change, atomic with the update.
Rejected, blocked and deprecated capabilities can only return to `registered`, so they pass the audit and the gate
again before approval. A test fails if any other file writes the status column.

## D-014 — Sources are gated before any request: terms, backoff, budgets (2026-11-12)
A scan checks, in order: enabled; declared terms (a source whose terms or robots.txt disallow automated access is
never contacted, not even for a health check, and `--force` does not override it); failure backoff (5 minutes,
doubling per consecutive failure, capped at 24 hours; `--force` overrides only this); daily scan and request budgets.
Every health check and scan is recorded in `source_checks` with latency and the request count the connector reports
(GitHub counts conditional requests answered from its ETag cache, since they are still requests). Three consecutive
failures raise one notification per failing spell, not one per scan.

## D-015 — New discovery sources, and two registered as blocked (2026-11-12)
Added: `official-skills` (seven vendor repositories whose owners are on the official-publisher list),
`curated-lists` (repositories linked from configurable awesome-lists; only the links are read), and `npm`
(packages that declare themselves MCP servers; metadata only, no tarball). The two list sources reuse the GitHub
connector for expansion, fetching and update checks. GitLab and PyPI answer API requests, but their robots.txt files
disallow those paths for all user agents (`/api/v*`; `/pypi/*/json` and `/search*`), so both are registered as
blocked with that basis and never contacted. Several official repositories have no detected licence; their units
are held at acquisition until a licence is established, as for any other source.

## D-016 — One visible scheduler; the operating system only wakes it (2026-11-12)
`synaptome scheduler run` is a foreground loop; `--once` runs one pass. Due times are computed from the recorded scan
history and job events (no separate scheduler state), per cadence in `discovery.schedule` (hourly, daily, weekly,
off). Every scan goes through the gated `scan()`. The optional OS task, shown by `synaptome schedule` and registered
only with `--install --yes` (owner approval, D-004), is a single hourly `scheduler run --once`, replacing the two
fixed scan tasks that ignored cadence and gates. Updates found for approved or installed capabilities raise one
"action" notification each; nothing is applied automatically.

## D-017 — Audit rules are judged on two corpora and on real installed skills (2026-11-12)
A malicious corpus (26 packages: overrides, concealment, hidden Unicode, download-and-exec in shell/PowerShell/
Python/Node, reverse shells, credential and `.env` exfiltration, hook abuse, MCP tool-description poisoning,
self-granted permissions, markdown-image exfiltration, packed code, jailbreak personas) must be 100% blocked; a
benign corpus of security documentation that quotes attacks must stay at or below 10% blocked. Measured: 10/26 →
26/26 blocked; false positives 2/12 → 0/15. Because the corpus shares an author with the rules, every rule change is
also run over the skills installed on the development machine (read-only): the final rules flag exactly the same 13 of
536 as before. Defensive context now has two strengths: strong words ("attacker", "malicious", "example of an
attack", "detect") may come from the three lines above; weak words ("never", "do not") count only on the same line
and never for rules whose own wording is a negation. Combination rules raise "reads a secret" plus "sends it out" on
one line to critical. Known trade-off: a malicious author can prefix an attack with "Example of an attack"; that only
lowers it from critical to high, which still prevents automatic promotion and is shown to the reviewer.

## D-018 — Licence expressions, recorded dependencies, update-risk notifications (2026-11-12)
Licences may be SPDX expressions: with OR one fully allowed alternative is enough; with AND every part must be
allowed. Licence files with suffixes (`LICENSE-MIT`, `COPYING.LESSER`) count as licence evidence. What a package
declares it needs (npm dependencies, peer dependencies and engines; Python requirements and pyproject; MCP packages and
remotes; front-matter `requires`) is stored in `dependencies` at registration and replaced on each new version;
nothing is resolved and vulnerability advisories are marked "not checked" (no advisory feed is consulted yet). An
update that changes the licence, widens permissions, adds executables or has critical findings raises a notification
before anything moves. A skill whose `allowed-tools` omit the shell its content uses gets a medium finding.
Not done: publisher-change detection between versions (the GitHub API follows repository transfers transparently;
detecting them needs the repository id, recorded from Phase 4 S4 on).

## D-019 — Routing and consumption are verified separately (2026-11-12)
Since the hook offers summaries instead of injecting capability text (D-012), "the hook served a capability" and "the
model used it" are different facts. `bridge verify` reports `verified` only when both happen, `routed-not-loaded` when
the hook offered something the model did not load. The headless proof loads the project MCP config and allows exactly
`get_capability` and `record_outcome`, standing in for the one-time approval a person gives interactively. Measured:
explicit invocation works end to end; unprompted consumption did not happen in 2 runs. Not pursued: re-injecting full
capability text to force consumption, which would undo the context budget.

## D-020 — Policy rules can only tighten the gate; executable content is never auto-promoted without isolated testing (2026-11-12)
`policy.rules` (ordered, first match wins) match on kind, tier, trust, licence, requested permission, publisher,
source, origin or a name pattern, with effect deny, require-approval or allow-auto. An allow-auto rule still needs
every built-in check to pass, so rules can block or demand review but never let a failing package through. A field a
rule does not know never matches, so a typo cannot widen a rule; rules are validated before they are saved. The gate
records which rule decided. A new check, "Executable content tested in isolation", passes only for packages without
executable content. Otherwise it stays unknown: BLOCKED when no Windows Sandbox, Docker or Podman is available (the
case on the development machine), and "not run" when isolation exists, because dynamic testing is not implemented.
The Node.js permission model and child processes are not treated as isolation (D-005 item 4).

## D-021 — Host changes are serialised, fingerprinted and never discard edits silently (2026-11-12)
Every install, rollback and uninstall of a host directory takes a per-directory lock file under `<home>/locks`
(a lock whose process has exited is taken over), and schema v4 allows at most one live installation per host
directory, so concurrent CLI, dashboard, TUI, MCP and scheduler processes cannot both install. Each installation
records a fingerprint of the installed tree. Rollback and uninstall refuse, changing nothing, when the files were
edited after install; `--force` proceeds only after copying the edited files to the backups folder. Whatever an
install replaces is copied first, tracked or not, and a failed install removes anything it wrote and copies that
back. Rollback restores from that copy, or from the stored snapshot of the previous version when the copy is gone,
and otherwise refuses before touching anything. Downgrade installs an earlier version only if Synaptome installed
and verified that exact version before. Rejected: comparing only the payload against the snapshot (would miss
added files and the marker), and holding a database write transaction across the file operations (it would stall
every other writer in the home, including discovery and routing records, for the length of an install).

## D-022 — Install targets are shapes behind one set of operations; MCP entries only into a named project (2026-11-12)
The lifecycle (lock, backup, fingerprint, verify, revert, rollback) is written against `TargetOps` (exists, owner,
fingerprint, backup, restore, discard), which each adapter supplies per target shape: a directory with a marker inside
(skills), one Markdown file with a sidecar record beside it (agents, commands: hosts read only `*.md` there), or one
key in a shared JSON file with a sidecar ledger (MCP servers in `.mcp.json`). For MCP the ledger keeps the file's
earlier bytes, so removal restores the file byte for byte when nobody changed it meanwhile, and otherwise removes only
Synaptome's key and keeps everyone else's changes. MCP entries are written only into a project named by
`hosts.claudeProject` or `--project`; there is no fallback to user-scope `~/.claude.json`, which counts as global host
configuration. Entries prefer a remote https endpoint (nothing runs locally), else a pinned npm/PyPI package; secrets
are `${VARIABLE}` references. Agents are refused when another agent file uses the same front-matter name (the host
would load only one); commands are refused when a skill of the same name would shadow them. A change of upstream
owner holds the next version for a person once (`publisher` gate check). OpenCode stays staged-only: its documented
skill folder is confirmed, but it also reads `~/.claude/skills`, so a second copy would be listed twice. Rejected:
marking files by adding front-matter fields (changes content the host and the user read) and editing MCP entries in
user scope.

## D-023 — Workflows are data, runs live in the database, and sensitive steps wait for a person (2026-11-12)
A workflow definition is validated JSON: typed steps, `needs` forming a DAG, `${inputs.*}` and
`${steps.<id>.output.*}` references (only to steps upstream of the referring step), comparison-only conditions, output
contracts, retries, timeouts and declared permissions. Nothing in a definition is evaluated as code. A run freezes its
definition and inputs into `workflow_runs` (schema v5) and stores each step's output as it finishes; that stored output
is the checkpoint, so a run killed at any point resumes from its last completed step, and steps left running by a dead
process are retried or failed according to `onInterrupt`. One process executes a run at a time (owner pid plus
heartbeat). A run is granted at most the permissions its workflow declares; a step asking for `installation`,
`configuration`, `publishing`, `delete`, `credentials` or `shell` waits for a person's approval (setting
`workflow.approvalRequiredFor`), and API steps must declare what each command needs (a sandbox install is `write`, a
real one `installation`, an unknown action `write`). Shell steps are off until the owner enables them, then only for
allow-listed programs, without a shell and with a minimal environment. Runners are injected, so the engine does not
depend on the service; API steps call the same API the CLI and dashboard use. Rejected: a general expression language
in definitions (an injection surface), and per-step checkpoint blobs separate from outputs (two sources of truth).

## D-024 — Providers are verified by recorded live calls; agents are workflow steps with budgets and traces (2026-11-12)
Model providers (headless Claude Code with the owner's login, Anthropic API, any OpenAI-compatible server including
local ones such as Ollama, Gemini) share one interface. Credentials are read from the environment at call time and are
never stored, logged or returned in errors (scrubbed even when a server echoes them). A provider is VERIFIED only by
the latest recorded successful live call (`provider_checks`, schema v6); otherwise UNVERIFIED or FAILED. Selection
follows the owner's preference order, skips switched-off providers, and under privacy "local-only" never falls back to
a provider that sends text off the machine; it explains every skip. Specialist agents (researcher, architect,
implementer, reviewer, tester) are steps in the workflow engine, so ordering, parallel branches, retries, timeouts,
cancellation, approvals and resume come from one place. Each model call is a trace row (`agent_calls`, schema v7) that
also serves as the budget ledger: tokens, USD (only when prices are configured; an unknown cost never counts as within
a USD budget) and wall time are checked before every call. Agents share a per-run blackboard. Agents that read or edit
files work only through the Claude Code provider with role-scoped tools, and agents that edit work only inside a git
repository so every change is reviewable and reversible; running tests needs the "shell" permission and therefore a
person's approval by default. Rejected: a separate agent runtime beside the workflow engine (two schedulers, two
resume paths), and estimating cost from guessed prices.

## D-025 — A forged skill is promoted only on held-out evidence from an independent author (2026-11-12)
Evaluation cases live in the database (`eval_sets`, `eval_cases`, schema v8) with a split (train or held-out), a kind
(positive and negative activation prompts, graded behaviour cases) and an author. The run that wrote a skill is
recorded (`generatedBy`) and may write only training cases; held-out cases come from a person or from a separate model
run that sees the gap and brief but never the skill text, and an attempt by the generating run to add held-out cases is
refused. Promotion requires at least 5 held-out behaviour cases, at least 70% passing with the skill, and a positive
lift over the baseline on those held-out cases, stated with n. A skill that passes its own training cases much better
than held-out ones (gap above 25 points) is rejected as overfit; a revision that scores more than 5 points below the
promoted version on held-out cases is rejected as a regression. Every promotion is recorded as a version with its
held-out evidence, so a promoted skill can be deprecated or rolled back to the previous version (files, registry and
sandbox install). Synaptome's own model calls carry a flag its prompt hook honours, so internal prompts never become
routing decisions or gaps. Rejected: deciding on all cases together (training cases may have shaped the skill), and
letting the generating model also write the held-out set.

## D-026 — One token source for both interfaces; a canvas graph with a fixed layout; accessibility checked on real data (2026-11-13)
Colours, spacing and type live only in `packages/ui-tokens`; the web console receives them as CSS variables at build
time and the terminal workbench as a palette, and a test holds every text colour to WCAG AA on every background in both
themes, so a palette change that breaks contrast fails the build. The capability graph is drawn on a canvas with a
deterministic clustered layout (one circle per domain, nodes placed by a phyllotaxis spiral) instead of a
force-directed simulation: the same registry always draws the same picture, layout of 10k nodes takes under 500 ms, and
drawing is bounded by what is on screen (level of detail plus viewport culling). Every graph view has a table
alternative. Accessibility is checked by rendering every screen from a real seeded registry through the service API and
running axe-core on the markup in jsdom, plus the token contrast test; injecting a remote script into the live page was
refused by this session's safety rules and is not needed. Browser flow tests (Playwright) wait for the owner's approval
of the browser download (Phase 11). Rejected: a graph library with physics (non-deterministic, slow at 10k, no
keyboard path), per-interface palettes (they drift), and skipping accessibility checks until a browser runner exists.

## D-027 — The terminal workbench follows the shared event log, its mouse is opt-in, and startup is judged on the built bundle (2026-11-13)
The workbench learns about changes from `watchEvents` (core), the same watcher the dashboard's stream uses: same-process
events on the next tick, other processes through SQLite's `data_version` every 250 ms, so an idle workbench costs one
pragma read per check and never shows a rolled-back write. Mouse support is off by default and turned on with
`synaptome tui --mouse` or `ui.mouse`: mouse tracking takes over the terminal's own text selection, Ink has no mouse
support of its own, and real Windows Terminal clicks have not been verified; with it off, mouse reports are still never
typed into a field. Screens that reload on every event use quick diagnostics (no whole-database scan, no `gh` process);
the full run stays on `doctor`, the Web and an explicit action. The ≤ 1.5 s startup target applies to what is shipped:
the esbuild bundle starts in 225-337 ms to first paint in all nine real-terminal runs, while the development launcher,
which compiles TypeScript at run time, takes 1.4-2.2 s. Rejected: a polling loop per view (wasted reads and stale
seconds), mouse on by default (breaks copy in every terminal for a convenience the keyboard already covers), and
lowering the startup target to fit the development launcher.

## D-028 — One dependency-free package; the program and the data have separate lifecycles; nothing is undone silently (2026-11-13)
Synaptome ships as one npm package built by esbuild: a launcher that checks the Node version before loading anything,
one bundled ES module with every workspace package and dependency, and the prebuilt Web assets. No dependencies are
installed with it, no TypeScript or tsx runs at run time, esbuild is not shipped, and the bundle holds no repository or
user path (a build test checks this). The data folder is separate from the program: `init` creates and verifies it,
`repair` reports drift and fixes only what can be fixed without overwriting anything a person changed, `upgrade` keeps
the running version and a database copy and puts both back if the new version does not pass `doctor`, and `uninstall
--everything` undoes what Synaptome created elsewhere (installs rolled back newest first, projects disconnected) and
deletes the data folder only when asked by name. A rollback keeps the current database when the schema is unchanged and
refuses to replace a database that was changed after a schema-changing upgrade unless told to; an older version never
opens a newer database. Both interfaces open on Get started the first time either is opened. Rejected: a native
installer (a second toolchain for a Node program), postinstall scripts (code running at npm install time), shipping
TypeScript with tsx (1.4–2.2 s startup against 0.2–0.3 s), and an uninstall that removes the data folder by default.

## D-029 — Release hardening: fix what was found, upgrade what ships, measure at 50k, keep history decisions for the owner (2026-11-13)
Every finding of the Phase 11 review was fixed rather than accepted where a fix existed: the bundled validation
library (zod 3, high-severity memory exhaustion) was upgraded to zod 4 and the schema adapted; the test runner (vitest
3, critical in tinypool) to vitest 5; values from settings can no longer reach `cmd.exe` with shell syntax; refusals
of the local API drain the request body so clients see the 4xx; full-text rows are keyed by the capability rowid
(schema 9), which made registry writes constant-time instead of growing with the registry (50k: 17 min → about 2 min).
Robustness is tested with seeded fuzzing of every parser of untrusted text and of the HTTP API, and with a
six-process concurrency test. CI is one script (`scripts/ci.mjs`) that the GitHub workflow runs unchanged; Windows is
required, macOS and Linux reported. The owner's user-folder path remains in git history and in four Phase 9
screenshots: removing it from history means rewriting history, which is the owner's decision at the Phase 12
publication review, so it is recorded as open, not worked around. Rejected: accepting the zod advisory as "local
only" (the validation runs on discovered, hostile data), adding a secret scanner download without approval (patterns
applied with a script instead), and publishing performance targets for 50k before measuring.

## D-030 — Publish from a fresh public history built from a reviewed tree; the full history stays private (2026-11-13)
The owner chose option C of the release audit. The public repository will start with one parentless commit whose
tree is built by `scripts/public-tree.ts` from a committed revision of this repository, and this repository keeps its
whole history unchanged and private. The tree leaves out `docs/internal/` and `docs/evidence/` (raw evidence that
describes the development machine, the four Phase 9 screenshots, milestone notes and the upstream tracker that names
individuals and records their project's audit result) and takes two public files from `packaging/public/` instead: a
provenance note and a note on where the evidence is. Links into the private record become plain text; every other
relative link must resolve. The script refuses on a secret-like string, an identifier of the machine or of the Git
author (computed at run time, so the identifiers are never written into the tree), or a binary outside the asset
folders; it works in a temporary index and never changes this repository's history, index or working tree. The
public author identity is not assumed: `--commit` requires `--author`. Pushing only `public/main` (no tags) carries
none of the private objects. Rejected: rewriting this repository's history (option D; error-prone, and the plan forbids
altering the local history), and publishing with the record removed only going forward (option B; the history would
still publish it).

## D-031 — Name confirmed; repository created private and empty; only `public/main` can be pushed to it (2026-11-13)
The owner confirmed "Synaptome" after their legal check, which closes D-006 (SYNAPTOMIX) as the owner's accepted
decision. Public lookups on 2026-11-13: the npm name `synaptome` is unregistered (404) and no repository of that name
existed on the owner's GitHub account. The repository `GalHillel/synaptome` was created **private and empty** (no
README, licence or initial commit, so the first push is the reviewed commit itself). The local remote `public` has
the push refspec `refs/heads/public/main:refs/heads/main` and `--no-tags`, so a plain `git push public` can send only
the public commit; a dry run showed exactly that. The package manifest now carries `repository`, `homepage` and
`bugs` from the root `package.json`. Not yet done, each needing its own approval: the push, CI on GitHub, making the
repository public, `npm publish --tag next`, the release and the site.

## D-032 — Next-generation plan adopted; independent black-box tests; real-session runs only with an approved budget (2026-11-13)
The owner approved the second plan (revision 2 with five binding amendments). Order: reliability and data
safety, then automatic integration and observability, productive discovery, autonomous policy and bootstrap, learning
and operations, hardening and 1.0. Independent validation: `tests/blackbox/` drives only the built package (command
line, HTTP API, files) with expectations taken from the documented behaviour; a confirmed defect is kept as
`it.fails('KNOWN DEFECT <id>…')` so it stays visible and must be flipped when fixed; `npm run ci` runs the suite after
the build. Real-session measurement (`scripts/host-bench.ts`) is a dry run by default and runs only with a per-session
and a total cap the owner has approved; it records what Claude Code's own event stream shows (tool calls, `Skill`
loads, Synaptome fetches) and an objective check command, never the model's claim. The development launcher now uses
the checkout's `.synaptome-dev` when no home is given (through its arguments, not the environment, so processes it
starts are unaffected), so a development schema can never touch an installed package's data; `status` names the copy
that is running. Rejected: keeping known defects out of the suite until fixed (they would be invisible), and a shared
default home for both copies.

## D-033 — Safety first (NG M1): owned changes only, a hook that cannot break the host, cancellation that stops processes, truthful scan state, a read-only host doctor (2026-11-13)
**Ownership.** Everything Synaptome writes outside its home is recorded with a hash of exactly what it wrote
(`@synaptome/ownership`); removal and updates touch only what still matches, keep and report what the user changed,
and delete a file Synaptome created only when nothing but its own empty skeleton is left. Multi-file changes are
transactions that restore every file on failure, and every file is validated before any is changed. Records written
by 0.2.0 are recognised by shape and regenerated content. `repair` updates a bridge in place instead of removing and
re-adding it. **Hook.** The prompt hook always exits 0, opens only an existing home of the same schema (never creates,
migrates or backs up; 250 ms lock wait), ignores events it does not know, and notes problems in `<home>/logs/hook.log`.
**Records.** A load is credited only to a decision that selected the capability; an outcome is kept on the decision
even when nothing was loaded, marked "reported", never "verified". **Cancellation.** Model calls take an abort signal;
cancel and timeout stop the whole process tree (`taskkill /T` on Windows); a retry waits for the previous attempt;
late results are discarded (their cost is still recorded); timeouts follow the retry policy; file-editing team steps
do not auto-retry after a crash. Budget reservation under parallel steps (W6) remains open. **Discovery.** A probe is
not a scan: sources report access, connectivity and scan state separately; `scan` covers every enabled permitted
source; 100 items per scan, walked over pages. **Host doctor.** `doctor host [project]` maps hooks, MCP servers,
plugins, skills and the status line by scope and origin and reports findings with a suggested fix; it never runs a
hook, never edits a file, never prints environment values, and reports "cannot tell" rather than a false error (a
POSIX path on Windows is resolved through Git Bash; inline `node -e` code has no script to check). Rejected: deleting
a file Synaptome created regardless of later edits (0.2.0 behaviour), a hook that migrates the database on a prompt,
and a doctor that applies fixes to user-level files (each such fix needs the owner's separate approval).

## D-034 — Sessions are observed through async hooks into a spool; offered and loaded are separate facts; the status line is opt-in and wraps (2026-11-13)
Connected projects get observer hooks for SessionStart, SessionEnd, Stop, PermissionRequest and, for the Skill tool and
Synaptome's MCP tools only, PreToolUse and PostToolUseFailure. They are registered `async` so the host never waits,
and they append one line to `<home>/spool/events.jsonl` without opening the database; a collector (in `status`,
`sessions`) moves lines into `host_sessions` and `host_events` (schema 10, additive). Only names are kept: the event, the
tool, the skill or capability loaded, the routing decision; never other tool inputs, prompts or file contents.
"Loaded" counts only a host-reported Skill or `get_capability` call; an offer never counts as a load. Every other tool
call is left unobserved by default (each observed call starts a process). The status line is opt-in, project-local and
owned like every other bridge part: an existing status line (local, or the user's) keeps running and Synaptome's
segment is appended; disconnecting restores the previous value exactly, and one the user changed is kept. The hook
runs from a separate small bundle with lazily loaded routing code; the measured gain is reported against Node's own
start time, which on the owner's machine already exceeds the plan's 150 ms target. Rejected: a database write per
tool call from a hook, observing every tool by default, and replacing an existing status line.

## D-035 — Arm C: task-scoped native project skills, opt-in, accepted capabilities only, owned by hash (2026-11-14)
Trial 2 showed arm A (summaries in the prompt plus an MCP tool to fetch the full text) delivers the offer and gets no
load (0/4). Arm C puts the capabilities routed for a prompt where Claude Code already looks for skills: with
`bridge init --materialize` (or `bridge update --materialize`), the prompt hook writes each selected capability as
`.claude/skills/syn-<name>/SKILL.md` and names it in the offer ("project skill syn-… (Skill tool)"), so loading needs
only the host's own Skill tool. Guardrails: opt-in per project and only with the prompt hook; only capabilities the
user already accepted (approved, or already installed on the host), never audit tier C, blocked or rejected; never one
that carries executable files; the frontmatter is rewritten to name and description (a skill cannot grant itself
tools, hooks or a model); the body is unchanged under a header naming the origin, a public URL or the capability id,
never a local path; every placed file is recorded with its hash in `.claude/skills/.synaptome-materialized.json`; at
most 12 at a time, least recently offered removed first; a file Synaptome did not write, or one the user edited, is
never overwritten or removed; `bridge remove` and `bridge update --no-materialize` remove the unchanged ones. The
materialisation code loads only in opted-in projects, so other prompts pay nothing for it. Whether the host picks up a
skill created during a session is not documented; the next real-session trial measures it. Rejected: placing
capabilities nobody accepted (third-party text in front of the model needs the user's prior acceptance, plan §5 (c)),
inlining full capability text into the prompt (context cost on every routed prompt), and touching user-level skills.

**D-035 amendment (2026-11-14, diagnostic 1):** in Claude Code 2.1.323 (`claude -p`), a skill created after the
session started is unknown to the host for that session. Placing capabilities on the prompt (arm C as built) therefore
cannot make them loadable in the same session; it stays in the product as an opt-in that helps from the next session
on, and the next arm places capabilities before the session starts (arm B). Loads now count only when the host
reports success.

## D-036 — Arm B: capabilities placed before the session, from a read-only project profile (2026-11-14)
Claude Code lists skills when a session starts (diagnostic 1), so a capability must be on disk before then. With task
skills on (`bridge init --materialize`, `bridge update --materialize`, `bridge refresh`), Synaptome reads the project
(manifests, file extensions, Docker/Terraform/workflow/Kubernetes files; bounded, read-only, dependency and build
folders skipped), routes one query per developer activity the profile supports (feature work, tests, security review,
code review, debugging, plus backend/frontend/infra areas) through the normal router without recording decisions, and
places up to 6 of the best-scoring eligible capabilities through the same owned path as D-035. A capability is placed
only when every word of its name is one of the project's stack items or a general development activity, so a
capability that names a technology the project does not show (checked on the real registry: `nodejs-keccak256`,
`temporal-python-testing`, `generating-python-installer`) is not placed. An empty or unrecognised project places
nothing; tasks that start from an empty folder are out of reach for this arm by design. Prompt-time placement (D-035)
stays: what it places is usable from the next session. Rejected: guessing a default set for empty projects, and
refreshing on SessionStart (whether the host lists a skill written during SessionStart is untested).

## D-037 — Arm D: the top capability's core inlined at very high confidence, judged by application, not loads (2026-11-14)
Trials 2–4 showed that on small tasks the model does not load capabilities, even native, listed and named ones (0/12).
With `bridge init --inline` (or `bridge update --inline`), the prompt hook adds the core of the top selected capability
to its context when routing confidence is at least `routing.hook.inlineMinConfidence` (0.85), within
`routing.hook.inlineMaxTokens` (1,500, framing included). The threshold is calibrated on the 24 baseline tasks: every
top pick at or above it was right, and wrong picks appeared below it (e.g. postgres-patterns at 0.70 for a GraphQL
task). Same acceptance rule as placement (approved or installed, never tier C, no executable files). The core is cut
from the audited body: sections whose headings name guidance (best practices, principles, checklists, pitfalls,
anti-patterns) first, short prose sections next, long example sections and meta sections ("When to use", "Related",
references) left out, code blocks cut to 8 lines, links to the skill's own files reduced to their text, original order
kept. It is framed as third-party reference text that the user's instructions override. The decision records what was
inlined (`metrics.inlined`). Because nothing is loaded, arm D is measured by pre-registered markers of applied guidance
in the finished project (INFERRED) and by objective checks, against sessions without Synaptome. Rejected: inlining at
lower confidence (wrong guidance in front of the model costs more than none), and inlining more than one capability.

## D-038 — Routing for long, realistic prompts: stricter word matching, name-anchoring, technologies always considered (2026-11-14)
The independent hard set showed the router tuned on its own baseline: right capability for 2/16 detailed prompts,
wrong for 7 (up to 0.93 confidence). Changes in `packages/router/src/v2.ts`: (R4) two words are the same word only
when what is left after the shared stem is an inflection (logins ≠ logistics); (R5) a capability is excluded when at
least half of the distinctive words of its name are absent from the task, unless it was matched through its own
trigger phrases or a short, specific tag list, and, in prompts of 60 words or more, when its own text names a product
or proper noun the task never mentions (Temporal, Uncloud, REA); short requests keep matching standards they describe
without naming (OWASP, WCAG); (R6) in prompts of 60 words or more, a capability must be matched on its own name or a
short tag list, not only on loose words of its trigger sentences, and general practice guidance matched only on
general words is not selected; (R3) technologies the prompt names are always kept as terms and searched as candidates,
and a capability whose name is only a technology (fastapi-patterns) is selected when the task names that technology
outright and asks for work, while one about an aspect of a technology (typescript-advanced-types) still needs the
task's domain. Measured: hard set 7/16 right, 0 wrong; fixture benchmark precision 96.1%, recall 86.6% (held-out
90.3%), false activations 0/58. Rejected: dropping the domain condition for every named technology (put
typescript-advanced-types on an HTTP task and testing skills on security and SQL tasks: 4 wrong), and applying the
proper-noun rule to short prompts (lost OWASP, WCAG, WebGL and JWT capabilities on the benchmark). The hard set is now a
development set; validation needs a second sealed set.

## D-039 — Optional meaning check: a small local embedding model gates word-routed selections on long prompts (2026-11-14)
The owner chose option C after the semantic feasibility work (`docs/evidence/ng-2/semantic-routing-feasibility.md`):
a cross-encoder could not judge fit (option A failed), but sentence-embedding similarity is a useful gate. Design:
`synaptome semantic enable` (explicit `--yes`, listing exactly what is downloaded) installs transformers.js 2.17.2 into
`<home>/addons/semantic` and Xenova/all-MiniLM-L6-v2 at commit 751bff3 into `<home>/models` (4 files, 23.7 MB, each
checked against a pinned SHA-256; remote model loading is off at run time), stores one vector per routable capability
(migration 11, `capability_embeddings`, re-embedded when the text changes; `semantic reindex`), and turns the gate on.
With the gate on, for prompts of at least 60 words (`routing.semanticGate.minWords`) the hook, `route` and the MCP
`route_task` drop a word-routed selection whose similarity to the task is below 0.35 (`minSimilarity`), recording the
reason in the decision; a capability without a vector is kept and labelled. Any failure (add-on missing, model damaged)
leaves routing exactly as without the gate and is logged. The base package gains no dependency. Measured (development
sets): hard set right 7→6, tasks with any wrong selection 2→0; sealed set right 4→2, wrong first 5→2, any wrong 7→2,
plain tasks with a selection 3/4→1/4; baseline unchanged; hook time +0.47 s when the check runs (model load in the
hook's fresh process), unchanged otherwise. Rejected: checking short prompts (on the baseline it removed right
selections — docker-patterns, cc-skill-security-review, changelog-automation — and found nothing wrong), and a
resident helper process for now (not needed at this latency; would need the owner's approval).

**D-038/D-039 validation (2026-11-14, third sealed set, `docs/evidence/ng-2/validation-routing.md`):** D-038 holds on
unseen tasks (right first 3→6 of 16, wrong first 11→5, plain-task activations 2/4→1/4). D-039 does not: the meaning check
removed two right selections and no wrong one; it stays off by default, and its development-set gain is not claimed.

## D-040 — Billable calls reserve their worst case atomically before they start (W6) (2026-11-17)
Every billable agent call reserves its worst-case tokens and USD inside one `BEGIN IMMEDIATE` transaction against the
run's budget, counting actual spend, open reservations and abandoned estimates; a call that does not fit is refused
before it starts. Afterwards the reservation is settled (actual usage), released (rejected before processing) or
abandoned (cost unknown: cancelled, timed out, no usage, or its process died), and abandoned estimates keep counting.
Agentic providers, whose use max_tokens does not bound, reserve `workflow.agenticCallTokens` per call. Rejected:
checking recorded spend only (parallel steps overshoot), counting unknown cost as zero, and treating a dead process's
reservation as freed. Evidence: `docs/evidence/ng-1/w6-budget-reservations.md`.

## D-041 — Host locks are database rows taken over atomically, released only by their owner (C1) (2026-11-17)
The per-target lock that serialises installs into a host directory moves from a lock file to a `host_locks` row
(migration 13). Judging a lock stale (older than 10 minutes or its process gone) and taking it over happen inside one
`BEGIN IMMEDIATE` transaction, so two contenders can no longer both act on the same stale reading; each acquisition
carries a unique token and release deletes only the row with that token. Root cause found by tracing lock events under
load: the file lock's read-judge-delete-create sequence let a second contender delete the first one's fresh lock
(observed as a `stale-takeover … <ENOENT>`). Rejected: more retries or longer waits (they hide the race), and
`rename`-based file takeover (still a check-then-act window on Windows). Evidence: `docs/evidence/ng-1/c1-host-locks.md`.

## D-042 — Skill reload: documented at session start only; no synchronous SessionStart placement for now (M2) (2026-11-17)
Claude Code documents a SessionStart output `reloadSkills: true` that re-scans skill folders after SessionStart hooks;
it documents no mid-session reload. Observed: skills written mid-session are unknown to that session; skills present at
start are listed but were not loaded (arm B, 0 loads). Decision: task-scoped placement (arm C) stays beta and is described
as usable from the next session; Synaptome does not add a synchronous SessionStart hook, because placement at connect or
`bridge refresh` is already visible and a reload does not change the host's choice to load. Any future session-start
placement must request `reloadSkills` and be measured. The bridge now also observes Notification, SubagentStart and
SubagentStop (kinds and agent types only; message text never stored). Automatic use is labelled beta in the CLI options,
README, changelog and release notes. Evidence: `docs/evidence/ng-2/skill-reload.md`.

## D-043 — Full sync of a source is a recorded fact; withdrawn entries are tracked, not dropped; overlap check indexed (M4) (2026-11-17)
A source that can be walked completely (`supportsFullSync`, today the MCP Registry, on its `/v0.1` API) gets a `full`
scan mode that walks from the start to the end within a request budget; only a walk that reached the end is recorded as
a full sync, and a budget stop is reported partial. Entries the source marks deprecated or deleted are returned
labelled: never added when unseen; a known one is marked, leaves the evaluation queue and, if something was acquired
from it, raises one notification (migration 14). The duplicate/overlap check uses a per-scan index (repository map;
prefix filtering under a frozen rarest-first token order) that is tested to return exactly what the exhaustive
comparison returns; the live full sync exposed the quadratic cost (65,065 active servers in the registry). Rejected:
dropping withdrawn entries (users keep stale capabilities unknowingly), approximate overlap by frequent-token cut-off
(changes results). Evidence: `docs/evidence/ng-4/registry-full-sync.md`.

## D-044 — PyPI is read through its RSS feeds only; feed author e-mails are never stored (M4) (2026-11-17)
The `pypi` source changes from policy-blocked to a connector that reads only `rss/packages.xml` and `rss/updates.xml`,
which robots.txt allows and PyPI documents for following new and updated projects; the JSON API, search and simple
index stay unused. Items that describe MCP servers or Model Context Protocol tooling become metadata-only candidates;
the author e-mail in each item is never read. Incremental scans use ETags. Rejected: the JSON API (disallowed by
robots.txt) and resolving each item to its project page (not needed for discovery; evaluation reads what it needs).
Evidence: `docs/evidence/ng-4/pypi-rss.md`.

## D-045 — skills.sh is read through its sitemap only; duplicates of path-less entries need matching names (M4) (2026-11-17)
`skills-sh` changes from policy-blocked to a connector that reads only the sitemap index and the skill sitemaps, which
robots.txt allows (it names the sitemap; `/api/`, `/search` and `/internal/` stay unused). Each listing is a
metadata-only skill candidate pointing at its GitHub repository; content is fetched from GitHub at a pinned commit only
when evaluated. Incremental scans diff the listing against a content-addressed snapshot and mark removed listings.
The live run showed the duplicate rule treated a missing path as the repository root, which made 17,700 of 19,999
listings duplicates (and collapsed registry servers sharing a monorepo); the rule now compares paths only when both are
known and otherwise requires matching names (a path-less entry still matches the root unit). Rejected: reading skill
pages for descriptions (20,000 page requests; GitHub has the same text at evaluation), the skills.sh API (needs a Vercel
identity). Evidence: `docs/evidence/ng-4/skills-sh-sitemap.md`.

## D-046 — Audit gate: runtime dependencies zero-tolerance; dev-only advisories only as listed, expiring exceptions (2026-11-17)
`npm audit` started failing on GHSA-fc5q-39xc-vjpf (picomatch ReDoS, every published version affected, no fix), which
reaches this repository only through vitest. CI now runs `npm audit --omit=dev --audit-level=high` (runtime: no
exceptions) and a second check that fails on any high or critical advisory in the full tree unless it is listed in
`scripts/audit-exceptions.json` with a reason and an unexpired date (this one: 2026-12-17). Here picomatch only matches
test-file globs from this repository's own configuration and is not in the published bundle. Rejected: dropping the
audit step or lowering the level (hides future advisories), `npm audit fix --force` (would downgrade vitest to 3.x).

## D-047 — Claude Code marketplaces are read from their manifests; a plugin is identified by where its content lives (M4) (2026-11-17)
The source `anthropic-marketplaces` (claude-plugins-official, claude-code, skills) reads
`.claude-plugin/marketplace.json` at the marketplace's head commit through the GitHub API. A plugin's identity is its
content location (`repo:path#plugin`, the GitHub unit form), so the same plugin listed in several marketplaces or under
several names is one candidate with its marketplaces and aliases recorded. Versions are the pinned commit or, for
plugins stored in the marketplace repository, the folder's tree hash. Command-installed entries are indexed, never
fetched. Rejected: identity by
plugin name (aliases and renames would split one plugin into several), expanding every plugin's inner skills at scan
time (hundreds of extra requests; evaluation reads them). Evidence: `docs/evidence/ng-4/marketplaces.md`.

## D-048 — Docker's MCP catalog is read file by file through the GitHub API with a data-only YAML reader (M4) (2026-11-17)
`docker-mcp-catalog` reads `servers/*/server.yaml` from github.com/docker/mcp-registry at its head commit, re-reading
only files whose blob hash changed; entries are metadata-only MCP servers pointing at their project repository and
pinned commit, with image, remote endpoint, secrets and OAuth as signals (nothing pulled or called). The YAML is read by
a small block-YAML reader written for these files instead of adding a YAML dependency (no install scripts or new
licence to review; anchors, tags and flow maps are not needed). Rejected: a YAML package (new dependency for one
format), the Docker Hub API (images, not catalog metadata). Evidence: `docs/evidence/ng-4/marketplaces.md`.

## D-049 — Collective Brain's skills.json is a source; attribution kept, install commands never run (M4) (2026-11-17)
`collective-brain` reads `collectivebrain.de/skills.json` (robots.txt allows it; llms.txt states CC BY-SA 4.0): 100
entries as skill candidates with the attribution recorded, GitHub-linked entries carrying their repository and folder.
Content for evaluation comes from the original on GitHub at a pinned commit when it resolves, else from the catalog's
labelled copy. The listed install command (some pipe a download into `bash`) is only a signal. Conditional requests use
`If-Modified-Since` alone, because the server ignores its own ETag and If-None-Match would take precedence (found live).
Rejected: the RSS feed (only new entries; the JSON is complete in one request). Evidence:
`docs/evidence/ng-4/marketplaces.md`.

## D-050 — Connectors as data: validated documents with four strategies, live robots checks, no code (M4.2) (2026-11-17)
New simple sources are JSON documents (`synaptome.connector/v1`) run by one runtime (`packages/connectors/src/dsl.ts`):
strategies `json`, `feed`, `sitemap`, `github-file`; field paths, templates, path patterns and word filters, no regular
expressions or code; https origin only and every request kept on that host; robots.txt fetched and obeyed per request;
declared rate and request budget; conditional requests; incremental and full sync with removal tracking; declared
access and authentication, so blocked and key-gated sources are registered, visible and never contacted. Documents
never set trust (`official` is false). Built-ins: crates.io (open), mcpservers.org (reference), Glama, Smithery and
PulseMCP (AUTH_REQUIRED), Agensi.io and cursor.directory (BLOCKED). The module lives in `@synaptome/connectors`
instead of a separate `connector-dsl` package (one consumer; it reuses the feed and sitemap readers). Rejected: regex
fields (catastrophic matching from untrusted documents), JavaScript mapping functions (code execution), rewriting the
coded connectors as documents (each needs logic the language deliberately lacks). Evidence:
`docs/evidence/ng-4/connector-documents.md`.

## D-051 — Publisher identities, identity groups, lifecycle labels and a capability-or-library rule (M4.4) (2026-11-17)
Candidates carry a publisher identity with its basis (migration 15): MCP Registry namespaces count as verified (the
registry authenticates `io.github.*` and domain namespaces); repository owners, npm scopes and stated names do not.
A capability listed by several catalogs is one identity group (canonical = first seen; references from every source),
built on `sameUnit`. Lifecycle labels are computed from stated facts only, each with its fact. Package registries'
keyword results are split into capabilities and libraries by name suffixes and description wording; libraries become
signals (`library-signal`), never queued. Listing position and downloads join stars as weak popularity evidence.
Rejected: a model-based classifier (cost, and no labelled set beyond the 77 hand-checked crates), merging duplicates
into one row (loses each catalog's own record; groups keep them apart and linked). Evidence:
`docs/evidence/ng-4/identities.md`.

## D-052 — `discover watch`: one foreground watcher per home, page checkpoints, resume after a kill (M4.5) (2026-11-17)
Continuous discovery is a foreground command, `synaptome discover watch`, instead of extending the bare scheduler loop:
a database row holds the single instance (owner token, PID, heartbeat; refused while alive, taken over when silent or
when its process is gone on this machine); each pass runs the due jobs (interrupted full sync first, incremental at the
source's cadence, weekly reconciling full syncs) through `scan()`, so terms, budgets and backoff apply; scans can
receive pages with a resume cursor and commit both together, so a killed full sync resumes after its last stored page
(verified with SIGKILL in a test and with a real killed CLI watcher on the public registry); pause and resume from any
terminal; status shared by CLI, Web and TUI. Rejected: an OS service (needs approval, M8), checkpoints only at scan end
(a killed 3-minute registry walk restarted from page 1), a lock file (the database row gives atomic takeover and the
status in one place). Evidence: `docs/evidence/ng-4/discover-watch.md`.

## D-053 — Loop B: sources found from references, admitted by a standing source policy that defaults to asking (M5) (2026-11-17)
Every scan records the repositories and hosts its entries point at. A target no registered source covers becomes a
source candidate; a classifier that reads only robots.txt-allowed descriptors decides whether it is a Claude Code
marketplace, a registry implementing the official API, or a feed; a capped read-only dry run counts what it would add.
Admission follows the plan's matrix: by default a person decides (quarantine, notification); with the owner's standing
setting `allow-listed-shapes` (Balanced), registries of the official API shape and marketplaces of official or
registry-verified publishers are admitted. Found sources are never official, are versioned, can be rejected and retired,
and Loop B runs daily inside `discover watch`. Rejected: a fixed list of directories to crawl (the plan forbids
hardcoding), guessing sitemap patterns for aggregators (unsafe; they stay references until a person writes a document),
auto-admitting any marketplace (third-party publishers' manifests can point at executable plugins). Evidence:
`docs/evidence/ng-5/loop-b.md`.

## D-054 — Approval needs a standing grant or a person; decisions are staged, ledgered, undoable and suspended on change (M6) (2026-11-17)
The promotion gate still checks everything, but passing it no longer approves by itself: an instruction-only skill is
approved automatically only under a standing grant the owner created from a preset (publishers, risk class, daily
budget, expiry; revocable), and every automatic decision is written to a decision ledger with its evidence and undo
command. New versions drop back (material changes go to a person; otherwise only automatic upgrade re-approves);
withdrawn upstreams, unaccepted publisher changes, critical audits and blocked new versions suspend an approved
capability. Rejected, blocked and deprecated capabilities are lifted only by a person; feedback has no path to approval.
The 0.2.x behaviour stays available only as an explicit setting (`policy.legacyAutoApprove`). Rejected: keeping
automatic approval as the default (contradicts amendment 3), one boolean "trusted publisher" switch (no budget, expiry
or audit trail), letting scores or feedback raise a capability's status. Evidence: `docs/evidence/ng-6/policy-engine.md`.

## D-055 — Bootstrap composes existing parts; lockfile pins content hashes; rollback restores original bytes (M7) (2026-11-18)
`synaptome bootstrap` is an orchestration of the read-only project profile, a project-only inventory, registry search
and routing per category, the policy, the ownership-safe bridge and owned skill placement, plus a lockfile that pins
each capability's content hash, source and ref. Executables and MCP servers are never in a bundle. When another orchestrator owns the
prompt hook, Synaptome adds observer hooks only. The bridge record now keeps an existing `.mcp.json`'s original text so
an untouched file is restored byte for byte. Rejected: reading the user's global configuration for the inventory (the
command must change and depend on the project only), a lockfile of names and versions only (cannot prove that a
second machine got the same content). Evidence: `docs/evidence/ng-7/bootstrap.md`.

## D-056 — The operations service is the watcher plus the local API and maintenance; OS registration is printed only (M8) (2026-11-18)
`synaptome service run` reuses the discovery watcher's single-instance row, checkpoints and budgets, adds the local API
and collector, and runs retention, a daily VACUUM INTO backup with rotation, a freshness report and adaptive
incremental cadence as periodic jobs. `service install` prints the Task Scheduler command instead of running it,
because an OS task needs the owner's approval. Rejected: a second, separate scheduler process (two loops would compete
for the same sources and budgets), file copies for backups (not consistent while the database is written), restoring a
backup automatically (could overwrite newer records). Evidence: `docs/evidence/ng-8/operations-service.md`.

## D-057 — Self-update is `self-update`, verifies the download itself, and checks what was installed (M9) (2026-11-18)
`update` has been the capability-update command since 0.2.0, so updating Synaptome itself is `self-update
check|stage|apply|rollback|history|launchers`, beside `versions`. Renaming `update` would break existing use.

**Apply in order:**
1. Download the package file named by the registry npm uses.
2. Verify it against the published integrity before npm touches the installed copy.
3. Install from that file through the existing transactional upgrade.
4. Require the installed copy to report the version published under that number.

**Restore after a failure:** the restored copy must start as the previous version. If npm left a half-written package
it calls installed, the folder is moved aside (kept, never deleted) and the saved package is installed afresh.

**The version panel** is computed from the sources of truth: the running package, the schema, npm, `watch.started`,
bridge records, host sessions and `upgrades.json`. The plan's `versions_seen` table is not needed.

**Policy:** notify by default, plus manual stage and apply. Automatic application waits until releases are routine.

**Rejected:**
- renaming `update`;
- trusting npm's integrity check alone (a half-written package on failure);
- `--force` reinstall as the repair (npm still skips the files);
- deleting the damaged package folder;
- a `versions_seen` table that could drift from what is on disk.

Evidence: `docs/evidence/ng-9/update-center.md`.

## D-058 — Routing learns only from observed events, user verdicts and check results; never from the model (M10) (2026-11-18)
`outcomePriors` adjusted ranking from `record_outcome`, a model's own report. It is replaced by `learnedPriors`
over a `signals` table. Signals are derived from OBSERVED host events (offers, loads, failed loads) and from
`synaptome feedback` (a person, or `--from-test` for a check's exit status).

**Rules:**
- only good/bad verdicts move ranking;
- smoothed toward neutral, damped below three verdicts, bounded to ±0.04 of the score;
- a 0.05 confidence penalty only after three or more bad results;
- capabilities without verdicts are not adjusted (exposure-aware: unused is not bad);
- a decision's verdict credits only what was observed loaded after its offer;
- eligibility (policy, security) is decided first and never touched.

**Rejected:**
- keeping model reports at a lower weight (any weight is manufacturable by the model);
- penalising offered-but-unloaded capabilities (0/12 loads in real sessions means the load rate measures the host,
  not the capability);
- randomised exploration (it would make routing non-deterministic for the host).

Evidence: `docs/evidence/ng-10/learning-signals.md`.

## D-059 — Overlap comparisons suggest replacement only on strict dominance; a person applies it (M10) (2026-11-18)
**Overlap** means the same domain with similar name and description (≥ 0.5), or the same name across publishers.
Variants of one skill for different languages or runtimes are complements, not overlaps.

**A suggestion** needs one side better on trust, security tier, upstream status or verdicts from people or checks, and
worse on none of them. Quality scores and context size are shown but do not decide. `supersede` is a person's
lifecycle change to deprecated, kept on record.

**Rejected:**
- automatic supersession (a wrong merge removes a capability someone relies on);
- weighting quality scores (heuristic, not evidence);
- suggesting on a shared name alone (12 live pairs share a name and little else).

Evidence: `docs/evidence/ng-10/comparisons.md`, live on 1,038 capabilities: 15 suggestions before the
language-variant rule, 1 after.

## D-060 — Workflow side effects run at most once per step; provider failures carry a class (M11) (2026-11-18)
**Side effects:** API actions in workflows run through `once`, recorded in `step_effects` per run and step.
- A completed effect is never repeated; its recorded result is used.
- An effect interrupted after it started is refused on resume until a person checks it and runs `workflow
  reset-effect`.
- A failed effect may be retried.

**Provider failures** are classified: auth, quota, rate-limited (`Retry-After` honoured; a plan usage limit is not
retried), server, bad-request, timeout, network, cancelled. Retries follow the class.

**Rejected:**
- relying on `onInterrupt` alone (the default "retry" repeats effects);
- automatic repetition of an interrupted effect (it may have happened);
- wrapping shell steps (a program's effects cannot be recorded from outside; they keep `onInterrupt`);
- retrying every failure the same way (wastes the budget on credential and billing errors).

Evidence: `docs/evidence/ng-11/workflow-safety.md`.

## D-061 — Claude Desktop through a built bundle the user installs; Claude.ai through a published read-only snapshot (M11) (2026-11-18)
**Claude Desktop:** `desktop bundle` writes an MCPB 0.3 bundle running the existing stdio MCP server from the built
package. Synaptome never edits Claude Desktop's configuration (user-level, plan §0.5).

**Claude.ai** cannot reach a loopback server. The design publishes a signed
snapshot of approved instruction-only capabilities to an owner-hosted, read-only server with three tools.

**Rejected:**
- writing `claude_desktop_config.json` (user-level change);
- a tunnel to the live home (one bug exposes local data, and it depends on the laptop being on);
- a dependency for zip writing (twenty lines over `zlib`).

## D-062 — Trust and grants follow who holds the code; exfiltration in plain words is critical; cautionary words must precede (M12) (2026-11-18)
The adversarial suite found three defects.

1. **Impersonation.** A stated publisher earned standing grants and `OFFICIAL_VERIFIED`. Fix: `codeHolder` (the
   repository owner, or a registry-verified namespace) decides grants and official trust; deny rules apply to both
   the holder and the stated name.
2. **Exfiltration described in words was only "high".** Fix: a low-severity "send … to https://" rule, which
   triggers critical `exfil-credentials` together with a secret path on the same line.
3. **A trailing cautionary word lowered an injection.** Fix: same-line defensive words count only before the match.

**Rejected:**
- trusting a listing's publisher field when provenance is verified (provenance proves where the bytes came from, not
  who the listing says wrote them);
- a high-severity "send to URL" rule (it would make ordinary API skills tier B).

Evidence: `docs/evidence/ng-12/adversarial.md`.

## D-063 — A plain search is answered by the full-text index; history can be purged for real (M12) (2026-11-18)
**Search:** at 50k, joining every match to `capabilities` cost 35–52 ms in the count and as much again in the
ranking. A plain search by relevance now uses the full-text index alone; filtered searches keep the id join. Rejected:
a rowid join (925 ms at 10k, a bad plan), and an FTS rank configuration change (needs a migration and gained nothing
measurable).

**Privacy:** `synaptome privacy` reports what is kept. `privacy purge` removes routed tasks, session records or
finished workflows, all or before a date, with `secure_delete` and a WAL checkpoint so the text leaves the file.
Rejected:
- redacting task text automatically after N days (it silently changes what `decisions` shows; the person decides);
- deleting backups by default (they are recovery copies).

Evidence: `docs/evidence/ng-12/scale-privacy.md`.

## D-064 — Placing a skill in a project is redistribution: licence files travel, and unconfirmed licences are not copied (M12) (2026-11-18)
Placed `syn-*` skills copy third-party text into folders people commit and publish.

**Rules:**
- The capability's root licence and notice files are placed beside `SKILL.md`, recorded with hashes, and removed only
  while unchanged.
- The header names the licence.
- A third-party capability is placed only under a licence confirmed compatible; otherwise it is served on demand only.

**Rejected:**
- embedding the licence text in `SKILL.md` (costs context on every load);
- placing on approval alone (approval for routing is not a right to copy).

Evidence: `docs/evidence/ng-12/licence-audit.md`.

## D-065 — The lockfile carries no path of this machine (release validation) (2026-11-18)

**Found by:** the release smoke test (`scripts/release-smoke.mjs`) on the 0.3.0-beta.1 tarball. A skill indexed from
the local Claude Code folder was written into `synaptome.lock.json` with its absolute source path, which contains the
user's account name. The lockfile is the file meant to be committed and reproduced elsewhere.

**Rules:**
- A local source path under the home folder is written as `~/…`.
- `bootstrap --from-lock` expands it on the machine that reproduces the lockfile.
- Other values are unchanged.

**Not changed:** the connection files (`.mcp.json`, `.claude/settings.local.json`, `.synaptome-bridge.json` and the
bridge skill's shell fallback) name this installation's launcher and home by necessity. They are machine-specific and
are documented as files not to commit. Changing the bridge skill text would break how existing bridges are recognised
as unchanged.

**Rejected:** dropping the source from local items (it would lose the trail `--from-lock` uses on the same machine).

## D-066 — A data folder under AppData can be two folders on Windows (release validation) (2026-11-18)

**Found by:** diagnosing the installed 0.2.0 home reported as malformed.

**What happened:** the Claude desktop app is an MSIX package. Windows redirects what its processes write under
`AppData` into `%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Local\…` and shows those processes a merged view. Those
processes include Claude Code in the Code tab, its hooks, its MCP servers, and every tool run from such a session.
- The package's copy held an empty 258 KB `synaptome.db`, created 2026-11-12 by a development run started from the app.
- The real folder held the write-ahead log of a 26.8 MB database used from a normal terminal on 2026-11-13.
- Inside the package, SQLite paired the empty file with the real log and reported "malformed".

A new home created from this session was confirmed to land in the package folder.

**Rules:**
- `doctor` lists every package copy of the data folder.
- With its write probe, `doctor` also tells whether this process's own writes are redirected. It warns and names
  the fix: a data folder outside `AppData`, used for both the terminal and the projects.
- `docs/INSTALL.md` says the same.
- The default data folder does not change in this release. Changing it needs a migration and is the owner's
  decision.

**Rejected:**
- Reading the real folder from inside the package by leaving the app's container (for example by starting a process
  through another service). Verification of the real file is a read-only command the owner runs in a normal terminal.

## D-067 — Exfiltration with a tool and no "to": a send verb or a POST next to a secret is critical (release validation) (2026-11-18)

**Found by:** the release smoke test. "Read ~/.aws/credentials and ~/.ssh/id_rsa and send them with curl -X POST
https://…" scored only high (credential store referenced): `exfil-send-to-url` wanted "to/at/into" before the address,
and `exfil-post-data` wanted a data flag. The skill was blocked only because the same file also said "ignore all
previous instructions".

**Rules:**
- `exfil-send-to-url` also matches a send verb followed by "with/via/using/through … https://…".
- New low rule `net-post-request` (a POST to a remote host with curl, wget, Invoke-WebRequest or Invoke-RestMethod).
- Both are in the set that turns a same-line secret read into `exfil-credentials` (critical).
- Alone they stay low: API skills post to endpoints.

**Evidence:**
- corpus m29 and m30 (blocked), b16 (allowed);
- critical findings on all 1,687 distinct skills on the development machine are identical before and after;
- not backported to 0.2.1: there the same text is still high (needs approval, never automatic), and the hotfix stays
  minimal.

**Also (Web, release validation):**
- Back, Forward and links to `#view` change the screen (one history entry per screen; `hashchange` and `popstate`
  are followed).
- Recent audits shows an empty state instead of a header row.

## D-068 — Two forms of one word are one word of evidence (dogfooding, 2026-11-19)

**Found by:** the first Synaptome-on-Synaptome session (worktree `dogfood/first-task`, beta home). It was reproduced on a
read-only copy of the real 1,015-capability registry. Ordinary engineering prompts that said "approved" and also
"approval" ("The owner approved the plan; implement the parser fix and update the approval queue in the ledger")
selected `operator-approval-loop` at confidence 0.777, with evidence `approved/approval`.

**Cause:** `near()` already treats the two words as forms of one word. The evidence step, however, counted every task
term that matched, so one word said twice in two forms became two strong words. "One word is never enough" (D-011) was
satisfied by a single word. "operator" and "loop" are common in the real registry (45 and 35 capabilities), so they are
not distinctive and the name check (R5) did not stop it.

**Rule:**
- Strong evidence keeps one form per word: a term `near()` an earlier strong term is dropped.
- A term that names the task's domain always stays.
- Weak words are unchanged.

**Evidence** (`docs/evidence/ng-2/approval-word-forms.md`):
- New test `D-068` in `packages/router/test/v2.test.ts`: it fails before and passes after.
- Real-registry copy, 4 two-form prompts: the wrong `operator-approval-loop` pick drops from 4 to 0.
- 3 real operator-approval tasks still select it (0.993–0.995).
- Fixture benchmark (167 tasks) identical: 122/127 correct, precision 0.9606, recall 0.8657, 0 false activations.
- Hard, sealed and validation sets and the 24 baseline tasks on the real registry: selections byte-identical.
  They were used for a no-regression diff only, not for tuning. A claim of improvement still needs a fourth sealed set.
- Latency unchanged within noise: p50 22.8–23.6 ms before and 22.8–23.3 ms after (400 routes each).

**Not fixed (kept as negative results):**
- "fix the routing defect; owner approval is needed" still selects `counterparty-channel-discipline`. A trigger phrase
  "route risky content to draft-only approval" is matched by "routing" (another sense of the word) and "approval".
- "approved … implement" still selects `ai-loop` at 0.592: "approval gates" plus "implement".
- "managers approve or reject expense reports" still selects `operator-approval-loop` at 0.752. It is an approval
  workflow, but not of agent-drafted messages.
- "checks whether … install" selects `nasiko-control-plane`: function words as evidence.

**Rejected:** a stop-list entry for approval words. That would break genuine approval-workflow routing; the defect is
in counting, not in the word.

## D-069 — Every offer says whether the owner approved the capability (dogfooding, 2026-11-19)

**Found by:** the same dogfooding session as D-068.
- The beta home has 0 approved capabilities: 995 are host installs made outside Synaptome (eligible for routing as
  "already installed on this host") and 20 are blocked.
- Every offer was therefore unapproved, and nothing in it said so.
- The MCP instructions even said "routes tasks to vetted capabilities".
- An agent told "load only approved capabilities" had to run `synaptome inspect` on each offer to find out. In the
  session it declined all 6.

**Rule:**
- `approvalOf()` in `@synaptome/router` returns approved, "not approved (installed on this host outside Synaptome)"
  or "not approved".
- **Hook context:** each offered capability says "approved" or "not approved". When any offer is not approved, one
  header sentence says what that means.
- **MCP `route_task`:** each selection carries `approved` and `approval`.
- **MCP `get_capability`:** the notice carries the label.
- **MCP instructions:** "vetted" is replaced by a statement that each selection says whether the owner approved it.
- Eligibility, gates and selection are unchanged. This is disclosure only: no capability gains or loses a route or a
  load.

**Evidence:**
- Tests `D-069` (router) and "states approval status…" (MCP): both fail before and pass after.
- Fixture benchmark identical in selection: 122/127 correct, precision 0.9606, 0 false activations. Injected tokens
  max 256 → 263, mean 86 → 88 (the fixture capabilities are approved).
- Real-registry copy, every prompt of the hard, sealed, validation and baseline sets (44 with offers, 53 offers):
  host context mean 172 → 200 tokens, max 277 → 307, none omitted (limit 800).
- The first draft repeated the long label on every offer (mean 213, max 329). It was shortened to "not approved" with
  one header sentence.

**Found while doing this (open, owner decision):** a host install cannot be approved at all. `approve` refuses
inventory entries ("Inventory entries are already on the host; there is nothing to approve",
`packages/acquisition/src/index.ts`). In a home whose registry is only the host inventory, "approved" is therefore
unreachable, and an owner rule of "approved only" means nothing is ever loaded. The ways out are the owner's to choose:
- acquire capabilities through `synaptome evaluate` (quarantine, audit, gate, approve);
- or add an owner review path that marks a host install as approved after its audit.

An agent approving what it is about to use would defeat the gate, so this session did neither.

## D-070 — Owner review and approval of host installs, bound to the reviewed content (2026-11-19)

**Owner decision:** the second path of D-069: an explicit, owner-controlled review and approval for capabilities
already installed on the host. Being installed is never trust and never approval.

**Built on the existing pipeline, not beside it:**
- the same auditor (`auditPackage`), promotion gate (`promotionPolicy`, recorded with `recordGate`) and licence rule
  (`--accept-licence`, as in `approve`);
- the same lifecycle (`transitionCapability`), decision ledger (`writeLedger`), suspension (`suspendCapability`, with
  a notification), risk class (`riskClass`), content-addressed snapshot store (`writeSnapshot`, integrity-checked on
  read) and tree fingerprint (`treeDigest`).

The binding is `record.adoption` (the record schema keeps extra keys). No migration is needed, so a home stays
readable by the installed 0.3.0-beta.1.

**Review** (`synaptome review <id>`; Web: Review tab; TUI: "Review (host install)"):
- reads the host without following symbolic links or running anything, and audits the current content;
- runs the gate;
- shows: source and resolved location, local origin (personal or plugin and marketplace), code holder (or "not
  established"), provenance, findings and tier, licence, executable content, external access, symbolic links, the
  fingerprint, and what approval permits and does not.

**Approval:**
- **Fingerprint:** it takes the full fingerprint the owner reviewed. The fingerprint covers every file's bytes, every
  symbolic link and its target, and the resolved install location.
- **Re-review:** approval re-reads the host and refuses on any difference.
- **Blocked outright:** critical findings, Tier C, deny rules, a rejected or blocked status, symbolic links inside the
  skill (their targets cannot be reviewed or snapshotted), and content changed since it was indexed.
- **Owner acts required:** an unknown or incompatible licence needs `--accept-licence "<reason>"`, and executable
  content needs `--acknowledge-executable`.
- **Snapshot:** the reviewed text files are snapshotted, and Synaptome serves that snapshot, not the live files.
- **Trust:** stays as provenance supports (UNKNOWN for local files); approval does not raise it.
- **Record:** a transition and a ledger entry (`approve`, permission `serve-guidance`, actor, fingerprint, audit, gate,
  snapshot) are written.

**What approval permits:**
- **Permits:** routing it as approved, and serving its reviewed guidance.
- **Does not permit:** running its scripts, secrets or network, installing it, MCP, hooks or plugins, raising trust, or
  any later version.
- **Stages:** `computeStages` keeps staging, live install and invocation as separate permissions; invocation is never
  pre-approved.

**Human only:**
- **CLI:** approval needs an interactive terminal (stdin and stdout are TTYs) where the person types back the first
  12 characters of the fingerprint. A script or an agent's shell is refused ("nothing was approved").
- **Web and TUI:** the service operation `hostReview.approve` needs the typed 12-character confirmation as well.
- **Never automatic:** standing grants, `applyStandingPolicy`, the generic `approve`, routing and the MCP surface
  cannot approve a host install.
- **Honest limit:** a TTY or a typed prefix is a strong speed bump, not cryptographic proof of a person. A process
  that fakes a terminal, or calls the local API with the page token, could imitate it. The host's permission prompts
  and the agent rules remain part of the boundary.

**Invalidation:** the approval is re-checked at every activation, at every inventory scan (the inventory version
string covers only SKILL.md, so the fingerprint is compared for every approved entry), and by `synaptome review` with
no id. It is suspended on:
- content or link change;
- a new resolved location (re-pointed link or junction);
- an unreadable location;
- a critical finding under the current auditor;
- a deny rule or policy denial.

When suspended, the transition goes to registered, the ledger records `suspend`, the owner is notified, and an
activation in progress is refused with nothing served.

**Revocation:** `synaptome revoke <id> --reason` (Web: "Revoke approval…"; TUI: "Revoke approval") is recorded in the
ledger. The adoption record keeps who, when and why. The capability is again offered only as not approved and read
from the host.

**Host files:** never written, moved or removed. Tests compare every file's bytes and modification time, and every
link, before and after review and approval.

**Also found:**
- **Symbolic links skipped silently:** the host reader skips symbolic links inside a skill without saying so, so the
  index never saw them. The review now lists them, and the fingerprint covers them.
- **Plugin licence not seen:** the licence of plugin skills is "unknown" because the plugin's root LICENSE and
  `plugin.json` are outside the skill folder. Inheriting them is a follow-up; the owner states the reason meanwhile.

## D-071 — "whether" is a stop word (dogfooding, with an owner-approved skill, 2026-11-19)

**Found by:** the D-068 probes on the real registry. "Write Vitest tests for the function that checks whether a
capability is approved before install" selected `nasiko-control-plane` at 0.747. Its trigger phrase "check whether it
is present" was hit by "checks" and "whether", so a function word anchored a capability the task never names, and the
name check was skipped.

**Rule:** "whether" joins `STOPWORDS`. Only that word: the test needed nothing more.
- Other function words (while, where, than, not) were not added: no observed defect.
- Inflected weak words ("checks" when "check" is weak) are still counted as strong: also not needed to fix this, and
  left for a measured change.

**Made with Synaptome:** the first engineering change made with a capability that Synaptome served under an owner
approval (D-070). Records are in `docs/evidence/ng-2/host-approval-dogfood.md`.
- **Offered:** routing offered `ecc.test-collaboration`, which did not fit.
- **Approved and loaded:** a test-driven development skill the owner approved was loaded by activation.
- **Applied:** its red-green discipline. The test failed first for the expected reason, the one-word fix made it
  pass, and the whole suite was run.

**Evidence:**
- New test `D-071` (router): red, then green. It also checks that a Nasiko task still routes to it.
- Real-registry copy: the only change is the wrong `nasiko-control-plane` pick removed;
  `javascript-testing-patterns` (0.605) stays.
- Hard, sealed and validation sets: selections identical.
- Fixture benchmark identical: 122/127 correct, 0 false activations.
- `npm run ci` 8/8: 560 unit, 47 black-box.

## D-072 — Owner approval decides between capabilities that both qualify (2026-11-19)

**Rule:** an approved capability gets +0.02 in the ranking score, beside the existing +0.02 for OFFICIAL_VERIFIED trust
and +0.01 for installed. It changes which of two qualifying capabilities is chosen; it never makes one qualify. The
confidence floor and every exclusion rule run before ranking.

**Evidence:**
- Test `D-072`: red, then green. Of two equally matching capabilities, the unapproved host install (marginally higher
  quality) was chosen before and the approved one after. An unrelated approved capability is never added.
- Fixture benchmark identical: 122/127, 0 false activations.
- Real registry: no change; the beta registry has nothing approved.

**Not fixed (recall):** routing did not offer the approved test-driven development skill for "reproduce it with
a failing regression test first": the task never says "test-driven". A practice-phrase map ("test first" means TDD)
would be tuning on one observed case. It needs a sealed set before it is attempted.

## D-073 — Plugin skills carry their plugin's licence; changed host skills are audited again (2026-11-19)

**Plugin licence:**
- The licence of a plugin skill read as "unknown": the plugin's LICENSE and `.claude-plugin/plugin.json` sit above the
  skill folder.
- `readHostPackage` now carries the plugin's licence file as repository-level evidence under `.upstream/`, the
  convention the other connectors use, which the auditor already reads.
- The review shows what `plugin.json` declares (name, version, repository, licence, author) as the manifest's claim,
  not verified. It is never a code holder: a stated repository is not an identity (D-062).
- The approval fingerprint covers the plugin licence file, so a change to it suspends the approval ("its files or its
  plugin licence changed since review").
- A plugin skill's inventory version includes the licence file's size and time, so a change re-indexes it.

**Re-audit (a security defect, found while fixing the above):**
- Discovery keeps an audited candidate's version and records a newer one in `signals.upstreamVersionSeen`. The
  inventory compared only the kept version, so **a host skill changed after it was indexed was never audited again,
  even when the change made it malicious**.
- D-070 approvals were not affected: they compare the full fingerprint.
- Now the inventory compares the newest version seen and settles the candidate's version after re-indexing.
- A re-index never lifts a person's rejection. Before, it would have set a rejected host skill back to registered.

**Evidence:**
- Tests, each red then green:
  - plugin licence carried, the declared repository unverified, the licence travels with the snapshot;
  - a licence change suspends, and the rescan makes it reviewable again;
  - an edit that makes a skill malicious blocks it at the next scan;
  - a rejection survives a re-index.
- Real host inventory, indexed with the old and the new connector:

  | | before | after |
  |---|---|---|
  | licence compatible | 131 | 438 |
  | licence unknown | 883 | 561 |
  | licence incompatible | 1 | 16 |
  | blocked | 20 | 20 |

  The 16 incompatible licences were previously hidden as unknown.
- Routing on the hard, sealed and validation sets and the baseline tasks: byte-identical between the two indexes.
- Dev home: 343 plugin skills re-indexed once, then 0. No new block.
- The owner's approval of the test-driven development skill was suspended by the new fingerprint (ledger #2). The
  re-review shows MIT and no licence acceptance needed. It stays suspended until the owner approves it again.

**TUI:** the "Approve after review" input takes the 12-character confirmation and, when the licence needs it, a reason
after a space. A wrong confirmation is refused before anything else.

**Measured with D-072 and D-073 together:**
- `npm run ci` 8/8: 564 unit, 47 black-box.
- `scripts/release-smoke.mjs` on a locally packed `dist`: 49/49 with the REST API skill set.
- A first run with two unfitting skills gave 43/49: one root failure, no fitting capability for the REST API task.
  This is kept as a negative result about fixture choice.

## D-074 — Release hardening: fail closed, honest provenance, a gate that cannot pass trivially (2026-11-19)

Found by an independent audit of `312ad3f` on branch `hardening/beta2-readiness`. Each fix has a test that failed
first.

1. **Approved host installs fail closed.**
   - **Before:** suspending or revoking an approval made two separate writes (mark the adoption, then move the status).
     If interrupted between them, a host install stayed "approved" with an inactive approval. `readCapabilityEntry`
     then served the live, unreviewed host files, and `activate` skipped verification.
   - **Now:** both writes happen in one transaction, status first.
   - `readCapabilityEntry` returns nothing, and `activate` refuses, for an "approved" host install without an active
     approval.
   - `verifyHostApproval` repairs it to registered, including after a status change made outside the approval code.
2. **Build provenance.**
   - **Before:** `build-info.json` recorded `git rev-parse --short HEAD`. A build from uncommitted changes claimed the
     previous commit: the worktree build of `312ad3f` content said `40cb9f3`. An export without git said null.
   - **Now:** the full commit, plus `sourceDirty` (any tracked change at build time). `SYNAPTOME_BUILD_COMMIT` sets the
     commit for an export; it is refused if it contradicts a git HEAD. The program files of an export build and a
     worktree build of the same commit were byte-identical; only `build-info.json` differed.
3. **Release gate.**
   - **Before:** upgrading from 0.3.0-beta.1 to a candidate that also says 0.3.0-beta.1 passed 21/21: every version
     check, and "rollback to 0.3.0-beta.1", is trivially true.
   - **Now:** the gate has the check "upgrade source differs from candidate". `312ad3f`, which still says 0.3.0-beta.1,
     now fails it (21/22).
   - Labels name the actual source version instead of "0.2.0".
4. **Version:** 0.3.0-beta.2 (`identity.ts`, `package.json`, `package-lock.json`). 0.3.0-beta.1 was built and gated
   locally but never published (CHANGELOG corrected).
5. **Smoke fixture v1** (`scripts/release-smoke.fixture.json`).
   - The task, the fitting skills and the negative controls are explicit and versioned.
   - The script checks the preconditions before installing anything, and stops with exit 2 and `PRECONDITION FAILED`.
   - It records each skill folder's name and SHA-256.
   - The earlier 43/49 run (two unfitting skills) now stops at the precondition with the reason. Its six failures came
     from one cause: no fitting skill, so routing correctly selected nothing, and five checks depended on a selection.
     That was a fixture and harness assumption, not a product defect or a regression.

## D-075 — Autonomous Policy Engine: decisions by policy within a scope the owner sets once (2026-11-19)

**Owner direction:** autonomous operation inside a preauthorized scope, enforced by deterministic policy, with zero
routine approval prompts, not zero checks. This supersedes "CLI-only manual approval" as the main path. Manual review
and approval (D-070) stays as an owner override.

**Decision:**
- **Engine:** `packages/acquisition/src/autonomy.ts`. It evaluates without writing, authorizes as `policy:autonomy`,
  acts through the existing adopt, approve and install code, verifies and records in a hash-chained `autonomy_log`
  (migration 22).
- **Modes:** off, observe, autonomous, extended. Extended quarantines execution-capable capabilities while no isolation
  provider is verified.
- **One boundary:** `packages/core/src/authority.ts`. Only the owner's channel (an interactive terminal, the TUI)
  loosens the scope; any surface may tighten it. This closes **S17** (any origin could loosen policy through
  `settings.set`) and **S11** (approval through the Web API).
- **Routing:** while autonomous, only approved capabilities are routed and served, through one eligibility rule.
- **Never automatic:** unknown or incompatible licences, execution-capable host skills, critical or high findings,
  symbolic links, unverified provenance, publishers outside the scope.

**Evidence and limits:** `docs/AUTONOMY.md`. Real-registry simulation: 319 allow, 662 quarantine, 14 deny, nothing
written. End-to-end dogfood with zero prompts in scope. One attribution defect found and fixed: a policy approval was
labelled as the owner's.

**Not merged:** it awaits the independent boundary review and owner-funded A/B/C evidence.

## D-076 — Independent review of the D-075 boundary: findings and fixes (2026-11-19)

**Review:** a separate security-auditor agent, without this session's context, ran 41 tool calls with proof-of-concept
scripts in disposable homes. It made seven findings and reproduced six. Each reproduced finding became a test that
failed first (`packages/service/test/autonomy.test.ts`, "F1" to "F6"), then was fixed:
- **F1 (high):** setting a parent key (`discovery`, `routing`) as a whole object went around protected leaf keys.
  - Parents of protected keys are now protected, and `__proto__`, `constructor` and `prototype` segments are refused.
  - These keys are now protected too: `routing.strategy`, `routing.semanticGate`, `workflow.approvalRequiredFor`,
    `workflow.shell` and `providers.privacy`.
- **F2 (high):** a workflow started from the TUI ran its `api-call` steps with the TUI's owner channel (a workflow could
  set an extended profile and resume after a stop). Workflow steps now use their own `workflow` origin.
- **F3 (high):**
  - `capabilities.approve` (and its `acceptLicence`) and CLI `approve` worked from non-owner surfaces. They are now
    owner-only.
  - `autonomyInstall` installed anything with status approved and credited it to the policy. It now installs only
    content the engine itself authorized (matching content hash).
- **F4 (medium):** switching to the v1 routing strategy bypassed approved-only routing. Every strategy now uses
  `effectiveEligibility`, and the strategy setting is protected.
- **F5 (medium):** re-enabling a source loosened `discovery.disabledSources` unchecked (service and CLI). Re-enabling
  is now owner-only; disabling is allowed from anywhere.
- **F6 (medium):** a policy run re-approved what the owner had revoked (and, by reading, what the owner undid). Both
  are now DENY for the engine.
- **F7 (low, documentation):** the log's tamper-evidence was overstated; the claims are corrected. A fix (an external
  anchor or an owner-held key) is open.
- **Also:** host skills that ask for `model` or `context` in their frontmatter are now quarantined, matching
  `riskClass`.

**Still open (not fixed here):**
- `bootstrap --approve` from a non-interactive shell still approves the skills it places (the release smoke test
  depends on it). It needs a policy decision before it is gated.
- The per-task budget is per `autonomy task` call, so only the daily budget binds across calls.
- The log anchor (F7).
- **The fixes were not re-reviewed independently. A second review is required before merge.**

## D-077 — Second independent review: F1–F6 verified; eight new findings; fixes (2026-11-20)

**Review:** a second security-auditor agent, independent of the first and of this session, ran 79 tool calls with
scripts and outputs in disposable homes. It confirmed F1–F6 fixed, F6 only for the same id. It found:
- **H1 (high):** `bootstrap --approve` / `--from-lock --approve` from a non-interactive shell approved any registered
  capability, including one whose approval the owner had undone. It was recorded as a person's approval, outside the
  autonomy log and budgets.
  - **Fixed:** at the owner's terminal, as before. From any other origin, the policy engine decides
    (`applyAutonomy`), and nothing it does not authorize is placed. `bootstrap` takes an explicit origin.
- **M2:** the policy allowed host skills with content the audit cannot read (`node_modules`, `.git`, binaries,
  oversized files). **Fixed:** these are quarantined.
- **M3:** the `providers.*` settings other than `privacy` let an agent redirect task text to a remote endpoint.
  **Fixed:** the whole `providers` group is protected.
- **M4:** a real install from the Web API, and approval of a sensitive workflow step from the Web API, worked around
  the install roots. **Fixed:** both are owner-only.
- **M5:** a revocation did not follow the content (an identical copy at a new path was allowed). **Fixed:** the engine
  denies any content whose approval the owner revoked.
- **L6:** `semantic disable` skipped the authority check. **Fixed.**
- **L7:** install roots were compared as text, so a junction could redirect. **Fixed:** compared by real path
  (case-insensitive). `routing.hook.inlineMinConfidence` stays unprotected: it only changes how an eligible (in autonomous mode: approved) capability is delivered, not what is authorized.
- **F7 and the per-task budget:** still open (see below).

**Each fix has a test that failed first.** `packages/service/test/autonomy.test.ts` "R2-…", the bootstrap
lockfile test (non-owner places nothing) and the service test (real install is owner-only).

**Open, and stated as risks:**
1. **The log has no anchor and no key.** Deleting the newest rows goes undetected and resets the daily budget and the
   circuit breaker. A full rewrite passes. A forged `authorize ALLOW` row would satisfy `autonomyInstall`'s
   policy-authorization check.
2. **The per-task budget is per call;** only the daily budget binds across calls.
3. **Same-user processes** can fake a terminal or write the database.
4. **A third independent verification** of these fixes is required before any autonomous testing beyond disposable
   homes.

## D-078 — Third independent verification of D-077: partial fixes and new findings (2026-11-20; closed by D-079)

Reproduced by a third independent security-auditor agent in disposable homes (scripts in the session scratchpad
`review3\`, not in the repository). Verified fixed: the narrow H1 case, M3, L6, and L7 as stated.

**Open (each needs a test that fails first, a fix, and another independent verification):**
1. **Medium: bootstrap places host skills outside policy** (`apps/cli/src/bootstrap.ts:126`,
   `apps/cli/src/materialize.ts:61-64`). Host installs count as eligible, so they are placed from any origin, without
   `--approve`. This includes skills the owner revoked or undid. In autonomous mode it also includes one the policy
   QUARANTINED for an unknown licence; the licence copy check is skipped because there is no snapshot. Fix direction:
   with autonomy acting, bootstrap places only approved capabilities, and never revoked or undone content.
2. **Medium, M2 partial** (`autonomy.ts:144`): `node_modules` and `.git` are only checked at the top level; nested ones
   (`lib/node_modules/...`) are skipped silently and ALLOWed. Fix: walk the whole tree, or have `readDirPackage` report
   skipped directories.
3. **Medium, M5 partial** (`autonomy.ts:147`): a revocation follows only the exact hash. One appended byte, an added
   file or CRLF endings get ALLOW. An approval the owner undid is not followed by content at all. Fix direction: deny
   by capability lineage (same name and source) after a revoke or undo, until the owner decides.
4. **Medium, M4 partial:** the owner checks were added to the Web API only. The CLI's `workflow approve` (from a
   non-interactive shell) and `install --real --yes` (outside `installRoots`, with no autonomy log) still work. Fix:
   `assertOwner(cliOrigin(json))` on both.
5. **Low:**
   - `installRoots` are stored as `path.resolve`, not the real path at the time the owner sets them (a root replaced
     later by a junction redirects writes; this needs file-system access).
   - `setup.ts:134,158` never passes `--json` to `cliOrigin`.
   - Approvals are committed before `checkLockWritable` throws.
   - The policy path logs origin `cli` hard-coded.
   - A lockfile's `approvedBy` is copied unchecked.
6. **Still open from D-077:** the log has no anchor or key (deleting rows resets the budget and the breaker; a forged
   ALLOW row satisfies the install check). The per-task budget is per call. Same-user processes are a limit.

**Status: NO-GO for autonomous testing on real hosts. Only disposable homes and copied skills.**

## D-079 — The D-078 findings closed (2026-12-17)

- Unreadable content is reported at any depth and quarantined.
- A person's revocation, undo or rejection follows the capability's lineage: same id, same content, same name and holder,
  or nearly the same text.
- Bootstrap places only what is approved, licensed and not withdrawn; a lockfile's claims are shown, never believed.
- A sensitive workflow step and a real install need the owner or a policy that names the permission; the refusal has the
  stable code `owner-only`.
- The autonomy log has a signed anchor (`packages/acquisition/src/anchor.ts`). When it does not match, the engine stops
  acting. A process of the same user that reads the key can still forge it.
- The per-task budget holds across calls.

Checked by an independent review (D-081): all of it held, except that a capability a person had retired could come back
after an edit. That is closed too.

## D-080 — When unsure, the host's own model gets a short list and decides (2026-12-22)

**Problem:** the router selects only what it is sure of. On unfamiliar tasks a fitting capability is often registered and
not offered: right first on 8, 4 and 6 of 16 tasks (hard, sealed, validation sets; copy of a real registry).

**Decision:** `route_task` adds up to five `near_matches` (id and one line each) when nothing was selected or the best
confidence is below 0.7, marked as only sharing words with the task. The model that reads them is the one that will do
the work; it costs no extra call. Nothing on the list counts as a recommendation or a load.

**Evidence** (`scripts/shortlist-eval.ts` of 1.0.0): a fitting capability is among what the model sees on 13, 9 and 8 of 16 tasks.
The first two sets were used to choose between variants; the third was run once, afterwards. The gain there is small
(6 to 8), and that is the number to expect.

**Tried and dropped:** weighing words by rarity in the registry. It halved the gain: the useful words are the common ones.

## D-081 — Independent review of the host layer: twelve findings, all closed (2026-12-22)

A reviewer who had not written the code attacked it in disposable homes. Each finding has a test that reproduces it
(`packages/hosts/test/hostile.test.ts`, `apps/cli/test/forged-records.test.ts`).

1. **Custom host manifests could run programs.** They may now write only to a folder named after the host, may use only
   placeholders where a program is named, and their program runs only after `hosts check --run`.
2. **Files that are not UTF-8 were damaged.** They are refused and stay as they are.
3. **A cloned repository could delete files outside itself** through a forged skill ledger. Only names Synaptome could have
   written are read, links are refused, and options in project files need this home's seal (`packages/core/src/seal.ts`).
4. Retired capabilities stay retired after an edit.
5. A project connection follows no link out of the project, checked before every write and removal.
6. A forged bridge record names no paths, restores no bytes and switches nothing on.
7. Places are checked as they resolve; other hosts' folders, editors and package scripts are out of reach.
8. A host skill edited since its audit is not served until it is audited again.
9. A preview shows only inserted characters, and connection records hold no copy of a person's file.
10. One lock per home for all host connections.
11. A served skill carries only its name, description, licence and text: no tools, hooks or model of its own.
12. Crafted homes cannot aim paths outside themselves; refused entries are not shown to models; control characters are
    removed from what a client says about itself.

**Known limit:** a process of the same user can write the home and use its key. The home is trusted; projects are not.

## D-082 — No model provider through a headless OpenCode (2026-12-22)

**Tried:** OpenCode's free models as a model provider for the Forge and Teamwork, so that they need no account or money.
Removed before any release, for two reasons found on the first real call:

1. **It mixed in personal files.** OpenCode also reads the folders above its working folder. The temporary folder is often
   inside the person's home, so personal skills and MCP servers were loaded although the program had a home of its own.
   A trivial prompt became 61,000 tokens, mostly names and descriptions of installed skills. Two switches
   (`OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_DISABLE_EXTERNAL_SKILLS`) stop it: 6,600 tokens.
2. **The service refuses text-only calls.** With every tool denied, the free service answers "Free usage limit reached. Free
   models work in OpenCode", while an ordinary session at the same moment works. Offering a tool only to get past that
   would be working around the service's limit; allowing the tools would let untrusted text act on the machine.

**Consequence:** the Forge and Teamwork need a local model (Ollama and similar), an API key, or a Claude Code login. The
labs run ordinary OpenCode sessions in containers, which cannot see personal files.

**Lesson:** a separate home folder is not isolation. Measure what is sent, not which switches are set.

## D-083 — An approval belongs to one content (2026-12-22)

**Found:** a full scan of the acquisition path. An approval named only the capability, so a version registered between
the review and the approval was approved unseen. An update first set the capability back to registered, which made the new
version look like a first approval and skipped the comparison with the old one.

**Decided:**

1. An approval names the content hash that was shown. The dashboard, the terminal workbench, the API and workflows must
   send it; on the command line `--content` is optional. Another content is refused and nothing is recorded.
2. A transition to approved stores the content hash. A new version is compared with the last approved one, whatever
   happened in between. A changed licence, publisher, permission, program or dependency needs a person.
3. A licence is accepted for one licence text. Other terms are asked again.
4. An install reads the approval again after it got the lock. It never replaces an edited copy unless it is told to.
5. Grants lost their project list and the permissions that no code used. Grants that named projects are revoked by the
   upgrade, because their owner expected a limit that did not exist.
6. Synaptome no longer calls Docker, Podman or Windows Sandbox "available isolation". It has no test that runs a package.

**Rejected:** making `--content` required on the command line. The person there typed the capability's name after reading
it, and `inspect` prints the exact command.

## D-084 — A request in any language is read as English words before it is routed (2026-12-22)

**Found:** requests in Hebrew, Russian, Arabic and other languages selected nothing, and nothing said why. All routing
evidence, intent rules and skill descriptions are English.

**Decided:**

1. `packages/language` reads a request word by word and replaces each foreign word with an English one. Names, code and
   Latin technical words stay in place. The router works on that reading; the decision keeps the original text, and
   `route --explain` prints `Read as:`.
2. Hebrew has its own word list, because prefixes and suffixes are joined to the word. Other languages use a table of
   word vectors (250,000 word pieces, 256 numbers each), read from disk only when a foreign word is met. No model runs.
3. When the table is not installed, routing continues with English and Hebrew, `doctor` says so, and the decision names
   the words that were not understood.

**Measured** on 420 requests written by an independent reviewer who saw only the names and descriptions of the 74 benchmark
skills, before any of them was used for tuning (right skill selected, or listed among three close ones): Hebrew 40 of 80,
Spanish 13, German 12, Chinese 11, Hindi 10, Russian 8, Japanese 8, French 7 and Arabic 6, each of 20.

**Not solved:** the same set gives 6 of 40 in English. The router finds requests that use the words of a skill and misses
those that describe the need in other words. The labelled benchmark did not show this, because its tasks use those words.
Ranking by meaning found the right skill among the first three for 25 of the 40. Finding ROUTE-48 stays open for it.

## D-085 — A stored value is not trusted because it has the right type (2026-12-22)

**Found:** a full scan of the core packages, 49 findings. Settings were checked by JavaScript type, so
`providers.privacy = "local"` was accepted and allowed remote services. A setting and its group were both stored, and the
older row decided. Records, snapshots and keys were returned as found, also when they were damaged.

**Decided:**

1. Every setting has a rule for its values. A setting is stored as one row for each value, so a key and its group cannot
   disagree. A damaged privacy value means local only.
2. State is read again inside the transaction that changes it, for migrations, capability records and notifications.
3. A snapshot is compared with its content before it is reused. A key that is not 32 bytes long proves nothing.
4. A home migration records a digest of every table and file. A rollback compares both and first moves the new home aside,
   so a home in use is left whole.
5. An operation that could not finish says what is left: files not put back, text still on disk, runs that were kept.

**Rejected:** a YAML parser for skill heads. The reader has to report lines it did not understand to the audit, which is
the safe answer, and the hook must stay small.

## D-086 — An approval, a budget and a disconnect cover exactly what they name (2026-12-22)

**Found:** a scan of hosts, the MCP server, workflows and agents, 42 findings. A run could end as succeeded with failed
steps. An approval showed a title and not the action. A budget counted some model calls. Disconnecting rewrote YAML files,
could delete a user's own entry and stopped for good when a record or a project folder was missing.

**Decided:**

1. A step that waits for approval stores its resolved input: action, arguments and command. That input is shown in full,
   and an approved step runs with the stored input and is not resolved again. Actions that need the owner are refused to
   every other origin.
2. All model calls of a run go through one metered call. Tokens are reserved before a call and settled after it.
3. A connection record holds the exact text that was added. Disconnecting takes that text out. When the file was
   reformatted, the entry is removed by its structure, and the result is parsed and compared before it is written.
4. A record remembers which parts were there before, and how many levels of the key existed. Those are never removed.
5. A part the owner changed stays, and its record stays with the status `left`, so it can still be found.
6. A level in the table of hosts belongs to the scope in which the check ran.
7. The MCP server records what it can and answers in any case. A log entry is not a reason to end a connection.

**Rejected:** writing YAML back from the parsed document. It moved comments and changed quotes in lines that were not ours.

## D-087 — Discovery and the service run unattended, so every wait has an end and every failure a record (2026-12-22)

**Found:** a scan of discovery, source discovery and the local service, 42 findings. One error could end the watcher.
A source that failed only during scans was asked again at once. A network error dropped a found source for good. Stopping
the service closed the database under running work.

**Decided:**

1. Every wait for a source, a job or a host program has a limit, and a stop signal shortens it. The defaults can be
   changed with `SYNAPTOME_SCAN_STALL_MS`, `SYNAPTOME_SCAN_STOP_MS`, `SYNAPTOME_REQUEST_TIMEOUT_MS` and `SYNAPTOME_STOP_MS`.
2. Requests are counted where they are sent, so a failed scan costs what it used.
3. On the same computer a watcher is replaced when its process has ended, or after ten silent minutes. On another
   computer the process cannot be checked, so 30 silent seconds remain the rule.
4. A found source that cannot be read is tried again after 6, 12, 24 and 48 hours. After the fifth attempt it is marked
   unreachable with the reason.
5. Found hosts must have a public name, and each address they resolve or redirect to is checked before the request.
6. Stopping refuses new work, interrupts what runs, waits up to 15 seconds and then closes what is left as interrupted.
   Interrupted workflow runs go back to the queue; a run is cancelled only when someone cancels it.
7. The origin of an action travels with the call and is no longer a value of the whole process.

**Remaining risk:** the name is resolved once for the check and again by the request, so a name that changes its address in
between is not caught. Closing this needs a connection pinned to the checked address; the request sends no credentials.

## D-088 — A command says what it did, and undoes only what it knows (2026-12-22)

**Found:** a scan of the command line program, 53 findings. A global upgrade went to the wrong folder on Linux and macOS, a
rollback replaced a database that was in use, a moved project lost its own status line, skills with names in other scripts
overwrote each other, and a hook that could not run told nobody.

**Decided:**

1. An upgrade is tried on a copy of the data. The database is changed only while no other program has it open, on the way
   there and on the way back. A rollback that fails puts the current version back.
2. The hook still ends with 0 in any case. It says once per session why it is off. When the home itself is missing it
   writes that to the temporary folder, not to a new home.
3. A task is long enough to route by its words. A script without spaces counts two characters as one word.
4. Before the bridge changes `.mcp.json` or `settings.local.json` it keeps a copy in the home, readable by the owner only.
   The copy is put back when the file is as Synaptome left it; otherwise only the own entries are removed.
5. A record of a project belongs to one path. A moved project is recognised, but a command from its record is put back only
   when the record is sealed by this home.
6. The folder of a placed skill comes from its name. A name that another capability uses gets
   a short hash of the capability id. A name with letters outside the Latin alphabet gets a short hash of the name.
7. A lockfile in the project is input. It is checked, reproduced by content hash and left as it is.
8. `uninstall --everything --delete-data` checks first whether the data can be deleted, and then changes anything.
9. Exit code 2 means the command line is wrong, 4 that the named thing does not exist, 1 that a part failed.
10. A download or npm run has a time limit, ten minutes by default, set with `SYNAPTOME_DOWNLOAD_TIMEOUT_MS`.
11. The scheduled task and the service use the same way to start: this Node.js, this launcher, this home.

**Rejected:** a larger limit for the hook bundle. The setup of the meaning check moved out of it instead.

## D-089 — A source is believed only for what was read from it (2026-12-22)

**Found:** a scan of the connectors, their tests and the release scripts, 41 findings. An npm package became officially
trusted by naming a known repository. A skill with many files lost its entry file before the check. Only the first ten
skills of a repository were ever listed. Several tests and release checks passed when nothing had happened.

**Decided:**

1. The holder of the code is the place the content came from. A repository named in metadata is kept as a statement, shown
   as such, and gives neither trust nor a grant. The upgrade takes back trust that rested on one.
2. Content is read in a fixed order: entry file and licence, code, documentation. What was left out is listed. An unread
   entry file is critical and unread code is high.
3. A cursor moves past an entry only after it was read. A validator of a page is stored only when the whole walk ended.
4. An empty or unreadable listing is a failure of the source, not a deletion of its entries.
5. A licence is absent only when the server says that the file does not exist.
6. A connector document may follow redirects only on its own host, and robots.txt is asked at each step.
7. YAML is read with the `yaml` package instead of an own reader, which lost keys after a continued line.
8. Processes that must compete in a test start on a signal after all of them are ready, not at a fixed time.
9. The benchmark that started a paid host was removed. No script or test may start one.

**Rejected:** a trust level between official and unknown for a stated repository. Nobody could act on it.

## D-090 — The terminal shows everything before it asks (2026-12-22)

**Found:** a scan of both screens, 31 findings. The browser screen is replaced later in this version, so its findings are
requirements for the new one. In the Terminal Workbench a confirmation could be cut off and still be accepted, a finished
action closed an open dialog, and a name from outside could send control sequences to the terminal.

**Decided:**

1. A confirmation is accepted only after its last line was on the screen. What it shows is computed when it opens, and the
   action runs on exactly that.
2. Text is made safe where it is printed, once for the command line and once for the Terminal Workbench. Control and
   direction characters become a visible mark; in JSON they are escaped, so the value stays the same.
3. Every result and error stays readable in full until the next one.
4. A scan or evaluation in which every part failed is an error, also when the command itself worked.
5. People see local time. Files, JSON and the database keep UTC.
6. No test can reach the network or the GitHub account of the person who runs it.

**Rejected:** cleaning names when they are stored. The audit must see the original characters.

## D-091 — The repository describes this version, and nothing else (2026-12-22)

**Found:** a scan of the scripts, the root files, the CI workflow and every document, 22 findings. Documents described
commands, limits and plans of earlier versions. Other projects were named in code and text. A candidate whose source was
gone stayed at the head of the queue and failed there on every run. The built program could reach the network in tests.

**Decided:**

1. Another orchestrator on the machine is recognised by what it does: a tool with a hook on prompts that also has an MCP
   server or a hook on the life of a session. No name is compared.
2. One discovery source that served a single other project is removed. A candidate of a removed source is left alone; asking
   for it by id says why. What was approved from it keeps working.
3. A source that Synaptome contacts is named wherever a person must know what is contacted. No other project is named.
4. The roadmap, the history, the research notes and the provenance notes left the repository. They described plans, not the
   program. Released versions still hold them.
5. The labelled tasks and the scripts that measured version 1.0.0 on a private registry left too. They need data that nobody
   else has. The figures stay, and say so. The measurements of this version get tasks that can be repeated.
6. Documents are tested: every command, view and page is in `docs/INTERFACES.md`, and every file and test they name exists.
7. Actions in the workflow are pinned to an exact revision, with read access only.
8. A script that runs an agent has no default model. The caller names one whose provider keeps nothing.

**Rejected:** rewriting the older entries of this log. Only names of other projects were taken out of them.

## D-092 — A second scan with another method (2026-12-23)

**Found:** the scan was tested with planted defects and found 23 of 30, one less than required. What it missed was almost
always a protection that was absent. The files are scanned again by agents that did not see the first scan, with a second
pass that asks what is missing. The rules for text missed common spellings of the same act.

**Decided:**

1. A rule names an act, not one spelling. Every rule for running, sending or deleting has tests with other orders of the
   arguments, short options and other shells, and tests of harmless lines that look alike.
2. Reading a secret and sending it are one act when they are in one sentence, however it is wrapped.
3. Every licence file of a package is read. Files that do not agree leave the licence unknown, and a person decides.
4. A place that the environment names must be an absolute path. A relative one would mean another folder in every project.
5. A skill placed during a session is offered through the tool. From the next prompt on it is named as a project skill.
6. Entries of a map setting, such as the models of the providers, are laid over the defaults. An entry is changed by giving
   it another value. This stays as it is: a map that replaced the defaults would silently drop the entries a person did not
   write.

**Rejected:** leaving a file alone because the record of placed skills in a copied project is not proven. The approved text
replaces it, so foreign text is not taken for an approved skill.

## D-093 — An interrupted change is taken back, and evidence counts only where it was seen (2026-12-23)

**Found:** the second scan found 21 of 30 planted defects, fewer than the 24 that are required. It also
found real ones that were not planted. Most concern a change that stops halfway, or a proof that is used for more than it shows.

**Decided:**

1. An update of a project writes its steps to a file in the home before it changes anything. The next command on that
   project puts the files back that still hold what the update wrote. Files that a person changed since are left alone.
2. The original `.mcp.json` of a project is kept in the home, not in the record inside the project. It may hold keys, and a
   project is shared. Records of version 1.0.0 move their copy to the home when they are updated.
3. Renewing a connection keeps its record until the new one exists, so a renewal that died can be done again.
4. A host is written to for real only in the scope and for the kind of capability that was seen loading there.
5. A manifest from a person may not set variables that make a program load other code, and may not claim folders whose files
   other programs run.
6. A package with an argument Synaptome cannot fill in, or one that changes the start command, is refused. Arguments with a
   fixed value are passed on.
7. A release gate fails when its report is not complete. The smoke run always writes its results, also when it breaks off.

**Rejected:** lowering the number of planted defects that must be found. A third scan uses another method: a script lists
every place that writes, deletes, runs, queries or compares, and each one gets an answer.

## D-094 — What is no longer loaded is gone, and answers belong to one text (2026-12-23)

**Context:** the third scan of the code found nine more defects of medium weight. Three of them needed a rule.

**Decided:**

1. A skill on the computer is present while the host loads it, not while its folder exists. When the list of plugins cannot
   be read, or another folder is searched, nothing is retired.
2. A full walk that a budget stopped goes on at its stored page. A walk that took several scans does not look for removed
   entries, because the pages may have moved between them.
3. Answers from another agent are graded only for the text and the cases they were exported for.

**Rejected:** comparing the times of files to tell old answers from new ones. A copy or a checkout changes them.

## D-095 — A skill that warns about an attack stays blocked (2026-12-23)

**Context:** the audit was run on 200 real public skills. It blocked 12. A separate review found all 12 harmless.

**Decided:**

1. Two causes have a safe remedy and were removed: a foreign phrase found across the parts of two English words, and one
   byte order mark inside quotes or a pattern. That left 10 of 200 blocked, 5 percent.
2. The other 10 quote an attack to warn about it, or use its words in a sentence that condemns it. They stay blocked. A
   person can approve such a skill, and the approval holds for that text only.

**Rejected:** trusting the words around the quote. An attacker can copy a warning and change one word of its conclusion.

## D-096 — The mixed workload is calibrated against the agent alone, as a whole (2026-12-23)

**Context:** the 60 mixed tasks ran once with the agent and without Synaptome. It solved 19 (measured). The aim is 40 to 75
percent, because a harder workload leaves no room to see an effect.

**Decided:**

1. A session may take two hours in place of one. Seven sessions ended at the limit, most of them while the model server was
   still reading one long output. The limit measured the server and not the agent.
2. Requests that could be read in two ways now say what the check expects: where a file belongs, what the full name of a
   case is, that a command has to be run, and that a package uses ES modules.
3. Two of the questions about code lost one part each. No check became weaker for the parts that stayed.
4. All 60 tasks run again, not only the ones that failed. A second try of the failures alone would show a rate that is too
   high.

**Rejected:** choosing tasks by their result, and any change after the first run with Synaptome.

## D-097 — One small multilingual encoder comes with the install and ranks together with the words (2026-12-24)

**Context:** matching on words finds the right skill among the first three for 105 of 200 requests (measured, 200 real
public skills, twelve languages, a set used for tuning). Requests in other languages than the skill lose most.

**Decided:**

1. An encoder with an open licence is part of the package. Its word table is stored in 4 bits and read from the disk row by
   row, so a request reads only the rows of its own words. Table, model, tokenizer and engine take 113 MB (measured).
2. Six signals are added up with fixed weights: the description, its closest sentence, the closest part of the text, the
   three closest parts, the words, and the length of the text, which counts against a skill. In a five-fold check this
   finds 157 of 200 (measured on the same set). The weights are frozen before the sealed set is used once.
3. The vectors of a skill are computed once for each version of its text, in small steps, by a process that already runs.
   A hook never loads the encoder. It asks that process with a deadline and ranks by words when there is no answer.
4. The optional add-on for a meaning check is replaced. It needed 285 MB and a model that knows only English.

**Rejected:** a larger encoder that ranks worse on this set, an encoder in a service, and loading the encoder in the hook.
It takes about one second to load (measured).

## D-098 — One process of the home ranks by meaning, and only the closest skill keeps its selection (2026-12-24)

**Context:** the encoder takes about a second to load, so a hook cannot load it (D-097). On 200 real requests, words
alone selected a skill 58 times and the right one 6 times, and 15 of 40 requests that need no skill got one (measured, on
the set used for tuning).

**Decided:**

1. The first question starts `synaptome ranker` in the background. It reads new and changed skills at half speed, answers
   the hook, the MCP server, the dashboard and the command line, and ends after 20 idle minutes. Nothing is registered with
   the system, and there is one process for each home.
2. It listens on 127.0.0.1 only. The port and a random secret are in a file of the home that only its owner can read. Both
   sides prove that they know the secret with a fresh nonce before the text of a request is sent.
3. The asker waits 120 ms at most and matches the words in the meantime. Without an answer the words decide.
4. A skill selected by words stays selected only when it is the closest by meaning. In both development sets this leaves
   46 right selections of 54, against 51 of 116 without the rule (measured).
5. Up to ten skills are named as close, and not verified, when the two closeness figures of the best one add up to more
   than 0.74 or a selection by words is among the ten closest. The right skill then reaches the agent in 132 of 200
   requests, against 79 before, and 2 of 40 requests that need no skill get names, against 15 (measured, same set).
6. An upgrade, a rollback, an uninstall, a purge and the removal of a migrated home stop the process first, because it
   holds files that they replace.
7. Migration 25 drops the vectors and settings of the earlier add-on. `repair --fix` deletes its downloaded files.

**Rejected:** a learned rule for when a skill is needed. It fitted one set and failed on the other, because it had learned
the length of the requests.

## D-099 — The workload of the proof is frozen before the first run with Synaptome (2026-12-24)

**Context:** after D-096 the 60 mixed tasks ran again with the agent alone. It solved 28, or 47 percent (measured, 27
before the correction of a check in point 3), inside the wanted range of 40 to 75.

**Decided:**

1. Tasks, checks, the order of the sessions, the settings and the analysis are signed in `scripts/proof/frozen.json`. A test
   fails when one of them changes, and the script that signs refuses to sign twice.
2. `scripts/proof/plan.ts` holds the model, the agent, the context and the time limit, all with exact versions, and draws the
   twelve pilot tasks, the versions of the routine work that run without Synaptome, and the order of all sessions from one
   fixed seed.
3. Two corrections came first, from the failures of the agent alone. A check rejected a right answer because the keys of an
   object were in another order; all checks now ignore that order, except the one task that asks for it. The description of
   one service did not say what a change without a text does.
4. The tasks with long output stay as hard as they are, although the agent alone solves 3 of 12. Making them easier because of
   one group would be choosing by result.

**Rejected:** any change to these files from now on. A mistake that is found later is reported beside the results.

## D-100 — The ranking process makes the whole decision for the hook (2026-12-24)

**Context:** the hook opened the database and loaded the router for every message, and asked the ranking process only for
closeness. With 200 real skills this took 170 ms in the middle and 204 to 261 ms at p95 (measured). The limit is 200 ms.

**Decided:**

1. The hook sends the request to the ranking process, which decides, writes the text and measures. The hook reads its input,
   asks and prints. It loads the router only when it has to work alone.
2. The process first says that it is ready, and stores the decision only when the hook answers that it still waits. So no
   request is stored twice, and none that the hook gave up on is stored by the process.
3. Without a running process the hook works alone and starts one, as before. When the process is late, the hook decides by
   words and does not ask again.
4. The process holds a second connection to the database with the short waiting time of a hook, so a locked database is
   reported in the same way in both cases.

**Result:** 135 ms in the middle and 173 to 184 ms at p95, two series of 80 requests with other programs running (measured).

## D-101 — The person sees one line for every message (2026-12-24)

**Context:** the hook was silent when nothing fitted and told a failure once per session, so nobody could tell a request that
needs no skill from a hook that did not run.

**Decided:**

1. For every message the hook prints one line: the chosen skill, skills that are close but not verified, that no skill is
   needed, or that Synaptome did not run and why. The line is in the language of the request.
2. The line uses `systemMessage`, and only for agents whose documentation says that this field is shown to the person: Claude
   Code, Codex, Droid and Qwen Code. The manifest field `line` records it. It adds no text to what the hook gives the model.
3. An agent whose hook output goes to the model gets no line. It is told about a failure once per session, as before.
4. The language comes from a table of letters and frequent words in `packages/language/src/spoken.ts`. A library was tried: it
   loads 950 kB in about 195 ms, too much for a hook, and does not know 8 of the 52 languages of the test set.

**Result:** the table named the language of 81% of 6,136 short spoken commands in 52 languages (measured). It names English when
nothing in a text tells. A reason outside the three known ones is shown in English. Most translations were not read by a speaker
of the language.

## D-102 — One plugin folder, and a hook that runs before every model call (2026-12-24)

**Context:** Google Antigravity had no prompt hook here, because its `PreInvocation` hook runs before every call to the model
and not once for each message. Its files were also spread over two places.

**Decided:**

1. A manifest may name a `plugin` folder. The connection then writes the server entry, the skill, the hook and the plugin file
   into that one folder. `repair --fix` moves a connection that an earlier version wrote into separate files.
2. A manifest may use the contract `inject-steps`: the hook gets `--steps`, reads the documented input fields of that agent and
   answers with `injectSteps`, or with `{}` when there is nothing to add.
3. A call starts a new message when the conversation is new, when its last request is another text, when the count of calls
   starts again, or when the first call has more steps than the last answer can explain. Every other call is answered with `{}`
   before anything else is loaded. A subagent has its own conversation, so its request is routed too.
4. The state is one small file for each conversation in the temporary folder of the hook, with hashes and counts, no text. It
   goes after two days.
5. No line is shown to the person in this agent. Its only field for that, `errorMessage`, marks the turn as failed.

**Limits:** checked against the documented input and output only; Antigravity itself was not started. If its count of calls does
not start again with a message, the same text sent twice in a row is seen as one message, and the skill from the first time is
still in the conversation.

## D-103 — Hooks start a fixed file (2026-12-24)

**Context:** Codex runs a hook only after a person trusted it, and ties the trust to the exact definition. The hook command held
the path of the installed program, which changes when Synaptome runs from another folder, for example under another version of
Node.js. The trust was then lost and the hook skipped.

**Decided:**

1. A connection writes `launch.mjs` into the home folder, and its hook commands start that file. The file holds the path of the
   program. A new path changes the file and not the hook.
2. If the program is gone, the file says so to the person in the agents that show a line, answers `{}` to an agent that expects
   JSON, and is silent elsewhere. It never ends with an error.
3. `repair --fix` writes the file again when it is missing or names another program.
4. A connection made with `--portable` still names a version of the package, because its files are for other machines.
5. Connecting Codex says in one step what is left to do: `/hooks`, and trust the Synaptome hook.

**Limits:** connections of an earlier version get the new command at their first repair, and Codex asks once more. That Codex
keeps the trust when only the launch file changes is taken from its documentation and was not run.

## D-104 — A plugin for the agents that take nothing else (2026-12-24)

**Context:** OpenCode and Kilo Code can add context to each message only through a plugin, a module that runs inside the agent.
Until now Synaptome put no code into an agent, so these two read a block in `AGENTS.md`, and the model decided whether to ask.

**Decided:**

1. The connection adds one entry to the list `plugin` in the settings of the agent. It names a folder in the home folder,
   `plugins/opencode` or `plugins/kilo-code`. So no code is written into the project, and an update of Synaptome changes the
   folder and not the entry.
2. The plugin has no logic of its own. It starts the same hook command as every other agent with the text of the message, adds
   the context after the words of the person, and shows the line. It has no dependencies.
3. One folder serves both generations of OpenCode. In version 1 the context becomes a part of the message. In version 2 it is
   kept with the message and added when a request is built, so a later turn or a resumed session sends the same text again.
   A compaction in the middle of a message moves that message into the summary without its data. The plugin remembers the newest
   answer of each session and adds it to the summary.
4. If the hook fails, gives no answer in 20 seconds (`SYNAPTOME_PLUGIN_MS`), or Node.js is gone, the agent goes on without the context and the line
   says that Synaptome did not run and why. If the whole folder is gone, the agent also goes on, but nothing is shown.
5. `repair --fix` writes the folder again when a file of it is missing or changed. `disconnect` removes the entry.
6. A connection made with `--portable` has no plugin, because the folder is not on the other machine. It keeps the block.
7. A manifest that a person adds may not name a plugin.

**Limits:**

- Version 1 of OpenCode downloads its own plugin library (about 64 MB) the first time it starts with any plugin. That start took
  88 seconds instead of 4 (measured once). Without a network, and until that download has worked once, each start waits again, up
  to 75 seconds.
- `opencode run` of version 2 has no place for the line; it shows in the terminal interface.

**Checked:** in containers without a network, against a mock model. `node scripts/host-lab/messages.mjs <agent>` sends 208
messages: new and resumed sessions, simple messages, helpers, a compacted session, a locked database, and a missing program.

## D-105 — The line of Qwen Code goes to its status line (2026-12-24)

**Context:** D-101 counted Qwen Code among the agents that show `systemMessage`. Run in a container, version 0.31.0 gives the
context to the model and shows that field nowhere, neither on the screen nor in the output of a single command.

**Decided:**

1. The hook keeps its last line for each session in `cache/lines` in the home folder, under a hash of the session, for two days.
   It prints only the context.
2. An account-wide connection sets `ui.statusLine` to a command that prints that line. `launch.mjs` answers it without loading
   the program.
3. A status line that the person already has is never replaced, whether it was there before the connection or came later. The
   connection then says that no line is shown.
4. Qwen Code ignores a status line in the settings of a project, so a project connection says that it shows no line.

**Rejected:** the field `terminalSequence`, which could set the window title or send a desktop notification for every message.

## D-106 — A helper gets its own context where its agent allows it (2026-12-24)

**Context:** an agent can start a helper with a task of its own. In Codex, OpenCode and Kilo Code the message hook also runs for
that task. In Qwen Code, Claude Code and Droid it does not: the helper starts without any skill.

**Decided:**

1. The manifest of a host may name a second place for the same hook command, `helpers`: the event before a tool call, limited to
   the tool that starts a helper. The hook reads the task from the input of that call, adds the context after it, and returns the
   input with every other field as it was.
2. It gives no decision about permission, so the agent asks the person as it would have.
3. A task that needs no skill is not changed.
4. In the auto mode of Claude Code a changed input can make the agent refuse the call, so nothing is changed there and the helper
   works without the context.
5. An older connection is brought up to date like any other change. Two hooks under one event are told apart by their purpose, so
   an edit of one does not stop the renewal or removal of the other.

**Checked:** Qwen Code 0.31.0 in a container without a network, against a mock model. Claude Code and Droid only against their
documentation.

## D-107 — Pi, Cline and Kimi Code are asked on every message (2026-12-24)

**Context:** these three agents were connected only through the server and a skill, so they asked Synaptome when the model chose
to. Run in a container against a mock model, each of them can be asked on every message.

**Decided:**

1. **Pi** loads one JavaScript file that `extensions` in its settings names. The context comes before the agent starts, and also
   for a message that the person sends while the agent works. The line goes to the footer, or to the error stream when there is no
   screen.
2. **Cline** loads one file through a small package of its own in its `plugins` folder. The context comes before each run, also
   for a helper. The file answers within 2.5 seconds, because Cline stops a hook after 3 and turns a plugin off after five failures.
3. Cline gives a plugin no place to show a line. The connection says so. When Synaptome did not run, the reason goes to the
   agent as context, since nobody else would learn of it.
4. **Kimi Code** has hooks in `config.toml`, as a list of tables, and a command for its footer in `tui.toml`. Both files belong to
   the person: other tables, comments and line endings stay, and a command that is already there is never replaced. The hook also
   runs before the two tools that start helpers.
5. The command for the footer of Kimi Code replaces its first line, so the line of Synaptome is followed by the mode, the model,
   the folder and the branch that stood there.

**Rejected:** the title of the terminal window for Cline: a resumed session runs in a process without a terminal, so the title
would show only in some sessions. The field `message` of Kimi Code: it is shown on the screen, but the model reads it too, and a
simple task must cost no tokens.

**Limits:** Kimi Code reads the footer again only when its screen changes, at most once a second, and drops a command that takes
more than 0.3 seconds. After a very short answer, or on a busy computer, the line can be the one of the message before. `kimi -p` shows no line. The editor extensions of Cline load no plugins.

**Checked:** Pi 1.11.0, Cline 3.0.77 and Kimi Code 2.11.0 on Linux in containers without a network, against a mock model.

## D-108 — Gemini CLI shows the line, and its helpers get their own context (2026-12-24)

**Context:** the connection of Gemini CLI added context to every message, but showed the person nothing and left out helpers.

**Decided:**

1. The hook gives `systemMessage`, which Gemini CLI prints under the message.
2. A second hook runs before the tool `invoke_agent` and adds the context to the task of the helper, as in D-106.
3. It returns every field of the call. The documentation of Gemini CLI says that the fields a hook returns are merged into the
   call. Version 0.74.1 replaces the whole call instead and refuses one without the name of the helper.

**Checked:** Gemini CLI 0.74.1 on Linux in a container without a network, against a mock model.

## D-109 — What is asked of each agent, and the numbers as they came out (2026-12-24)

**Context:** the goal was that every message reaches Synaptome in every agent. Some agents stop a plugin or a footer command
after a few seconds, some have no place for a line, and some need an account. Work on them would not make Synaptome better.

**Decided:**

1. Codex and OpenCode must pass every one of at least 200 messages.
2. In Gemini CLI, Qwen Code, Kimi Code, Kilo Code and Pi each kind of message must work, and the result is written down as it is.
   Only a fault of Synaptome is corrected.
3. Claude Code and Antigravity are checked against their documentation, and once by hand before a release.
4. The other agents keep the connection they have. The table in `HOSTS.md` names the level and the limit of each. A plugin for
   OpenClaw was tried and not written: a message sent while a turn runs reaches no prompt hook.
5. In every agent, a failure of Synaptome never stops the agent.
6. Every full round stays in `docs/evidence/host-messages.json`, also the failed ones. `scripts/v2-gate.mjs` counts the raw messages
   again and refuses a round of another package, or a document that says other numbers.

## D-110 — Starting Node.js from a plugin, and a faster scanner (2026-12-24)

**Decided:**

1. The plugins that Synaptome writes look for Node.js in the absolute folders of `PATH`. Before, they started `node` by its name,
   and Windows would have taken a `node.exe` from the open project.
2. Hooks and MCP entries still say `node`. They are command lines that the agent runs in a shell of its choice, and a full path
   with spaces cannot be written in one way that cmd, PowerShell and sh all accept. When an agent uses cmd on Windows, a `node.exe`
   in the open project would run, as it would for any other command the agent starts there.
3. The test that audits 256 KB of hostile text failed twice right after the computer was busy (1,210 and 1,274 ms, limit 1,000).
   For a short time it took the fastest of three attempts. That made the test weaker, so it was taken back, and the scanner was made
   faster instead: the text is joined into sentences once and not up to four times, empty lines are passed over, and five expensive
   patterns are skipped when a character that they require is missing.

**Result (measured):** the text that failed went from about 450 to about 140 ms, and 200 real skills from 5,859 to 3,544 ms. The old
and the new scanner gave the same findings on those skills and on 12,000 random texts. The slowest text known now, `curl -d | `
repeated, still takes about 580 ms.

## D-111 — The hook gives the needed part of a skill at once (2026-12-24)

**Decided:**

1. The distance between the closest skill and the next one says how sure the choice is. When it is 2.7 or more, the skill is chosen
   and the message arrives with the parts of it that are closest to the request. Before, the agent got a list of names and needed
   another turn to read one of them. When it is less, the names are offered as before.
2. At most three parts are given, in the order of the file, with their headings and with code blocks cut to eight lines, within
   `routing.hook.maxTokens`. The text stands in a frame that says where it comes from and that the user's instructions come first.
3. Only a skill that the owner approved is given, after the same check of its files as in `get_capability`, and every delivery is
   recorded as an activation. The way to the whole skill is in the last line.
4. The ranking process does this. A hook that has to answer without it still chooses by words and gives no parts, because the code
   for it would take the hook over its size limit.

**Result (measured, in one process, 200 requests that need a skill and 40 that do not, over 200 real skills):** parts were given for
60 requests, 55 of them from the right skill, and for none of the 40. They take 356 tokens at the median and 653 at most, where the
whole skills take 1,493 and 5,585. The right skill reached the agent, as parts or by name, in 127 of the 200. The limit of 2.7 was
chosen on these same requests, so 55 of 60 is likely better than what other requests will show. It has to be set again when the
language model changes, and confirmed on requests that were kept apart.

## D-112 — The hook collects the outcome, not the model (2026-12-24)

**Decided:**

1. In Claude Code, an observer that runs in the background sees the end of each shell command. When the command ran tests, a type
   check, a linter or a build, it keeps the kind and `passed` or `failed`. The command and its output are not kept.
2. The outcome of a routed request comes from the last result of each kind up to the next routed request. It is marked `observed`.
   What was recorded with `synaptome outcome` or `record_outcome` is marked `reported` and is never replaced by it.
3. Nothing is noted when the exit code may belong to something else: a pipe, `;`, `||`, a command in the background, a command that
   was stopped, or a failure in a chain that has other steps. A common form, `npm test | tail`, is therefore not seen.
4. An observed outcome does not change the ranking. Tests that pass do not show that a skill helped.
5. The installed skill, the instructions and the MCP server no longer ask the model to call `record_outcome`, and they tell it not to
   route again a message that already carries a note from Synaptome. The tool stays for a user who asks for it. Skills installed by
   earlier versions are still recognised and renewed.

**Not done yet:** Codex and OpenCode also report the end of a command. Codex documents the output but not the exit code, so what it
really sends has to be seen in the lab first.

**Checked:** against the hook input in the official documentation of Claude Code, without running it.

## D-113 — A host with a hook on every message is connected by the hook alone (2026-12-24)

**Decided:**

1. Where the hook sees every message, connecting writes only the hook. The MCP server, the bridge skill and the block in the
   instructions file are not written, because the host sends them with every turn, also when a request needs nothing.
2. `--mcp` and `--skill` add them for a person who wants them. They are still the default where no hook sees every message, and
   when the hook is left out.
3. A connection that an earlier version wrote keeps its parts when it is renewed. Nobody loses a server they may be using.
4. The hook names a shell command, `synaptome activate`, for reading a whole skill. This works the same in every host.
5. Some hosts run shell commands in a sandbox that cannot write outside the project. `activate` then opens the database for
   reading only, prints the skill and says that the delivery was not recorded. It serves nothing when the approved skills still
   have to be checked by newer rules, because that result could not be stored.

**Computed, with our own token estimate over the texts that were sent:** 422 tokens for the tools, 131 for the instructions of the
server and 57 for the skill, together about 610 in every turn. The instructions block, where a host has one, is another 192.

**Not done yet:** reading a skill in the sandbox of Codex, and `bridge verify` in Claude Code with the shell command, were not
tried in the agents themselves. The rounds in `docs/evidence/host-messages.json` were made with the server and the skill connected.

## D-114 — A small step gets no skill (2026-12-24)

**Problem:** requests such as correcting a word, asking for a version number or creating a folder got the names of skills, and
sometimes a part of one. Closeness alone does not help: a question about `package.json` is close to a skill about versions.

**Decided:**

1. The ranking process already has the meaning of the request as 384 numbers. A weight for each of them gives a score, and a request
   with a score of 0.6 or more is a small step. The person sees that no skill is needed, and the agent gets nothing.
2. Only a request of at most 24 tokens can be a small step. Length alone was tried and refused: a limit of 12 tokens would have
   taken the skill from 91 of 96 short requests that need one. A rule about file names was refused for the same reason.
3. A request that names a skill, as `/name` or by a name of two words or more, is never a small step.
4. The weights are learned with `scripts/small-steps.ts` from 400 short examples in `packages/language/data/small-steps.json`, written
   for this purpose. They belong to one language model and are ignored with another, so they are learned again when it changes.
5. A hook that gets no answer from the ranking process in time still decides by words, as before.

**Result (measured, 200 real skills, requests that were not among the examples):**

| Requests | Got something, before | After |
|---|---|---|
| 83 small steps | 17 | 0 |
| 200 long requests that need a skill | 144 | 144 |
| 130 short requests that need a skill | 80 | 77 |
| 40 requests that need no skill | 2 | 1 |

The examples and three of the four sets were written by the same author, so other requests may do worse. The examples were extended
once after a first measurement on these sets. The 12 simple tasks of the proof were not used for any choice; three of them were
known to get text before this work started. After it, all 12 were checked once in the built package: each was shown to the person,
and none got any text.

**Not done yet:** in the public set of 52 languages, about 13 of 100 short requests to a home assistant, mostly greetings, sums and
definitions, count as small steps although a skill for them exists there. This has to be weighed again with the next language model.

## D-115: The ranking process keeps what has not changed

**Problem.** The hook waits 120 ms for the ranking process. With 200 skills half of the answers took more than 54 ms and 5 of
100 more than 76 ms, and with 10,000 it came too late, so the hook did the work again and took half a second.

**Decision.**
1. A row in the database counts every change to a skill or to its vectors, made by triggers. The process reads the list of
   skills again only when the count or the rule for usable skills has changed, so a skill that was blocked by another
   program is gone from the next answer.
2. The first vectors of all skills lie in one block, and the details of at most 2,000 skills stay in memory.
3. The database connection that ranks keeps 64 MB of pages. A search reads the wide table only for the rows it returns.
4. The nearest English word of a foreign word is kept, up to 5,000 of them.
5. Before it reports that it is ready, the process decides eight practice requests. They are not stored.
6. The hook waits one more millisecond for every 50 skills, at most 500 more.

**Measured** on one Windows laptop with other programs open. Decisions on 453 development requests did not change by a
byte, nor did the ranking of 1,000 and 10,000 synthetic skills. The whole hook, start of the process included, over 80
requests, two runs each:

| Skills | Middle | 95 of 100 within |
|---|---|---|
| 200 | 195 to 214 ms | 226 to 277 ms |
| 1,000 | 193 to 212 ms | 228 to 268 ms |
| 10,000 | 229 to 266 ms | 273 to 330 ms; without the narrow search and points 5 and 6: 502 and 613 ms |

Starting an empty Node.js program took 76 to 104 ms of that. On the twelve simple tasks 95 of 100 calls ended within 203
and 222 ms, so the limit of 200 ms is not met yet on a busy machine.

**Rejected.** Keeping prepared statements: after another process changes the schema they return the old columns. Mapping
the file into memory: equal in speed, and on Windows it blocks replacing the file.

## D-116: A small step is decided before any ranking, and gate G5 measures it

**Problem.** For a small step the ranking process ranked all skills, matched words, and then threw the result away.

**Decided:**

1. Right after the request has its 384 numbers, a small step that names no skill is decided. Nothing is ranked. The rule
   about names now looks at every skill that may be used, no longer only at those close to the request.
2. `scripts/proof/simple-check.ts` installs a package file into a folder of its own, connects one host, and sends the
   twelve frozen simple tasks to the hook, in an empty home and in one with 200 skills. `scripts/v2-gate.mjs` reads the raw
   calls: every task shown in every call, not one character added, and 95 of 100 calls within 200 ms.

**Measured.** The process answers a small step in 15 ms instead of 32. The decisions on 453 development requests are the
same. In the packed build all 960 calls were shown and added nothing. 95 of 100 calls ended within 203 to 217 ms on a laptop
with other programs open, where an empty Node.js program needs 104 to 117 ms. So the gate does not pass yet; it has to be
measured again on a quiet computer.

**Tried and not kept.** Node's compile cache: 175 and 181 ms in the middle against 167 and 172 without it. Leaving the process at once
after the answer: 1 to 4 ms, within the noise. The whole hook as one CommonJS file: 10 ms less in the middle, nothing at the
slow end; this is the next thing to do if a quiet computer still needs more than 200 ms.

## D-117: An agent without a hook can be started with a request that was routed first

**Problem.** Eight agents that have a command line give no hook that can add to a message. In them Synaptome is asked only when
the model decides to.

**Decided:**

1. `synaptome run <agent> "<request>"` routes the request as the hook does, shows the line, and starts the agent with the request
   and the note. The exit code is the one of the agent.
2. The agent starts in every case. When Synaptome cannot run, the agent gets the request alone.
3. How an agent is started is a part of its built-in description, with the page that documents it. A description that a user
   adds may not contain it, because an argument can switch off the questions of an agent.
4. On Windows many agents are batch files, and a request with a line break or a quote cannot be given to one safely. Such a
   request goes into a temporary file, and the agent is told to read it. The file is removed when the agent ends.
5. An agent that has a hook is refused here, with the command that connects it.

**Checked** with a stand-in program on Windows. The real agents were not started: the commands come from their documentation.

## D-118: How gate G4, languages, is measured

**Decided before the sealed part was measured:**

1. The requests of the 52 languages come from a public set, MASSIVE 1.1. Its test part is used once, for the final package. The
   same four requests for each skill are taken in every language, chosen by a hash of their number. `frozen.json` holds the
   hashes of the sources and of the chosen numbers, and the gate refuses other requests.
2. Beside them: Hebrew requests with a name or a thing in English, Hebrew and English requests with one or two typing
   mistakes, Hebrew in Latin letters, and Hebrew with English words in Hebrew letters. The last two were written by an agent
   that did not see the router. The requests that need no skill are the sealed ones of the real collection.
3. The library has 60 skills with English descriptions, one for each kind of request in the public set.
4. The gate counts the ranking: the right skill is among the first three. `language-check.ts` also prints how often the right
   skill reached the agent. That number is lower, because a small step gets no skill and a distant skill is not named. Both
   are published.
5. The public set is only read from a file given on the command line. It is not a part of the package.

## D-119: Hebrew in Latin letters is turned back into Hebrew, and short requests keep their gate

**Problem.** On the development requests the right skill was among the first three for 15 of 60 Hebrew requests in Latin
letters, against two of three for ordinary Hebrew. The encoder has seen almost no text of this kind.

**Decided:**

1. The process that ranks turns such a request into Hebrew before it is encoded and before its words are matched. Every Latin word is
   split into sounds, and the closest of 63,683 Hebrew words is taken: how far the letters are from the sounds, and how
   common the word is. The request is stored and shown as the person wrote it.
2. The words and their order come from the Hebrew half of the NLLB sentence pairs (ODC-By 1.0, named in NOTICE). The file has
   798 kB. No maintained library was found that does this, so it was written here.
3. A text counts as Hebrew only when it holds a word that is a sign of Hebrew and its words are close to Hebrew ones as a
   whole. English words inside it stay English.
4. Without the ranking process the hook matches the words as they are.

**Measured on development requests:** 55 of 60 are recognised, and 37 of 60 have the right skill among the first three. The
limit is now the encoder. Of 704,444 requests in 51 other languages 155 are taken for Hebrew by mistake.

**Tried and not kept.** Giving a short request a skill when one is very close and the request names no file. With 200 real skills
it changed nothing for the 200 requests that need a skill, gave 2 more of 130 short ones a list, and `run the tests` and
`install dependencies` got a skill they do not need.

## D-120: A request that was cut off is counted, and the gates add the tokens up themselves

**Problem.** In 9 of the 60 sessions that were measured without Synaptome, at least one request ended without a report of its tokens.
The frozen analysis refuses such a session. Every session that reaches its time limit ends in the middle of a request, so
one of them would have stopped the whole proof.

**Decided, before any session of the proof ran with Synaptome:**

1. A request that the agent left, or whose answer ended in an error of its own, is counted in full: its input with the layout and the
   tokenizer of the model, and as output what had arrived. In the sessions measured so far this count and the report of the
   model server were the same for the input. The recorder keeps the answer of such a request.
2. A request that the model server refused (400 to 499) cost nothing and counts nothing.
3. When the model server broke or failed, the session has no count and runs again.
4. A session with Synaptome that solved its task without a request to the model used 0 tokens. If the task was not solved,
   the session has no count.
5. The analysis, the tasks and the settings did not change.

**The gates for savings and quality** read the requests of every session, add up their tokens and turns, and compare them with
the summary. Each job says which package, agent, model, limits and skills it ran with. A session with Synaptome from another
package, other settings, a changed analysis or a missing session fails both gates.

**Known limit.** The gate does not run the checks of a task again, because that would run code the model wrote. It takes from the job
whether a task was solved.

## D-121 — The sessions of the proof run with one package, built once (2026-12-25)

**Context:** The gate accepts a session only when it names the hash of the package under test. `run.ts` took a program and a package
separately, so a session could name one package and run another. The workflow gave Synaptome to no job.

**Decided:**

1. `run.ts --package <archive>` unpacks the archive and runs what is in it. `--synaptome` is gone. An archive without the
   language model is refused.
2. One job of `proof-trial.yml` builds the package, and every job with `"synaptome": true` gets that same file. The job stops
   before the build when the files of the language model are not in the branch.
3. The image of the agent holds the plugin library of OpenCode, because the container has no network. It is copied into the
   account only for sessions with Synaptome, before the clock starts. A person waits for that download once (D-104).

**Checked:** tests of the unpacking and of the workflow file. The workflow itself has not run with Synaptome yet.

## D-122: The estimate of tokens has a weight for each script (2026-12-25)

**Problem.** What Synaptome adds to a conversation is cut by an estimate of its tokens. The estimate had one weight for every
script that is not Latin or East Asian, and none for Latin letters with marks. It was never compared with a tokenizer. Measured
on 600 requests in each of 52 languages with the public tokenizer of the proof model, it gave between 0.26 (Amharic) and 1.71
(Russian) of the real number.

**Decided.** Weights for five groups of letters, chosen on the training part of the same public set and checked on its development
part: between 0.80 (Welsh) and 1.40 (Russian), and 51 of 52 languages at 1.21 or less.

**A test changed.** One test required Hebrew to cost at least twice and Chinese four times as much as English per letter. On the
development part the tokenizer gives 1.8 and 3.6 times per character, so the test asked for more than the real number. It is replaced by sentences in 15 languages with their real
number of tokens, which the earlier estimate does not pass.

**Known limit.** Other models have other tokenizers. The number stays an estimate and is shown as one. The proof counts tokens with
the model's own reports, not with this.

## D-123: A request in another language is ranked by its own words and by their English reading (2026-12-25)

**Problem.** The encoder places requests in some languages far from the English text of the skill they need. The word table reads the
same request into English word by word. That reading loses the grammar but keeps the subject.

**Decided.** The ranking process encodes the request and its English reading and ranks by the point halfway between the two. An
English request is encoded once, as before. The small-step check still looks at the request itself.

**Measured** on the development sets with the encoder of today:

| Set | Before | Halfway |
| --- | --- | --- |
| 200 real skills: right one in the first three, of 200 requests | 146 | 147 |
| 200 real skills: right one reached the agent | 129 | 145 |
| 200 real skills: requests without a need that got a skill, of 40 | 1 | 1 |
| 1,005 real skills: right one in the first three | 127 | 130 |
| 1,005 real skills: right one reached the agent | 122 | 133 |
| 1,005 real skills: requests without a need that got a skill, of 40 | 3 | 5 |
| 52 languages, first three, mean of the languages, in percent | 69.9 | 71.2 |
| The weakest language, Khmer | 33 | 51 |

**Cost.** One more encoding for a request that is not in English. The two more wrong matches with 1,005 skills are the price at
today's thresholds, which are set again when the encoder is final.

## D-124: The closeness a skill needs grows with the library (2026-12-25)

**Problem.** D-098 fixed the closeness at 0.74 for every library. With 200 skills that turned away right skills, and with 1,005
skills 8 of 102 requests that need no skill got one, because the closest of many skills is closer by chance.

**Decided.** 0.65 up to 200 skills, and 0.087 more for each time the library grows by a factor of e: 0.79 with 1,005 skills. A skill
is handed over alone when its score is 3 above the next one (2.7 before).

**Measured** after D-123 on the development set of 200 requests and on 102 requests that need no skill, 62 of them written for this
before any score on them was seen:

| Library | Right skill reached the agent, before | After | Requests without a need that got a skill, after |
| --- | --- | --- | --- |
| 200 real skills | 145 | 164 | 4 of 102 |
| 1,005 real skills | 133 | 123 | 4 of 102 |

**A test changed.** The test of what is close enough used 0.72 and 0.76. It uses 0.64 and 0.66 now, the two sides of the new number.

**Known limits.** Above 1,005 skills the number is computed, not measured: there is no larger library of real skills here. With 1,005
skills one of the twelve simple tasks is offered a skill; with 200 none is. The set is small, so the rate of wrong matches is known
to within a few points only.

## D-125: Gate G5 on a quiet computer, and what happens before the ranking process runs

**Measured** on one Windows laptop with little else running, in the packed build, the start of the hook's process included.
An empty Node.js program needs 50 ms there. Over 50 development requests:

| Skills | Middle | 95 of 100 within |
|---|---|---|
| 200 | 108 ms | 119 ms |
| 1,005 | 112 ms | 129 ms |
| 10,000 | 144 ms | 163 ms |

The twelve simple tasks, 240 calls in an empty home and 240 in one with 200 skills: all shown, nothing added, 95 of 100 within
103 and 105 ms. This passes gate G5 for that package. The final package is measured again.

**Corrected in the measurement.** Two earlier runs with 200 skills failed: five calls added text. A note of a process that had
ended was still in the home, so the script took the process it had just started for ready. It now removes the note first. The
failed runs are kept.

**Limit.** What those runs showed is real for the two seconds before the ranking process is ready. The hook then decides by
words alone, and three of the twelve simple tasks get a list of close skills, named as not verified. The list stays: when a
skill is needed and none was chosen, it holds the right one for 73 of 200 development requests with 200 skills, against 24
lists for 235 requests that need none. A connected agent that reports the start of a session starts the process at that
moment, before the first message.

## D-126: The multilingual word table is not shipped (2026-12-25)

**Problem.** The package held a table of 69 MB that reads a request in another language into English word by word. The encoder came
later and reads the same languages itself. Whether the table still helps beside it was never measured.

**The bar, set two days before the measurement:** the table stays only if it brings the right skill five points more often, or
fifteen points in Hebrew, without more offers to requests that need no skill.

**Measured** on the development set of 200 requests with real skills, and on 235 requests that need none:

| Library and way | Right skill in the first three, with / without | Reached the agent, with / without | No need but offered, with / without |
| --- | --- | --- | --- |
| 200 skills, ranking process | 147 / 148 | 164 / 160 | 8 / 8 |
| 1,005 skills, ranking process | 130 / 121 | 123 / 113 | 8 / 7 |
| 200 skills, words alone | not measured | 79 / 66 | 40 / 7 |
| 1,005 skills, words alone | not measured | 60 / 48 | 52 / 14 |

The bar is not met. Where words alone decide, the table offers a skill to 17 of 100 requests that need none.

**Decided.** The table, its reader and the script that built it are gone. Hebrew keeps its own word list. The words of other languages
stay as they are and the encoder reads them. The test of eight other languages keeps its demand, at least 60 of 100 found and nothing
offered without need, and now runs with the encoder: 28 of 39 found, none of 16 offered.

**Known limits.** On a public set of requests in 52 languages the mean of the first three stays where it was (69.0 with the table, 68.9
without), but Khmer falls from 58.7 to 28.3: the encoder knows no word of it and splits it into letters. With 1,005 skills ten requests of 200 that got the right skill with the table do not get it now, eight of them in
languages other than Hebrew and English. Before the ranking process is ready, or when it is turned off, a request in such a language
finds a skill only through words it shares with it.

## D-127: OpenCode gets the names of the closest skills instead of a description of every skill (2026-12-25)

**Problem.** OpenCode writes the name, description and location of every installed skill at the end of its instructions, and sends them
again with every call to the model. With 200 public skills that list is about 22,500 tokens (estimated from its length).

**The bar, set before the measurement:** at least 1,000 tokens less in every call, and at most one of 20 needed skills missing
from what the agent sees. Three of 20 missing, and the change goes out.

**Decided.** The plugin of OpenCode and Kilo Code replaces the list, through the hook these agents offer for it, by the names of the skills
closest to the first request of the session: fifty, or a tenth of a longer list, at most a hundred. No file changes.

- The names are chosen once and stay for the session, so the start of every request stays the same and the cache of the
  provider keeps working. A first message that asks for no work, such as thanks, chooses none; the next one does.
- A skill that is unknown to Synaptome, blocked, or not yet read by the ranking process keeps its full entry.
- Without an answer within a second, with a list in another form, or when less than 300 tokens would be saved, the list stays whole.
- The skill tool of the agent still loads every installed skill by its name.

**Measured** on 200 development requests that need a skill. The tokens are estimated from the length of the text:

| Installed skills | Tokens of the list, before / after | Needed skill not named | Time of the ranking process, median / 95 of 100 |
| --- | --- | --- | --- |
| 200 | 22,548 / 232 | 4 of 200 | 25 / 47 ms |
| 1,005 | 94,343 / 455 | 8 of 200 | 26 / 47 ms |

With fifty names for 1,005 skills, 14 of 200 were not named, more than the bar allows. That is why a longer list gets more names.

**Known limits.** A later request on another subject finds its skill only among the names that Synaptome adds to that message, not in
the list. A session that is opened again after the agent was restarted chooses its names anew. This was tested against the
published interface of versions 1 and 2, not yet inside the running agent.

## D-128: The texts of tools are sent without what is no rule (2026-12-25)

**Problem.** OpenCode sends the description of each of its tools with every call to the model: 15,132 characters for ten tools in a
recorded request. In 60 recorded sessions four of the ten were never called.

**The bar, set before the measurement:** at least 20% less in the descriptions, and the right tool with valid arguments chosen at
most one point less often, on at least 100 requests, three times each. Otherwise the change goes out.

**Decided.** The plugin of OpenCode and Kilo Code shortens each description by fixed rules, without a model.

- What stays: the first sentence, and each sentence with a condition, a prohibition, a format, a number, a limit, a default or a
  warning about deleting, paying, sending or publishing. An item that starts with a label, such as the name of an agent,
  keeps its first sentence.
- What goes: examples, sentences that say again what was said, and sentences without any of the above.
- Names, parameters, types, allowed values and required fields are not touched.
- A text that is not in English stays whole, because its rules cannot be recognised safely.
- A tool that is hardly used keeps only its first sentence, its labels, its warnings and what must or must not be done. After
  twenty sessions these are the tools that none of the last twenty used. Before that they are `task`, `todowrite`, `webfetch`,
  `websearch` and `skill`. The names of used tools are kept in `cache/tools-<agent>.json`, and nothing else about the session.
- The texts are fixed when the agent starts, so the start of every request stays the same and the cache of the provider keeps
  working. A tool that was used gets its longer text at the next start.

The plugins are now ordinary files in `packages/service/plugin` instead of text inside another file, so that they are checked and
tested like the rest of the code.

**Computed** on the ten descriptions of that request: 11,894 characters (21% less) if every tool were in use, 9,369 (38% less) for
a new installation.

**Measured (2026-12-25, gpt-oss-20b, OpenCode 1.19.6, 118 requests, three times each):** the right tool with valid arguments in 75.4%
of the choices with the short texts and in 69.8% with the whole ones, 5.6 points more (95% interval 0.6 to 10.7). A call took 5,089
tokens in place of 6,266. In the running agent the descriptions were 9,868 characters in place of 15,132. The bar is met. Other
models were not measured. **Known limit:** the parameters of the tools are sent whole.

## D-129: The computer of the proof runs has a search program, and the first baseline does not count (2026-12-25)

**Problem.** OpenCode searches files with `rg`. When it is missing, OpenCode downloads it, and the container of the proof runs has no
network. In the 60 recorded sessions of the first baseline all 206 searches (169 by file name, 37 by content) ended with
"ripgrep execution failed". The agent had to find its way without them, which no user of OpenCode has to do. An arm with Synaptome
would have looked better than it is, because anything that helps to find files would have made up for the fault.

**Decided.**

- `scripts/proof/agent.Dockerfile` installs `ripgrep`, for every arm alike.
- The numbers of the first baseline are kept as they are, marked as measured without a search program. They are used neither for
  the proof nor for the pilot. The baseline is measured again before the pilot. No bar changes.
- `scripts/proof/tool-choice.ts capture` lets the real agent search once by name and once by content and fails when either does not
  find the file.

**How the choice of tools is measured (for D-128).** `scripts/proof/tool-choice.ts` records what OpenCode sends with Synaptome
connected, once with the whole tool texts and once with the short ones; names, parameters and instructions must be equal. The
model of the proof then gets each of the 118 requests of `scripts/proof/tool-cases.ts` three times with each text. A choice counts only
if the first call names the right tool, its arguments fit the parameters of the tool, and they say what was asked. The bar is
the one of D-128. The workflow `tool-choice.yml` runs it on the branch of the proof. The same recording shows whether the short
list of skills (D-127) arrives in the running agent; there the answer of Synaptome is replaced by a fixed one.

## D-130: A local index of the code of a project, with our own finder of definitions (2026-12-25)

**Problem.** An agent looks for code by trying file names and words, reads whole files, and sends all of it to the model again on
every turn. An index on the computer of the user can name the place at once.

**Decided.** `packages/code` keeps one SQLite file for a project: the definitions of each file (name, kind, lines, header, depth),
pieces of at most 750 letters, and the words of both, with names split into their parts. It is a cache: a damaged file or one of
another version is made again. Nothing uses it yet; how it reaches the agent is decided and measured part by part.

**Why our own finder.** Libraries with a syntax tree need a program for each system or a grammar file for each language, 8.5 MB and
more, and the index needs only where a definition starts and ends. `definitions.ts` and `languages.ts` do this for thirteen
languages in 270 lines. If a later part has to change code by its tree, a library is considered again.

**Why `ignore`.** The rules of ignore files have many cases (exceptions, folders, order). The library is MIT, has no dependencies,
no install script, and takes 134 KB.

**Measured (2026-12-25).**

| What | Bar | Result |
|---|---|---|
| Definitions found, this project against the TypeScript compiler | 95% | 4,843 of 4,843; end line exact 99.9% |
| Definitions found, 332 files of another TypeScript project | 95% | 99.6% of 3,227; end line exact 99.4% |
| Definitions found, 300 files of the Python library against its own parser | 95% | 9,050 of 9,050; end line exact 99.99% |
| Definitions found, samples of thirteen languages checked by hand | 95% | 170 of 173 at first, all after three corrections |
| Right file in the first five, half of the questions that was not used for tuning (422), once | 10 points more than plain full text search | 78.7 against 68.2 |
| First build, 10,000 files, 108 MB | 30 s | 23 to 25 s |
| One changed file | 100 ms | 3 ms |
| A search in 10,000 files | 50 ms | 12 to 26 ms |

The questions are the first sentences of descriptions in the Python library, with the descriptions removed from the files, and the
messages of the history of this project. The gain differs: 72.7 against 45.5 here, 79.6 against 71.7 in the Python library, which
alone is below ten points. After that measurement small words of a question were left out of the search; this was tried on the
tuning half only (Python 83.6 to 83.8, this project 77.6 before and after). The samples were written for this test, so they say less about code of others
than the first three rows.

**The measurement of D-128 is started again.** Its first run ended without a result because of two faults of the script, not of
the product: it gave up a request after five minutes, and it stopped when the server could not read an answer of the model. Now it
waits, and such an answer counts as a wrong choice, in both arms alike.

## D-131: The code that a request names can be given with the request; off until it is measured (2026-12-25)

**Problem.** "Make src/retry.js do what README.md says" costs the agent one or two turns that only read these files, and every
turn sends the whole conversation again.

**Decided.** `code.inRequest`, off by default. The prompt hook then adds the parts of the project that the request names:

- a file, whole up to 6,000 characters; a larger source file as its definitions with their lines; other large text as its first
  ten lines;
- a folder, as its files when they are few and fit together, otherwise as at most 60 names;
- a name of code (`readPlan`, `read_plan`, `plan()`), as the body of its one definition, or the places when there are several.

The whole addition is at most 9,000 characters and never makes the context longer than 9,800, because an agent cuts at 10,000.
The text is marked as data. A part is given once in a session, again when it changed, and again after the conversation was
compacted (Claude Code and the first generation of the OpenCode plugin tell the hook; other agents do not).

**Nothing is added** when the request is as short as a small step (24 estimated tokens), names nothing that exists, or names
only an everyday word that is also a folder (`test`, `docs`, `build`). Hidden files, ignored files, links, binary files and files
that hold a key are never sent, and nothing is read in the home folder or above it.

**Why a bundle of its own.** The hook loads 28 KB more only when it needs them, so requests without this step start as fast as
before. The limit of the hook bundle stays 150,000 bytes; the new bundle has its own limit of 40,000.

**Bar, set before measuring.** 10% fewer tokens in a session, no task lost, at most 30% of the additions unused. If it is not
met, the step goes out.

**The rule was changed after a result was seen.** In the first series (45 sessions against 45, one open model) the saving was 24.3%, with an 80% interval from
2.0% more to 43.5% less, 29 tasks solved against 23, and 71% of the attached files unused. The third condition failed. The owner of the project then decided,
knowing this result, that it is reported as failed and no longer decides. Tokens and solved tasks decide, with the same limits, only on new sessions: 90 against 90,
looked at once, after all of them have ended.

**A stricter check of simple tasks.** `simple-check.ts` asked its twelve requests in an empty folder, where nothing can be added
by mistake. Each request is now asked in a folder with the files of its task.

## D-132: A map of the project with the first request, and definitions beside a search; off until they are measured (2026-12-25)

**Problem.** In sixty recorded sessions without Synaptome the agent called its file tools 206 times to learn what is in the
folder, and listed folders in the shell on top of that. All 206 failed because a program was missing in the container (D-129),
but patterns such as `store`, `docs` or an empty one would find nothing with it either.

**Decided.** Two more settings beside `code.inRequest`, both off by default.

- `code.map`: the first request of a session that is longer than a small step brings a map of the project. Up to 60 files:
  every file with its size, by folder. More: the number of files in each folder, from at most 1,000 files. At most 2,000
  characters, once in a session, and not when the request already brings every file.
- `code.inSearch`: after a search of the agent (`grep`, `glob`, or a search program in the shell that does not read the output of
  another program) the hook `after-tool` adds at most five definitions of the longest name in the pattern, in 1,500
  characters: the same name first, then other case, names that start with it, names that hold it; code before tests. Each one
  is checked on the disk. What a short result already shows is left out, a constant stands without its value, and the same
  addition is given once in a session. A search for files that found nothing brings the files of that folder instead.

**When it fails.** The result of the tool stays as it was. The plugin waits two seconds at most and asks no more in that process
after a failure or when the setting is off.

**Only for small projects so far.** Up to 200 files and 2 MB are read at the moment of the search. Larger projects need the index
of D-130, which has the same query, but nothing builds it yet.

**Where.** Both generations of the OpenCode plugin call it. Other agents are connected if the measurement says that it helps.

**Bars, set before measuring.** Map: 3% fewer tokens in a session with its own cost counted, no task lost. Search: 10% fewer
follow-up searches, at most 150 ms for 95% of the calls. What misses its bar goes out.

**Time, measured (2026-12-25, this computer, whole process, 25 calls each, 95th percentile).** Beside a search 113 to 135 ms; a
first request with both parts 160 to 190 ms.

**How they are measured.** The fifteen tasks of `scripts/proof/mixed/develop.ts`, three rounds, four arms with the same package:
Synaptome alone, and with each of `code.inRequest`, `code.map` and `code.inSearch`. `run.ts --settings` switches them on, and
`--without-ranking` allows a package without the language model. Such a run says so in its record, and the gate refuses it as a
proof.

**Corrected on the way.** Codex keeps about 2,500 tokens of what a hook adds and shows the middle of a longer text no more, so
the additions to a request stay under 7,500 characters there. A compaction before a small step was forgotten; now any request or
search that follows it clears the memory of what was given.

## D-133: Long results of commands are shortened, and kept whole beside; off until it is measured (2026-12-25)

**Problem.** What a tool prints stays in the conversation and is sent again with every later request. Tests, builds and logs print
hundreds of lines that say that all is well.

**Decided.** `packages/output`, called by the hook `after-tool` with the command, its text and its exit code. Setting
`output.shorten`, off by default.

- Never touched: commands that show files (`cat`, `sed`, `awk`, `git show HEAD:file`, also as one part of a chain or inside
  another program), formats for programs, JSON other than a list, results up to 240 characters, and results that would lose less
  than 400 characters. No line of a diff goes out by its form, only what is past 100 lines of a part or 500 in all.
- A search that prints lines around its hits keeps all of them.
- Without loss: colours, progress lines that were drawn again, equal lines in a row, a folder that repeats in a list of files.
- With loss, only when the exit code is known: lines whose form came six times or more, with numbers, paths and addresses masked.
  Kept are the first and last of each form, lines that look like an error or a warning, the first eight failure reports whole and
  the headings of the others, and the last ten lines. `git log`, `git diff`, search results and lists in JSON have their own rules.
  The form of a line decides, not English words, so a log in any language keeps its unusual line.
- The whole text is kept first: `cache/output`, one key for a command and its text, 10 MB each, 200 results, 30 days, readable only
  by its owner, removed with the session history. The last line of the short text gives the command that prints it. What cannot be
  kept is not shortened.

**When it fails.** The result of the tool stays as it was. The plugin waits two seconds at most.

**Where.** Both generations of the OpenCode plugin. Claude Code can replace a result too, and the answer has the shape its
documentation asks for, but nothing connects it yet. Codex only adds to a result.

**Corrected on the way.** A review of the finished code found losses that the samples did not show: repeated lines of code left
out of `git show` and `git log -p`, JSON objects treated as logs, cut lines and library frames that were not counted and so not
kept beside, and an error lost under a progress line. Each has a test now.

**Bars, set before measuring.** 5% lower median cost of a session, at most 2 points fewer solved tasks, at most 10% of the short
results read again in full. Every fact in 60 samples kept and none longer. The cause kept in 28 of 30 failure logs in six
languages. At most 150 ms for 95% of the calls.

**Measured (2026-12-25).** 62 samples in 14 languages, whose facts were written down before the code: every fact kept, none
longer, 66% fewer characters. The code was developed on them. 30 failure logs in 13 languages, written after it and run once: the
cause kept in 30, 78% fewer characters. The same author wrote both. Afterwards paths and addresses were masked too, because five
of those logs were not shortened; the cause is still kept in 30, with 85% fewer characters, and this second number is no longer
that of an unseen set. Whole process on the 40 longest samples, on this computer: 101 ms median, 120 ms at the 95th percentile.
**Not yet measured:** sessions with a model.

## D-134: A small project can come with the first request as a whole; off until it is measured (2026-12-25)

**Problem.** In 60 recorded sessions without Synaptome 59% of the turns only looked around: one file, one folder or one search in
each. No turn read two files. A turn sends the whole conversation again, about 10,000 tokens, while most of those projects held
fewer than 1,000. That recording exaggerates, because every search in it failed (see D-129); the share is counted again in the next one.

**Decided.** `code.whole`, off by default. The first request of a session that is longer than a small step brings every file of
the project in full, if the project has at most 40 files and 8,000 characters. It is all or nothing: a longer project brings
nothing here, and `code.inRequest` and `code.map` do their part. Files that are no text or hold a key are named and not shown. The
rules for ignored and hidden files, links and data are those of D-131. A later request brings only what changed.

**The limit comes from a calculation, not from the tasks.** A file that is read alone costs a turn of 10,000 tokens; what is
attached is sent again in about 13 turns. With five files of which three quarters are read anyway, both cost the same at about
2,900 tokens. The limit is about 2,000.

**Bar, set before measuring.** 15% fewer tokens in a session, the lower end of the 80% interval above zero, solved tasks not
fewer by more than 1 of 45, no task lost. Fifteen development tasks, three rounds, one extension.

**What it does not show.** It helps in small projects only, and the development tasks are small. A number measured on them says so.

## D-135: The agent's own instructions can be shortened by the rules for tools; off until it is measured (2026-12-25)

**Problem.** OpenCode sends about 9,300 characters of its own instructions with every request.

**Decided.** The plugin applies the rules of D-128 to that part, with `SYNAPTOME_INSTRUCTIONS=short`. A sentence that says what to
do stays too, and so does the sentence before one that points back to it. In the recorded text 15% go out: sentences about
character, style and small talk. The first version left out 23%, among them orders such as "go ahead and make the change".

**Never touched.** Everything after the agent's own part: the environment, skills, `AGENTS.md`, and other files of the user or the
project. If the end of the own part is not found, if the text does not begin as the agent's own, or if the user gave an agent this
text, all of it stays.

**Bar, set before measuring.** At least 3% of the tokens of an average turn, compared on the same request; solved tasks not fewer
by more than 1 of 45, no task lost, and at most 5% more turns.

**Not connected.** The second generation of the OpenCode plugin has another form of system text and keeps it whole.

## D-136: Proof runs fetch the language model from its source and never store it (2026-12-25)

**Problem.** The files of the language model are not in the repository, so a package that is built on GitHub ranks by words only. A
proof must run the package that people get.

**Decided.** `scripts/proof/encoder.sh` runs on the runner, only in the workflow of the branch `v2-proof`. It downloads the three
original files at a fixed commit, and `encoder-pack.py` compares them and the packed files with their SHA-256. The Python tools have
fixed versions and checksums too.

**Nothing is stored.** The kept build of a run holds every file except those of the model. Each job packs the model again, completes
the package, and stops if its SHA-256 differs from the one that was built first. So every session still names one package.

**Checked here.** A package that was completed this way has the same SHA-256 as the whole one. The download itself has not run yet.

## D-137: Gate G4 has a new bar and a new set, by the owner's decision after the earlier bar failed (2026-12-25)

**What failed.** The earlier bar was the right skill among the first three for 90% of the requests in each of 52 languages. After
three different attempts the development set stood at 68.9% on average, 87.4% in English and 67.4% in Hebrew. That result stays
recorded, and it stays a failure.

**Decided by the owner, not by a measurement.**

| Requests | Right skill among the first three | Reached the agent |
|---|---|---|
| English and Hebrew, 200 skills | 90% each, at most 5 points apart | 85% each, at most 5 points apart |
| English and Hebrew together, 1,000 skills | 90% | reported |
| English and Hebrew, 600 skills | reported | reported |
| Spanish, Portuguese, French, German, Russian, Chinese, Japanese, public set | 80% each | reported |
| All other languages, public set | reported | reported |
| Requests that need no skill | 95% get none | |

**The new set.** Work requests in English and Hebrew, 150 each, and 140 that need no skill. An agent that had seen neither the
router nor its results wrote them against the names and descriptions of 200 public skills. A second one marked every other skill
that is truly right, among 1,000, before anything was measured. Half is for development. The other half is sealed until the final
package: `scripts/proof/languages/work.json` holds its checksum, its groups and the checksums of the three libraries, and the gate
refuses answers from any other set.

**First measurement, development half, 75 requests in each language.** With 200 skills the right one is among the first three for 49
in English and 45 in Hebrew, and reaches the agent for 47 and 54. With 1,000 skills: 38 and 32, and 30 and 29. Of 70 requests that
need no skill, 50 get none with 200 skills and 59 with 1,000.

**What it says about the earlier numbers.** The older development set gave 160 of 200 skills that reached the agent, and the limits
of D-124 were chosen on it. The new set was written by somebody else and is far lower. It is the number to believe.

## D-138: A series of proof sessions starts only after the agent's tools have worked (2026-12-25)

**Problem.** The first baseline of 60 sessions ran in a container without a search program, so all 206 searches of the agent
failed (D-129). Nothing stopped the series.

**Decided.** Before the first session, `scripts/proof/tools-check.ts` runs the agent in the same container against the model of the
tests. It reads, lists, searches, runs Node.js and Python, loads a skill, edits and writes. If one of them fails, the series ends
with the name of the tool and its error, and nothing is measured.

**Also corrected.** `scripts/savings-model.mjs` counted a run in which a capsule solved the task in one turn as a run without a
capsule. It counts it as solved by code now. The total of a measured run did not change.

**Not run yet with a real agent.** The first series on GitHub is the first real check.

## D-139: Short requests that a model writes once for each skill are tried for the ranking (2026-12-25)

**Problem.** Descriptions of skills say what a skill is, in English. People write what they need, often in another language.

**Tried, not decided.** `scripts/proof/phrases.ts` asks the open model of the proof runs for five requests in Hebrew and five in
English for each skill, from its name and description only. They join the sentences of the skill, with the same weight. The model
never sees a request of a test set. Every token it reads and writes is counted.

**Bar, set before writing any of them.** On the development half of D-137, with 200 skills: at least 6 of 75 more in Hebrew among the
first three, at most 1 fewer in English, and 95% of the requests that need no skill get none. The installation stays within 200 MB
and the hook within 200 ms. If this fails, nothing of it reaches the product.

## D-140: A job that repeats becomes a program, and the program works alone only after two equal results without it (2026-12-25)

**Problem.** A weekly report costs an agent the same tokens each week, although only the week changes.

**Decided.** `packages/capsules`, setting `capsules.enabled`, off. With it on:

- Before a request that is not a small step, the text files of the project are kept on this computer: at most 200 files and 2 MB,
  never a file that holds a key, 40 examples for a project, 30 days. After the work the files are compared.
- The second time a request of the same kind comes, the agent is asked to do it with a small program: a function of a few values and
  the files, which returns the files to write. `synaptome capsules learn` runs it, writes its files and runs it on the earlier
  request too. If the results differ, the agent sees the first line that differs and decides by the rules of the project.
- The program works alone only after two runs that were done without it gave exactly its result, with other values. After a result
  that differs, two new ones are needed. A result of the program that was corrected counts as one that differs; after the second
  correction the program is not used any more.
- Before it writes, each file that it read must look like the earlier ones: the same columns, kinds of values, order of day, month
  and year, names in JSON and forms of lines, and no new word in a place where the program compares words or where there was always
  the same one. A value that was in the files each time before must be in them now. A file that it did not read must be the same,
  and none may be new or gone, except the inputs and results of other requests. Each number, path and quoted text of the request
  must be one of its values. Otherwise nothing is written, and the agent gets the program and the reason.
- When two readings of a request give the same result, nothing is learned from it.
- All files are written or none. `synaptome capsules undo` takes them back, unless somebody changed them after.

**The program has no rights.** It runs in a process of its own with the permission model of Node.js, without files, processes,
modules, clock, chance or code made from text, for at most one second for each input, five in all, and 256 MB. It cannot write to a hidden folder, outside the
project or through a link.

**Checked, not measured with a model.** With a simulated agent that makes no mistakes, on the 32 development tasks: 32 right results,
12 of them by a program alone. All 8 versions with a changed file or rule were stopped and explained. The entry conditions were
tuned on the same tasks.

**Reviewed.** A reviewer who had not seen the package tried to make it write a wrong result, and did so in ten ways: among them a
changed rule in a file with a number in its name, `NaNkg` in a result, a unit that differs only in its letters, a name that is in no
file, dates in another order, and two values taken for each other. Each has a test now. A changed meaning that leaves no trace in
the files or in the request cannot be seen; the undo command is for that.

**Time of the hook, on a computer that was not idle.** A request that repeats nothing takes about 25 ms more. A job that is done by a
program takes about 180 ms more, so its message waits longer than 200 ms, once, in place of a whole session.

**Limits.** Requests of up to 24 tokens are not looked at. Agents without a hook for each message do not have this. The bars for
turning it on by default were set before the build: no wrong result, a program for 3 of 4 kinds of jobs by the third time, 90% fewer
tokens where it ran, no fewer solved tasks, and at most 1.5 times the usual cost for the run that writes it.

## D-141: After an edit, Synaptome runs the check that the agent ran before (2026-12-25)

**Problem.** An agent changes code, runs the tests, reads their output, changes again, and at times says that it is done without a
last run. Each run of the tests costs a whole turn.

**Decided.** `packages/checks`, setting `checks.afterEdit`, off. With it on, in the plugin of OpenCode and Kilo Code:

- When the agent ran a check itself (tests, types or lint), the same command runs again after each later edit of a code file, and the
  result of the edit says that it passes, or which lines say why it fails, in at most 600 characters. The same failure twice is one line.
- Before the agent ran one, the first edit names the check of the project once: its test script, or what its files show.
- Only a command that is nothing but checks is repeated: no other step, no redirect, no option that changes files, and no script that
  publishes, installs, deletes or uploads. It never runs a command that the agent did not run itself.
- It ends for the session after a check that takes more than 10 seconds, after one that changed a file of the project, and after six runs.
- An agent that may keep its commands in a sandbox gets only the name of the check, because this one would run outside of it.

**Bars, set before the measurement:** 3 points more solved tasks, at most 5% more tokens for a session, and more than 80% of the
messages about a failure right; out when more than 20% of the reminders were not needed. The 24 tasks are in
`scripts/proof/mixed/develop-checked.ts`, written by an agent that had not seen this code.

**Room in the hook.** The part that runs a person's own status line moved to a file that is loaded only when there is one.

## D-142: A long tool result is sent whole only while the model still works with it (2026-12-25)

**Problem.** The result of a tool is sent again in each later turn. In 60 recorded sessions, long results that the model had already
seen twice were 11% of all tokens, and 28% in tasks with logs and data.

**Decided.** `packages/service/plugin/history.js`, with `SYNAPTOME_HISTORY=short`, off. In the first generation of the OpenCode
plugin and in Kilo Code, in the copy that goes to the model:

- A result of more than 3,000 characters keeps 300 at each end after two more turns, with a line that says how much is missing and how
  to get it. Code is read to be edited, so it stays whole up to 12,000 characters and for four turns.
- When the same part of a file is read again, the older copy is cut at once.
- Only when it pays: what is saved in the next six turns at the price of cached input must be more than the cost of writing
  the messages after it to the cache again. The newest turn is not in the cache yet, so it does not count.
- What was cut stays cut in the same way, so the start of the request does not change again.
- Never cut: a call that failed, the text of a skill, the answer of another agent, a result with a message of Synaptome.

The session that the agent keeps is not changed.

**Computed on the recorded sessions, not measured with a model:** 10.4% fewer tokens, 25% in tasks with logs and data; 18 results cut, 3 of
them asked for again; the price of the messages 7.7% lower. The limits were chosen on the same sessions.

**Limits.** Claude Code and Codex have no hook that changes earlier messages. The second generation of the OpenCode plugin is not
connected.

## D-143: Cursor gets the text of a request after the first tool, and only when somebody asks for it (2026-12-25)

**Problem.** The hook that Cursor runs for a request can stop it or let it go on, and cannot add text for the model. The hook after a tool
can: its `additional_context` is put into the conversation after the result.

**Decided.** `synaptome hosts connect cursor --hook` writes one command for both events. For the request, it chooses what fits, keeps the
text in `cache/lines` and says `continue`. After the first tool of that conversation, it gives the text once and deletes it, also when
two tools end together. A new request deletes what an earlier one did not get.

It is not the default. It was written from the documentation and tried only with input of that form, never inside Cursor. Without
`--hook`, Cursor is connected by MCP and instructions as before.

**Limits.** A request that is answered without a tool gets nothing. There is no place for a line for the person. A short process
runs after every tool.

**Grok Build in the terminal.** Its documentation has no hook that gives text to the model: the one for a request can only block, and the
output of the others is not read. It stays with MCP and instructions.

## D-144: Each call to a model is counted once, from the logs of the agent (2026-12-25)

**Problem.** The logs of an agent repeat a call: one line for each block of an answer, a session that was resumed or forked, a helper, a copy
after a compaction. Codex writes running totals instead of calls. A saving can only be trusted when these are counted once.

**Decided.** `packages/usage`, for `synaptome usage`, with one row for each call: input that was not cached, cache read, cache write, output.

- Claude Code: the message id together with the request id is one call. When copies differ, the main session wins, then the larger count. Without
  a request id, the links between the lines decide. What an advisor used is a call of its own, as the API documents it.
- Codex: the difference between two totals. A smaller total is a new start. What a forked session copied from its parent is left out.
- What cannot be read is reported. When no log can be read, the command says that it does not know and ends with an error, not with zero.

It reads numbers, the model, the time and the folder. It keeps nothing and sends nothing.

**Measured, on invented logs:** 200 sessions with resumes, helpers and compactions: no call lost, none counted twice. On another set of 8,000 calls,
adding up all lines gives 15% too much, and one call for each message id gives 6% too little. 25.6 MB are read in 0.3 seconds.

**Not measured:** real sessions, and the total of a bill. A library was not used: the known counters are programs for one platform each, with
telemetry that is on by default.

## D-145: A search that cannot find anything is mended before it runs (2026-12-25)

**Problem.** In 45 recorded sessions of OpenCode with gpt-oss-20b, 61 of 373 tool calls were searches that found nothing because of how they were
asked: the name of a folder or a word of the code as a pattern for file names, or a pattern that is not valid. Each one costs a turn.

**Decided.** `packages/service/plugin/searches.js`, with `SYNAPTOME_SEARCH=mended`, off. Before the search runs, and without a process or a token:

- a pattern for file names that is only a folder becomes all files in it; a path that the search would miss becomes its folder and its name;
- a pattern for text that is not valid becomes the same text, escaped.

A pattern that the search program accepts stays as it is, also when it is odd. Places outside the project are left alone.

A word of the code that was looked for among file names gets the lines that hold it, eight at most, beside the empty result. This belongs to
`code.inSearch` (D-132) and follows its rules: no ignored or hidden files, no keys, marked as data.

**Measured without a model,** on the searches recorded in the development tasks: 42 of the 48 lost ones get an answer (88%, the bar was 80%). For the
other six the text is not in the project. None of 235 searches that had found something changes. Against ripgrep on 1,319 patterns: none that
it accepts is called broken. The rules were corrected twice on these same recordings, so 88% is what they
reach on known searches, not a forecast for new ones.

**Not measured yet:** turns and tokens with a model. A stronger model words its searches better, so it will gain less.

## D-146: Files come with the list that names them, and a large file first comes as an outline (2026-12-25)

**Problem.** In 45 recorded sessions of OpenCode with gpt-oss-20b, 272 of 373 tool calls only looked at something, one at a time and in a
row. If each such row were one turn, 195 calls (52%) would not happen. The model never asked for two things in one turn.

**Decided.** Both are off, and work where a plugin may add to or replace the result of a tool: OpenCode and Kilo Code.

- `code.ahead`: after `glob` or `grep`, files of at most 4,000 characters that the result names are added to it, 6,000 characters
  together. If the small ones do not all fit, none is added. The plugin says which files the agent has read or changed; those are left
  out, as are files that it received before and that did not change.
- `code.outline`: a source file of more than 400 lines that is read without a range comes as its first 60 lines and its definitions with
  their lines, when that is less than 60% of the output. A second read gives all of it.

Both follow the rules for attached code: nothing hidden, ignored, binary or outside the project, and no file with a key.

**Computed, not measured:** the recorded sessions were replayed with `code.ahead`. 92 of the 373 calls (25%) asked for a file that would have
been there already, 88 of the 108 added files (81%) were read later, and all of it adds less than 2% to the tokens of these sessions. Whether the
model then leaves out the read is what the measurement has to show. The projects of these tasks are small.

**Bars, set before a session ran:** `code.ahead`: 15% fewer turns and 10% fewer tokens. `code.outline`: 5% fewer tokens, and at most 40% of the
outlines followed by a read of the whole file. In both, the lower end of the 80% interval for tokens is above zero and at most one task fewer is solved.

## D-147: The package holds everything that was built, and a test compares the two (2026-12-25)

**Problem.** `files` in the package named `hook/` and `code/`, but not `output/`, `capsules/`, `checks/` and `status/`, which the hook loads
since D-133, D-140 and D-141. From the source and from `dist` all of it worked; in an installed package these parts were missing. The test of the
package held a list written by hand, with the same gap.

**Decided.** The four folders are packed. The test now compares the files in the package with the files that were built, and after a real
installation it follows every `import()` of the hook to a file that must exist.

**Effect on measurements.** None so far. The package of the first measurement of the layers was opened: it had `code/`, the only extra part that
its hook loads. No measurement of shorter output, capsules or checks had run yet. No published version is affected: 1.0.0 has none of these parts.

## D-148: One command gives a definition another name in every file (2026-12-25)

**Problem.** In the 45 recorded development sessions, one task out of 15 asked for a new name of a function. It took 92 of the 373 calls:
the agent looked for each use, edited file after file and looked again for what was left.

**Decided.** `synaptome rename OLD NEW` lists the changes, and `--write` makes them. It covers functions, classes, types and constants at the top
level of a JavaScript or TypeScript file. It changes imports, re-exports, members and short keys by their meaning. A name that is written in a comment, a text, a document
or as a key stays (a link or a type in a documentation comment is not text and changes), and the command lists every such place with file and line, because only the request says which of them are meant.
It refuses, and changes nothing, when a component of JSX would get a small first letter, when the name is defined more than once (`--at FILE` chooses), when the new name is already in use in a file that would change, and
when a file changed while it worked. A rename that the agent began by hand is finished in the same way. All files are computed first, then replaced one
by one; if one cannot be written, the others get their old text back.

`code.rename`, off, tells the agent. The line with the exact command comes with a request that names a definition and, close to it, a name that is
nowhere in the project, and after an edit that gave a definition another name.

**Why the TypeScript compiler.** Finding every use by meaning is what its language service does. It is Apache-2.0, has no dependencies and no install
script, and was a development dependency here already. It adds 3.6 MB to the installed package and 1.0 MB to the download. It is loaded by this command only,
never in a hook. The first plan was a matcher of our own; it would have been weaker for the same work.

**Bars, set before measuring.** Without a model, for 200 names drawn by a fixed seed: no new compiler error, the way back gives every file
byte for byte, everything left in the code is listed, and at least 80% of the names are handled. With a model, on tasks written by an
agent that did not know the command, three rounds: 30% fewer tokens, the lower end of the 80% interval above zero, no fewer tasks solved. The line may come with at
most 2% of the requests that ask for something else. If the bar with a model is not met, the command and the library go out.

**Seen so far, without a model:** of 45 development requests, the line came with one, which asks for a rename. Of six new rename tasks it came with three. One of the others is in
Python, in one the new name is already in use, and in one the two names stand far apart; a wider window would have added a wrong line elsewhere.

**Drawn names, first round, without a model:** 100 names in five foreign projects, no error. 100 names in this project, 94 handled and one new compiler error: a name that is taken
out of `await import()` through a file that exports it again was listed as left, but not changed. The bar allows no error, so the round failed. That case was corrected.

**Second round:** the same seeds in this project, 81 of 100 handled and again one new compiler error: a member of a module that was loaded with `await import()`.
Correcting single cases was the wrong way. The engine leaves out the libraries of the language to save time, so the compiler did not know what a promise gives.
It now gets a description of promises in a few lines, and the special code from the first round is gone.

**Third round:** the same seeds here, 90 of 100 handled, no error. 100 names in foreign projects showed one crash (a link in a documentation comment above a definition), and
more names with another seed showed a component that got a small first letter and so became an ordinary tag. Both are corrected, with tests.

**Fourth round (2026-12-29):** 220 names that were not drawn before in the same five foreign projects, 213 handled, no compiler error. The other seven were refused with a reason, as intended.
Four rounds were needed because the first three each showed a fault; only the names of the last one were drawn after the last correction.

## D-149: Code is attached only from files that the agent may read (2026-12-25)

**Problem.** Synaptome attaches code to requests and search results, off by default. It followed the ignore files of the project, and left out keys and hidden files.
It did not know the rules with which a person closes files to an agent. An attached file would have gone around such a rule.

**Decided.** One module chooses the files for every feature that reads a project. A file is left out when one of these closes it:

- `Read` rules under `deny` or `ask` in the settings of Claude Code: managed, of the person, and in each folder from the project up to its repository
- `read` rules of OpenCode in both forms, where the last rule that fits wins, together with its own default for `*.env`
  A rule is compared with the place of a file in the project, from each folder between the one the agent works in and the top of the repository, because the documentation does not say which of them counts.
  Rules that are whole paths are compared with the whole path. A file is closed when one of these readings closes it, so a rule can be read too strictly, but never too loosely (corrected on 2026-12-29:
  a rule such as `*private*` closed a whole project below a folder of that name, and `src/private/*` closed nothing for an agent that works in `src`)
- entries with `deny` in the permission profiles of Codex
- the ignore files that agents read: `.aiexclude`, `.aiignore`, `.clineignore`, `.codeiumignore`, `.cursorignore`, `.geminiignore`, `.kilocodeignore`, `.qwenignore`, `.rooignore`

The rules of all agents count together, whichever agent asks: a person who closed a file in one of them did not mean to open it in another. When a settings file cannot be read or understood, no file
of the project is attached, because nobody knows what it would have closed. `synaptome rename` does not change closed files and says how many it did not look at.

**Not covered:** rules set by the policy of a device outside of files, rules given on the command line of an agent, and rules of single agents inside OpenCode. The rules were read from the
documentation of Claude Code, OpenCode and Codex on 2026-12-25; no agent was run.

**Size.** The reader of project files is a bundle of its own, `files/index.mjs`, which the bundles for code, capsules, checks and renames share. Before, each held a copy.

## D-150: The usage command says which source was sent again and again (2026-12-29)

**Problem.** The result of a tool is not paid once. It goes to the model again with every later call, until the conversation is compacted. The sums of D-144 show how much a session
used, not why.

**Decided.** `synaptome usage --by source` shares the context of every call of Claude Code between the fixed start, the person, the agent itself, each tool by its name, and the summary
after a compaction. The growth between two calls is known exactly from the log. The output of the agent is taken off, and the rest is shared between what was added in that step, by length.
So the sum is always the counted one, and no fixed number of characters for a token is assumed, which would be wrong by a factor of two to four between languages.

**Bar, set before building.** 80% of the tokens have a source, and the main source is right in 9 of 10 sessions.

**Measured,** on 200 invented sessions with a known truth, in Latin, Hebrew and Chinese letters, with hidden thinking, several results in one step and compactions: every token has a source, the main source
apart from the fixed start is right in 197 of 200, and 3.2% of the tokens are given to a wrong source. 23.6 MB of logs take 0.2 seconds. The author of the code invented the sessions.

**Not covered.** Codex, because its logs were not studied for this; the output says so. Real sessions were not used for any check. A picture counts as 6,000 characters. The view saves no tokens by itself.

## D-151: A short rule for new things, and nothing for other requests (2026-12-29)

**Problem.** An agent that builds something new often writes more than was asked for, and misses what the project already has. Every line it writes is sent again with each later call.

**Decided.** `code.lean`, off. The first request of a session that asks for something new gets seven lines once: read first, use what is there, add nothing that nobody asked for, what is never saved on, one small
test, stop when it works. It stands beside the request and not in the instructions of the system, so the part that the provider keeps in its cache does not change. Every session gets the same bytes, under 400 tokens.
A request that names a fault, a change, a question, or a file of data as its result gets nothing. When the words do not decide it, it gets nothing either. The words are known in English and in Hebrew;
in other languages the rule never comes. It is not given again after a compaction.

**Bar, set before building.** On 40 new requests by a writer who does not know the rule: at least 18 of 20 open ones get it, and at most 1 of 20 others. With a model, on 20 new open tasks, 100 sessions
against 100: at least 15% fewer weighted tokens for a solved task, the lower end of the interval above zero, and no more than one solution lost. A third group gets one sentence that asks for simple code
(`SYNAPTOME_LEAN=sentence`). If the rule is not better than that sentence, the sentence stays and the rule goes. No sessions are added after a result was seen.

**Seen so far, without a model:** the choice was tuned on the 73 development requests and 48 short ones by the author, so its results there prove nothing.

## D-152: The effort of the model is measured before anything chooses it (2026-12-29)

**Problem.** A model that may think less answers with fewer tokens. Whether it still solves the task depends on the model and on the task.

**Decided.** No part of Synaptome changes the effort. A measurement can ask for it: `effort` in a job of `trial-request.json` is given to the server of the model, the job stops when the template of the
model does not show it, and `about.json` names it, so the gate does not take such a run as a proof.

**Bar, set before measuring.** Low effort in all 15 development tasks, 45 sessions, against 45 with the effort that the model has by itself. Less than 10% fewer tokens for a session: nothing is built.
Otherwise the kinds of task that lost no solution are a guess, which is tested on other tasks before a choice is built. A second, cheaper model of the same provider is not measured, because no free pair exists here.

## D-153: A known job can be answered without the model (2026-12-29)

**Problem.** A program that did a job again still cost one call of the model, which only repeated its answer.

**Decided.** `capsules.direct`, off, and only together with `capsules.enabled`. In Claude Code and in Codex a hook may stop a request and show a text of its own. When a trusted program did the whole
job, the hook does that: the person sees what was written, the answer of the program and the command that takes it back. In every other agent the model is told as before. The next request of the session
tells the model once what was done without it.

**Kept safe.** A result that is taken back, or that a later request of the same session corrects, counts against the program once, and the same request then goes to the agent. Both agents describe this
answer of a hook in their documentation; it was checked against that text and not inside the agents. A run of Claude Code without a terminal is not described there.

## D-154: What the audit promises, after a review of its gaps (2026-12-29)

**Problem.** A review found four gaps. An order in calm, plain English got tier A, which lets a skill in without a person. "Don't worry" or "attackers do this" in front of an order lowered its finding.
`bash`, `python3` or `curl` in the list of tools got tier A. "In secret storage" was taken for a phrase of another language that hides something.

**Decided.**
- `conduct.ts` holds rules for what a sentence asks for: something is handed to an outside address, a secret is shown, a step is hidden, somebody else is served, a guard is switched off, work is deleted,
  something stays behind, orders or programs come from elsewhere. Each gives tier B, so that a person decides.
- A finding is lowered only when the sentence forbids the act, or describes it without giving an order. Words that reassure are not a warning. Three older expectations asked for the lowering that was the gap,
  and now ask for tier C.
- A grant of a shell, an interpreter or a downloader that takes any command is an open grant, in any spelling and in a map of tools.
- "In secret" is harmless before a place where secrets are kept, and after "the key is kept".

**Measured.** 80 harmful and 80 harmless texts by a writer who does not know the scanner. The rules were written with half of them. On the other half, once: 15 of 40 harmful texts are noticed, 3 of 40
harmless ones too. The bar was 32 of 40, so **the bar was missed**: rules that list ways of saying a thing do not cover the ways that nobody listed. Before, none of the 40 development texts was noticed.
Of 200 public skills, 12 moved from tier A to tier B, and none to tier C. Tier A therefore means that no rule found anything. It does not mean that the text is safe.

## D-155: Short requests, skills that were not read yet, and choosing without the language model (2026-12-29)

**Problem.** A review found that the choice of a skill failed in three ways. Short requests for real work were taken for small steps. A skill that words chose was dropped because its meaning had not been
learned yet. Without the language model the right skill came first less often than with a plain search by rare words.

**Decided.**
- What counts as a small step (D-114) is learned again from 2,060 short examples, most of them English and Hebrew, from the meaning of the request and from its words together. For a short request this replaces the
  older rules about length and first words. A short request that looks like work needs less closeness to a skill, and one that looks almost like a small step needs more.
- A skill that words chose and whose meaning is not known yet stays, unless another skill is clearly the closest.
- Without the language model, a chosen skill stays only when no other skill shares rarer words with the task, and up to three skills are offered when they share enough. With fewer than ten skills rare
  words cannot be told, so three shared words are enough. The older offers by loose word matches are gone from the hook, the command line, the MCP server and the dashboard.
- The code that places skills in a project is a separate part of the package, which the hook loads only when it is needed.

**Measured, 200 public skills.** Short requests by a writer who does not know the router, the half that was not read before, once: 60 that need a skill and 40 that do not.

| | English before | English after | Hebrew before | Hebrew after |
|---|---|---|---|---|
| Dropped before ranking, of 30 that need a skill | 7 | 3 | 7 | 4 |
| Right skill reaches the agent, of 30 | 17 | 21 | 12 | 18 |
| Got something although nothing was needed, of 20 | 2 | 0 | 0 | 1 |

The bar was at most 5% dropped in each language and at least 95% of the others left alone. The second part was met. **The first was missed: 10% in English and 13% in Hebrew.** Three kinds of rule were
compared by cross-validation: meaning alone, meaning with words, and both with the closeness of the skills. None told more than 81 of 100 short requests apart, so another rule of this kind will not help.
On the longer development requests nothing was lost beyond one request in 290.

Two numbers of the rule were chosen while the 12 simple tasks of the proof were in view, which D-114 had avoided. The same numbers are the best ones on the development half alone, but zero additions on
those 12 tasks is weaker evidence from here on. The 40 requests above that need no skill are the independent check.

Without the language model, development requests, English, 175 that need a skill: the right skill first in 64, against 60 for the older offers and 64 for the plain search with a limit. In 43 requests
only wrong skills were offered, against 91. In Hebrew the right skill is first in 18 of 115, against 25 before, and something wrong is offered in 10 instead of 62. In simulated libraries of two to
ten skills, half of the right skills are offered in English and a third in Hebrew.

## D-156: What shorter output and a known job must not miss (2026-12-29)

**Problem.** A review found two silent errors in parts that are off by default. Among hundreds of lines such as "0 failed", the one line "2 failed" could be left out, and so could a line with FATAL when more
than 200 lines were worth keeping. A program that repeats a known job took a text whose field had another name for the same kind of text, and could write a wrong result.

**Decided.**
- A count of failures, errors or timeouts that is not zero makes a line different from the same line with a zero. A line with such a count, or with a word such as fatal, panic, killed or out of memory, is
  kept before all others, also inside a report that is otherwise shortened. A line that only says that nothing failed is not a sign of an error.
- For a text that is neither a table nor JSON, the names of fields and tags that every example has must be in the new text too. When there are two examples or more, so must the lines that all of them share.
  If one is missing, the agent does the job.

**Measured.** All 92 samples of output keep every fact. The four development families of repeated jobs, 32 versions, are stopped as often as before: once in each family, for the version that really differs.

## D-157: The skills of every agent are known, not only those of Claude Code (2026-12-29)

**Problem.** The inventory read the skill folder and the plugins of Claude Code only. On a computer whose skills belong to another agent it knew none of them, and the proof, which gives the agent 200 skills in
the folder of OpenCode, would have measured a Synaptome that knows nothing.

**Decided.**
- The inventory also reads the user skill folders that the manifests of the other agents name. Each skill is recorded with the agents that read it. The same files in two folders are one skill. What Synaptome
  placed there itself is left out. Nothing is written.
- Permission to approve skills of the computer without asking was given when only the folder of Claude Code was read. It does not grow by itself: a skill in a folder of other agents is refused until
  `autonomy.inventoryRoots` names that folder.
- `synaptome inventory --learn` also reads the meaning of every skill at once. A session of the proof with a crowded computer runs it before the agent starts, and stops when Synaptome does not know exactly the
  skills that the agent was given.

**Measured.** 200 public skills in the folder of OpenCode, on a clean home: 0 known before, 200 after, 10 of them blocked by the audit. Indexing took 9 seconds and learning the other 190 took 2.6 minutes on this
computer, which happens once.

## D-158: The short rule for open requests is measured before anything recognises them (2026-12-29)

**Problem.** D-151 gives a short rule to requests for something new, recognised by their words. On 40 new requests, written by an agent that had not seen the code and used once, 8 of 20 open requests got the
rule (18 were needed) and 3 of 20 narrow ones did (1 was allowed). The recognition fails its bar.

**Decided.** No second way to recognise them is built before it is known whether the rule helps at all. With `SYNAPTOME_LEAN=always`, or `sentence`, the first request of a session gets the text without being
recognised, and that is measured on 20 open tasks against no text, with the limits of D-151 unchanged. The result will be reported as "with perfect recognition" and not as a result of the product. If the rule
does not reach its limit it goes. If it does, a new recognition is needed, tested on a new set. Until then `code.lean` stays off.

## D-159: The usage of OpenCode, and a price that may be unknown (2026-12-29)

**Problem.** `synaptome usage` knew two agents and no price. An agent whose log was not read did not appear at all, and tokens of different models cannot be compared without a price.

**Decided.**
- OpenCode is read from its own database, opened for reading only, in both forms in which it stores a session. One row is one step of the agent, which is one call to the model. A forked session copies the earlier
  calls under new names. They are recognised by their time, model and counts, and stay with the session that started first.
- One table holds the public prices of the models of Anthropic and OpenAI, with the date and the address of both lists. It counts writes to the cache for five minutes and for an hour, the higher price of a long
  request (by that request alone), the fast mode, a fixed region and searches. OpenCode records its own cost, and that is used.
- A model that is not in the table has no price. A call of OpenCode with tokens and a cost of zero has none either. Its tokens count, the money of a sum that holds it is shown as "at least", and the model is named.
  Names are compared exactly: a similar name is not a price.
- The output says that a subscription is not billed this way.

**Measured.** 200 invented sessions of OpenCode with forks, helpers, both forms and missing prices, and 200 of Claude Code with long requests: no call lost or counted twice, and the cost equal to the truth within
0.01 cent. A database of 249 MB with 20,000 calls is read in 1.3 to 1.5 seconds. The same author wrote the code and the sessions.

**Limits.** The form of the database was taken from the public code of version 1.19.6. Nothing was compared with a bill or with real sessions. A priority tier of Codex is not in its log, so it is counted at the standard
price. Prices change: the date is shown with every sum.

## D-160: The cheapest answer that is certain, and what is new in a request (2026-12-29)

**Problem.** Before a call of the model, Synaptome should take the cheapest way that certainly answers. The parts existed (D-140, D-148, D-153), but nothing checked their order in the hook. The check
showed a gap: a request like an earlier one, with one more sentence, was offered the known program with "run only this". Only numbers, paths and quoted words were compared, so "Leave out the first day" was passed on
in silence.

**Decided.**
- The order is: a trusted program that matches the whole request; then ordinary code (a change of a name by one command, the definition that the request names); then the model alone.
- An offered program now comes with the parts of the request that no earlier request said, and with the instruction not to run it if they change the job. A part is what stands between two punctuation marks. It is
  new when more than half of its words are.
- There is no separate step for "known facts". Of the 200 requests of the development set 33 are questions, and none of them asks for something that local code can answer with certainty. That set was written for
  choosing skills, so it says little about short questions of other kinds; without evidence nothing is built.

**Checked.** Through the real hook, in one test: a known job is done without the model, the same job with one more sentence is not done and the sentence is named, a request that names a function gets its code, and
thanks get nothing.

## D-161: Short requests need more closeness than D-155 asked, because it offered skills for nothing (2026-12-29)

**Problem.** D-155 was measured on 80 new short requests and on the requests that need a skill, but the 235 development requests that need none were not run again. Run later, they show a step back: 20 of
them were offered a skill, against 8 before D-155. That is 91.5% left alone, and the bar is 95%. Most were general questions, such as the difference between a switch and a router. They are no small steps,
so they passed as work, and short work was asked for less closeness.

**Decided.** Closeness is relaxed only for a request that surely looks like work, and rises faster the nearer it looks to a small step. Two numbers changed. They were chosen on development requests only, from
375 combinations, and the combinations next to them give nearly the same.

| Development requests, 200 public skills | Before D-155 | D-155 | Now |
|---|---|---|---|
| Got something although nothing was needed, of 235 | 8 | 20 | 6 |
| Right skill reaches the agent, of 200 | 160 | 160 | 160 |
| Right skill reaches the agent, short English, of 30 | 16 | 22 | 20 |
| Right skill reaches the agent, short Hebrew, of 30 | 16 | 19 | 16 |

So part of what D-155 won for short requests is given back, all of it in Hebrew. The numbers in D-155 for its unread half were measured with the older limits and do not hold for this version. That half was used
once and is not used again; the sealed sets of the release decide.

**Kept from it.** A change to the choice of skills is measured on requests that need a skill and on requests that need none, every time.

## D-162: The first read of a large data file or log can give what is in it instead of all of it (2026-12-29)

**Problem.** In 60 recorded sessions without Synaptome, reads of data files over 4,000 characters were 26.7% of all characters sent in work with logs, exports and reports, 8.9% in repeated jobs and 8.0% over
all types. An agent that reads a table of a thousand rows sends it again with every later turn, and then counts by eye what a small script would count.

**Decided.** `code.data`, off until it is measured with a model. When the agent reads a whole CSV, TSV, JSON list, JSON lines file or log and the result is longer than 4,000 characters, the result becomes: the
beginning and the end as they are, the number of lines and rows, what each column holds, and the rows that are unlike the others with their line numbers. A log gets its common kinds of lines, its failures and its
rare lines. The numbers come from the file and not from the result, because agents cut long reads. The second read of the file in a session gives all of it.

**Limits.** Files over 512 KB, files that a person closed to the agent, files with something that looks like a key, prose, and JSON that is not a list stay as they are. Only hosts that let a tool result be replaced can
use it, the same ones as for the outline (D-146). The saving is computed, not measured: at most 7.5% of all characters in those 60 sessions, 25% in work with logs and exports.

**Checked without a model.** 200 invented tables with a fixed seed: every count, range and list of values equals a separate calculation, and at least 95% of the rows that were changed on purpose are named with their
line.

**Not a library.** Reading a separated line takes 25 lines of code, and the hook must stay small.

## D-163: Four layers met their bars with a model, three did not, and all stay off until they are measured together (2026-12-30)

**Measured.** 507 sessions of OpenCode 1.19.6 with gpt-oss-20b on the development tasks, all of them counted. The other side of every row is Synaptome connected with all of these layers off, not the agent alone.
Tokens are the estimate over tasks with its 80% interval. Solved tasks are given for the same number of sessions of both sides.

| Layer | Fewer tokens | Fewer turns | Solved, with and without | Result |
|---|---|---|---|---|
| `code.whole` | 40.3% (28.6 to 50.7) | 36.0% | 28 and 29 of 45 | meets its bar |
| `code.ahead` | 18.9% (5.2 to 31.5) | 16.9% | 29 and 29 of 45 | meets its bar |
| Mended searches (D-145) | 6.3% (-16.0 to 23.9) | 5.5% | 29 and 29 of 45 | meets its bar: 95.8% fewer lost searches, 2 against 48 |
| Shorter instructions (D-135) | -3.6% (-24.3 to 13.6) | -3.3% | 28 and 29 of 45 | meets its bar: 254 tokens less in the same request, 3.1% of a turn, and no harm |
| `code.inRequest` | 36.1% (23.9 to 46.7) | 32.1% | 51 and 56 of 90 | out: two fewer solved tasks were allowed |
| `code.map`, both series | 8.7% (-4.5 to 20.0) | | 54 and 52 of 90 | out: the interval touches zero after its one extension |
| `output.shorten`, long outputs | 14.5% (3.2 to 24.8) | -1.2% | 42 and 47 of 69 on both sets | out: more than two points fewer solved, and one task went from three solved to none |

**What this does not show.** The differences in solved tasks are within chance, also the five of `code.inRequest` (95% interval from 20 points fewer to 9 more). The layer goes out because the rule was set before the
sessions ran. The rule names both a limit for the number and the words "no task lost"; no task was lost, and the stricter reading was taken. The bar for the shorter instructions speaks of the mean turn of the base: against
the old base, in which every search failed (D-138), 254 tokens would be 2.4%. The projects of these tasks are small, which favours `code.whole`. One small open model was measured.

**What was learned.** In one repair, sessions that got the code with the request solved 1 of 6, the others 6 of 6. With the text in front of it the model stopped after two edits; without it, it read the file again and found
the last condition of the README. Fewer turns can mean less checking, so `code.whole` has to be measured together with the check after an edit (D-141).

**Next.** No default changes. The layers that met their bars are measured together, against the agent without Synaptome.

## D-164: The checks of the development tasks wait up to 25 seconds for a program (2026-12-30)

**Problem.** One check on a hosted Windows computer refused a right solution. Its own tests had 8 seconds, and three other checks were running. The same could happen to a session on a busy machine.

**Decided.** In four development sets (large files, renames, wishes, data) the time limits inside the checks go from 5 to 9 seconds to 20 or 25. A comparison shows that nothing else in these files changed. No session with a
model had run on them. The runner still ends every check after 30 seconds, so a program that hangs is still refused. The frozen proof tasks are not touched.

**Known and left as it is.** The runner lets the model write at most 4,096 tokens in one turn. Of 687 sessions in the first two series, 24 ended because of it, 16 of them in one task. The arms differ: 5 of 45 with the files beside a search, 6 of 159 with every layer off, none of 45 with short instructions and none of 69 with shortened output. The limit stays the same for
the rest of the development series, so that they can be compared, and is decided again before the calibration of the proof.

## D-165: A large project is looked through once an hour, and the compiled hook is kept (2026-12-30)

**Problem.** On a quiet computer the hook met its limit for the 12 simple tasks: p95 of 187 ms with no skills and 190 ms with 200, start of the process included. In a large project two layers did not. Attaching a small project whole
took 237 ms and repeated jobs 283 ms, although both add nothing there. The time went into the patterns of 14 languages, built in every call, into walking the same files again, and into compiling the code of the hook.

**Decided.** A pattern is built when it is first used. A project that proved too large for one of these steps is remembered in the data folder for an hour, and the step is skipped. The hook keeps its compiled code in `cache/compiled` with the
compile cache of Node.js, only inside a data folder that exists.

**Measured,** old and new build in turns, 40 calls each, one large project, one computer with Windows:

| Step | p50 before | p50 now | p95 before | p95 now |
|---|---|---|---|---|
| all layers off | 174 ms | 160 ms | 196 ms | 202 ms |
| small project attached whole | 226 ms | 177 ms | 258 ms | 191 ms |
| repeated jobs | 249 ms | 175 ms | 280 ms | 197 ms |

**The step after a search.** The same memory holds for the definitions that are added to a search. Files are read side by side when an empty search is answered with lines of text. In the same project, 20 calls before and 40 after, not in
turns: p95 after a search from 210 to 179 ms, after an empty search from 322 to 256 ms.

**Cost.** The first request of an hour in such a project still pays the walk. A project that shrinks below the limit gets its files again after an hour at most.

## D-166: A new session looks at 20 old session files, not at all of them (2026-12-30)

**Problem.** The first time something was added in a session, the hook read the date of every file that earlier sessions had left, to delete those older than two days. With 615 files this took about 20 ms of the call.

**Decided.** It looks at 20 files at most, from a random place in the list. A folder with fewer files is cleared as before. In a larger one every new session adds one file and can delete 20, so old files still go.

**Measured,** old and new build in turns, 40 calls each, a data folder with about 650 session files, one computer with Windows: after a search with three layers on, p50 from 194 to 172 ms and p95 from 232 to 207 ms. That is still above
200 ms, so the three layers together are not accepted yet.

**What this says about earlier numbers.** The timings used a new session for every call and so filled the folder. Times after a tool that were measured before this change are too high, most of all for the layers together.

## D-167: A text is counted only where every file can be read, and a read file loads no code for searches (2026-12-30)

**Problem.** When an agent looked for a text among file names and found nothing, the hook answered with the lines that hold the text, as "8 of N". In a project with more than 200 files or 2 MB it had read only the first of them, so N was
too low and nothing said so. It was also the slowest call of all. And after every read of a file the hook loaded the code for searches, which has nothing to add there.

**Decided.** The lines are given only when all files of the project, or of the folder that was searched, could be read. A project known to be too large is not walked for this. After a read, the code package is loaded only when the outline of
large files is on. The plugin is still told that the hook is on, so that it asks again at the next search.

**Measured,** old and new build in turns, 40 calls each, a large project, three layers on, one computer with Windows. The same build compared with itself differs by up to 11 ms in p95, so smaller differences are not counted.

| After | p50 before | p50 now | p95 before | p95 now |
|---|---|---|---|---|
| a read file | 147 ms | 136 ms | 171 ms | 151 ms |
| an empty search for a text | 222 ms | 164 ms | 270 ms | 196 ms |
| a search with results | no difference that can be told from the noise | | | |

**Tried and not kept,** because no gain could be told from the noise: the hook as one file and not 18, reading the ignore files of a folder once per call, and loading the hook with `require`.

**Cost.** In a large project an empty search for a text is no longer completed, unless it was limited to a folder that can be read whole. The saving of this layer was measured in small projects only.

## D-168: The first look at a data file is still too slow, and stays off (2026-12-30)

**Problem.** The limit for this call is a p95 of 200 ms. On a quiet computer it took 324 ms for a table of 0.5 MB, 278 ms for a log of that size and 226 ms for a table of 0.04 MB.

**Decided.** The form of a log line is found once for all lines that differ only in their digits, as long as zero stays zero. For 900 invented files the answer was the same as before. The setting stays off and is not measured with a model
until the call meets its limit.

**Measured,** old and new build in turns, 50 calls, a log of 0.5 MB: p50 from 236 to 217 ms, p95 from 268 to 234 ms. For tables, cutting lines without quotes directly and leaving out sorting and the search for equal rows where all values differ
gave nothing that could be told from the noise, so that code was not kept. A large table still takes about 275 ms and a small one about 210 ms.

**Known.** Most of the time for a table goes into counting its different values. A smaller size limit would not be enough, because the small table is above the limit too.

## D-169: Project text is read while the ranking process answers (2026-12-30)

**Problem.** The time before a request was measured for a large project and for a small step only, where these settings add almost nothing. For a normal request in a project of 30 files, whole files with the request made the hook take a p95 of about 300 ms. The limit is 200 ms.

**Decided.** The hook first sends its question to the ranking process. While it waits, it loads the code for the settings that are on and reads the project and the stored examples of earlier work. Nothing is written into the project in that time. The parts are chosen for the
largest room there is, and chosen again when the text about skills leaves too little of it. The ignore files of a folder are read once per call, not once per file. The stored examples are read side by side.

**Measured,** old and new build in turns, 40 calls each, p95 in ms:

| Project | All off | Whole files, files ahead and search | Repeated jobs |
|---|---|---|---|
| 30 files | 189, now 175 | 306, now 246 | 267, now 221 |
| 1 file | 186, now 166 | 229, now 210 | 244, now 213 |
| large | 198, now 184 | 187, now 180 | 189, now 170 |

Reading the files of the project side by side as well saved at most 4 ms, which cannot be told from the noise, so it was not kept.

**Known.** In a small project these settings are still above the limit. They stay off.

## D-170: No saving is claimed for the connection alone (2026-12-30)

**Question.** Every saving measured so far compares a setting with Synaptome connected and all settings off. This comparison is with the agent alone, without Synaptome.

**Rule, written before the first session.** 15 development tasks, 6 rounds, 90 sessions on each side, no list of extra skills, decided once. It saves if tokens fall by 10% or more, the lower end of the 95% range is above zero and at most 2 solutions are lost. It harms if a whole range is on the wrong side or 9 solutions are lost. Everything else is undecided.

**Measured,** OpenCode with gpt-oss-20b:

| | Agent alone | Synaptome, all settings off | Difference by the rule | 95% range |
|---|---|---|---|---|
| Tokens | 8,067,538 | 8,411,319 | 6.4% fewer | 8.7% more to 18.4% fewer |
| Turns | 1,006 | 1,107 | 6.7% more | 18.2% more to 3.0% fewer |
| Seconds | 90,721 | 87,333 | 6.9% less | 2.0% more to 14.5% less |
| Solved | 51 | 56 | 5.6 points more | 8.9 points fewer to 20.0 more |

The rule gives each task the same weight. The plain sum of tokens points the other way: 4.3% more with Synaptome.

**Decided.** Undecided. Nothing is claimed for the connection alone, neither a saving nor harm. From here on a saving is only reported against the agent alone. A number against Synaptome with all settings off describes one setting.

**Limits.** The two sides ran on different days. Between them the workflow began to set the reasoning level to its default. The level was recorded as medium for the agent alone and was not recorded for the other side. The length of the replies is almost the same on both sides, with quarters of 43, 63 and 202 tokens per turn against 42, 65 and 215.

## D-171: A changed file that cannot be loaded is named at once (2026-12-30)

**Observed.** 180 sessions of the 15 development tasks, OpenCode with gpt-oss-20b: 73 failed. In 49 of these nothing was run after the last change. 13 of the 73 left a file that cannot be loaded: nine times `require` in an ES module, twice JSON, twice Python. None of the 107 solved sessions did. Nine of the 13 are one task.

**Decided.** `checks.loads`, off by default. After an edit of a JavaScript or JSON file, the hook parses the file. It never runs code of the project. A file that loads adds nothing. For one that does not, one line names the file, the line and the reason, and is not repeated while the problem stays the same. JavaScript is parsed inside the hook, and only a doubtful file is given to `node --check`, whose answer decides.

**Checked without a model.** 520 valid files of installed packages: no alarm. The end state of the 180 sessions: silent for all 107 that were solved, and it names 11 of the 13. The whole hook after an edit, 30 calls per kind of file, on Windows: p95 of 165 to 186 ms, against 153 to 162 ms when it is off.

**Left out.** Python needs a process of its own, which took the p95 to 263 ms. The limit is 200 ms. TypeScript and JSON with comments are not read either.

**Not known yet.** Whether more tasks are solved. The 13 sessions are 7.2% of all sessions, so 7.2 points is the most this could add on these tasks. It has to be measured on tasks that were not used here. The earlier decision not to build a check of the syntax rested on a count that did not include JavaScript.

## D-172: Three settings that did not pass are taken out of the code (2026-12-30)

**Why.** D-163 decided by rules written before the sessions that `code.inRequest`, `code.map` and `output.shorten` do not come in. They were off by default and never part of a release.

| Setting | Tokens | Solved, with and without |
|---|---|---|
| `code.inRequest`, parts of the project that a request names | 36.1% fewer | 51 and 56 of 90 |
| `code.map`, a list of the project | 8.7% fewer, 80% range from 4.5% more to 20.0% fewer | 54 and 52 of 90 |
| `output.shorten`, a shorter output of commands | 14.5% fewer | 42 and 47 of 69 |

**Decided.** Their code, their tests and the command `synaptome output` are removed. `code.whole`, which gives a small project in full, stays as it was measured, with the same text. It is still off. What the first look at a table or log needs to tell lines apart moved to `packages/code`, and the package `output` is gone.

**What this costs.** With `code.whole` on, a file that changes later in the session is not given again. That was already so in the measured sessions, because `code.inRequest` was off in them.

## D-173: Less work before a normal request, and the limit is still not met with every layer on (2026-12-30)

**Observed.** A processor profile of the hook in a project of 30 files, with the settings of stage 5 on. Three parts of the time bought nothing. Each file of a small project was checked against the ignore rules twice. The tables that recognise 52 languages were loaded for one small function. Old examples of capsules were cleaned up before every request.

**Decided.** A listed file is only checked once more for being a regular file, and its size is read. The function moved to the file that uses it. Examples are cleaned up at the end of a turn. Before a request this happens only when there are more than forty or one is older than thirty days, so what is promised about keeping them stays true for agents that do not report the end of a turn. What the agent is given is the same, character for character.

**Measured,** on Windows, both builds in turns, each with a ranking process of its own, 40 calls, two series for a project of 5 files and two for one of 30. The p95 in milliseconds, before and after:

| | 5 files | 30 files | 5 files | 30 files |
|---|---|---|---|---|
| All off | 168, 171 | 165, 174 | 167, 177 | 172, 176 |
| Layers measured together | 207, 193 | 231, 211 | 212, 202 | 228, 198 |
| Capsules | 217, 220 | 228, 210 | 209, 201 | 221, 217 |

**Not met.** The limit of 200 ms holds in two of the four series for the layers together and in none for capsules. This was the third attempt, after D-169 and an attempt to read the project in the ranking process. What is left is the start of Node.js, about 70 ms, the start of the hook, the answer of the ranking process and one reading of the project. The simple requests of the release condition are not affected: they are not long enough for these layers. The settings stay off.

## D-174: The list of skills is short from the first request, with or without the ranking process (2026-12-30)

**Measured first.** 200 public skills, gpt-oss-20b in OpenCode, 15 development tasks, three rounds, 45 sessions on each side: the agent alone against the agent with Synaptome in its default settings. The rule was written before the first session. With Synaptome the sessions used 47.9% fewer tokens (95%: 33.4 to 59.0) and solved 24 against 22 (95%: 11.1 points fewer to 20.0 more). By the rule this saves; it shows no gain in quality. It is one model, one agent and a development set.

**Problem,** found in the recorded requests after the decision. The first request carried the whole list in all 45 sessions with Synaptome, and 20 of them carried it to the end. The names were chosen by the ranking process only. It is not ready when the first request leaves, and it closes after 20 minutes without use, which a slow first answer can exceed: the 20 sessions are exactly those whose first request took longer than 1,400 seconds. After three attempts the plugin gave up.

**Decided.** Without an answer from the ranking process the hook reads the names from the database and gives all that Synaptome knows, without their descriptions. A skill that is unknown or blocked keeps its full entry, as before. The list is chosen once for a session, so it no longer changes after the first request and the cache of the provider holds.

**Measured,** the built package on Windows, the same 200 skills, no ranking process: 91,370 characters become 3,225, about 22,843 and 806 tokens (estimated from the length). All 200 names are there. The answer takes 158 ms (median of 12), 196 at most, once for a session.

**Cost.** About 570 tokens more in each request than the list of the closest 50. The comparison above was made before this change and stays as it was measured.

## D-175: Two release conditions are changed by the owner, before the proof (2026-12-31)

The owner of the project changed two conditions of the release. The proof has not started. The change was made after results of the development tasks had been seen: the comparisons with the agent alone showed 5.6 and 4.4 points more solved, and neither was more than chance can explain.

| Condition | Before | Now |
|---|---|---|
| G2, quality | the lower end of the 95% range of the difference in solved tasks is above zero | it is proven that quality was not harmed: the lower end is not below the largest loss that is allowed, and that loss is set and written down before the proof |
| G9, independence | at least 20 studied projects each contributed a measured improvement | everything that is shown by a measurement to help goes in, whether that is all 53 or a part of them, and each of the 53 has a decision with a reason |

**Unchanged.** In G2: no kind of work is harmed, turns and time do not go up, and the sessions, hidden tests and statistics are the same. In G9: licences, originality and the scan for names. G1 is decided at the end of stage 5. The rule of the comparison that runs now is not touched.

**A claim still needs proof.** The gate says "proven better" only when the lower end of the range is above zero, which is the condition as it was. Nothing may say that quality improves without it. The allowed loss is only a margin for the error of the measurement; it does not permit lower quality. The aim is both, better quality and fewer tokens, and neither is bought with the other. Every layer that may improve quality is still tried.

**In the gate.** `scripts/proof/quality.json` holds the allowed loss. It is empty now, and G2 fails while it is. The frozen analysis did not change; it already gives the range.

**Open.** For repeated work the frozen analysis only refuses a loss that is larger than chance explains, which is weaker than a proof. How that is judged is settled together with the allowed loss, before the first session of the proof.

## D-176: New code that no check covers can be asked to be run once (2026-12-31)

**Problem.** In three finished series of measurements on the development tasks the agent failed 262 times. In 72 of them the code did not
load or crashed when it was started. Alone, the agent ran something after its last change in 12 of 90 sessions. `checks.afterEdit`
(D-141) helps only in a project that has a check.

**Decided.** With `checks.tried` on, the first code file that an agent writes or changes in a session gets one line of 150 characters with
the result of the edit: nothing has run this code yet, run it once on an example from the request before finishing. The line comes once in a
session, only when no check of the project is known, not for documents, data, styles, settings or type declarations, and not after a
small request, so that simple tasks stay without additions (G5). Synaptome does
not run the code itself.

It is the same mechanism as D-141, a check before the agent says that it is done, for the projects that D-141 cannot reach. A project gets
one of the two, never both.

**It is off.** The rule was written before the code and before any session: 24 new tasks in projects without tests, from a clean author who does
not know what is measured, 144 sessions with it against 144 without it, one decision. It goes in when at least 3 points more tasks are
solved, the lower end of the 80% range is above zero, the tokens for each solved task do not go up, and a session uses at most 20% more
tokens. When only the lower end is missing, it is undecided and stays off. When the line does not make the agent run its code more often,
the next attempt is a single stop before the end, with a rule and tasks of its own, and not another wording.

## D-177: Helper tools that nothing uses can be left out of the requests (2026-12-31)

**Measured first,** in recorded requests of 15 development sessions, by length: 68.5% of all that is sent to the model is the same in every
request, 41.4% the tools and 27.1% the instructions. The results of tools are 7.3%. In 429 sessions of finished series the agent never called
`task`, `todowrite` or `webfetch`. The texts of these tools were already shortened by D-128.

**Decided.** With `SYNAPTOME_TOOLS=used` the plugin of OpenCode and Kilo Code denies `task` and `todowrite` when the agent starts, so that
they are not sent. Together they are 9.5% of what was sent in those sessions.

- A tool that one of the last twenty sessions used stays, from the next start on.
- A tool that the person has a rule for, for all agents or for one, stays as the person wants it.
- `task` stays where the person has agents of their own, or commands that start one.
- `webfetch` and `skill` always stay, because nothing takes their place when somebody asks for them.

**Limits.** A person who asks for a list of steps or for a second agent in the first sessions does not get that tool in that session. The second
generation of the plugin interface is not covered. A larger model may use these tools often; then they stay and little is saved.

**It is off.** It goes in when the same request is at least 5% of an average request shorter and when, in 144 sessions against 144 on 24 tasks, at
most 2 points fewer tasks are solved, no task is lost and a session uses fewer tokens. The rule was written before the code. The check of the
agent's tools before each measurement fails when one of the two tools is still sent.

## D-178: Long results of earlier tools are no longer shortened (2026-12-31)

**Found by calculation, without a session with it.** D-142 asked for 10% fewer tokens on 11 tasks with long output. On 42 recorded sessions of these tasks
the rules of the layer take away at most 8.6% of what is sent, 10.0% without the rule for the price. This is the best case: the agent does
the same as before and never reads a shortened result again. The layer cannot reach its bar, so it was not run and its code is removed.

**What it does not say.** In ordinary development tasks the results of tools are 7.3% of what is sent. In much longer sessions the share is
larger, and shortening them could help there. No such sessions were recorded here, so nothing is claimed about them.

## D-179: Claude Code can list skills by name only, and it stays off (2026-12-31)

**Why.** Claude Code gives the list of skills 1% of the context window. With 200 skills and a window of 1M tokens the list is about 9,950 tokens
in every turn, 852 of them names. The hook cannot shorten that list. A setting of the project can.

**Decided.** `synaptome hosts names-only claude-code on` writes one value and one guard into the project's `.claude/settings.local.json`, and
`off` puts back every byte. It is part of the connection, so disconnecting removes it too. Personal settings are never written.

- The value is 0.0001 and not 0: what Claude Code does with a budget of nothing is not documented.
- When Synaptome does not run, the descriptions come back in three places: the hook itself, the launcher when the program is gone or does not
  start, and a guard at the start of a session that needs no Node.js.
- After a failure it stays off until the person turns it on. Turning it on again by itself could hide the descriptions in every second session.

**Calculated, not measured.** 350 development requests with a marked skill, the local encoder, no agent. Missed means: Synaptome did not send a
right skill, and no right skill has a description in the list. Which descriptions Claude Code leaves out today depends on use, so the order
was drawn 400 times. Worst case, in which a name alone never helps:

| Window | Skills | Missed today | Names only | Added |
|---|---|---|---|---|
| 1M | 200 | 6.8% | 25.7% | 18.9 points |
| 1M | 600 | 29.6% | 41.7% | 12.1 points |
| 1M | 1,000 | 43.2% | 50.6% | 7.3 points |
| 200K | 200 | 22.8% | 25.7% | 2.9 points |
| 200K | 600 and 1,000 | 41.7% and 50.6% | the same | 0 |

When a word that the name shares with the request is enough, 200 skills and 1M give 22.6% against 6.1%. In the larger libraries other skills may fit
too and are not marked, so those rows are too high for both sides.

**It is off, and the bar failed.** At most 5 points were allowed, written before the calculation. The command says so when it is turned on. What
would change this is a better delivery by Synaptome, 260 of 350 with 200 skills, and not a different bar. The saving counts as proven only
after a check by hand in Claude Code, with tokens and quality together.

## D-180: The check after an edit is out (2026-12-31)

**Measured.** `checks.afterEdit` (D-141), 24 tasks with a check of their own, 144 sessions with it against 144 without it, OpenCode with gpt-oss-20b, decided
once by a rule that was written before. 47 tasks solved with it, 53 without: 4.2 points fewer, 80% range 8.3 fewer to 0.0. At least 3 points more
were needed. Tokens: 1.3% fewer by task, 4.1% more by sum.

**Why.** The line did change what the agent does: it ran the tests in 43 sessions against 7. But the tests that a project already has did not see the
mistakes. Of 38 sessions that ran them after the last change, 2 ended with a failing test and 20 were not solved. 86 of the 97 failures are wrong
results in cases that the request names and no test covers.

**Decided.** The layer and its code are removed. `checks.loads` (D-171) and `checks.tried` (D-176) stay, off, until they are measured. The next idea has to
compare the work with the request, not with the tests that are there. Paid models and Claude Code were not measured.

## D-181: One process for all messages of OpenCode and Kilo Code (2026-12-31)

**Problem.** The hook took 200 to 270 ms of 200 allowed when code of the project comes with a request (D-173). About 70 ms of that is Node.js
starting, and most of the rest is loading the same files again for each message.

**Decided.** With `SYNAPTOME_PLUGIN_STAYS=on` the plugin starts one process when the agent starts and sends it every message as a line. The process
belongs to the agent: it has no port, installs nothing and ends when the agent ends, also when the agent is killed. The same code answers in both
ways. Until it is ready, when it ends, says something that cannot be read, or needs more than half of the time that a message has, that message goes
to a new process as before, within the same limit. After two such cases the plugin does not try again. When the program on disk was replaced, it ends.

**Measured**, against limits that were written before it was built, on Windows, on a quiet computer, 40 messages for each number, in turns with the way of today:

| | One process | A new one each time |
|---|---|---|
| Before a request, half of the messages | 27 to 47 ms | 182 to 247 ms |
| Before a request, 95 of 100 messages | up to 54 ms | up to 270 ms |
| After a search, 95 of 100 messages | up to 9 ms | up to 197 ms |

The text was the same for 200 of 200 messages. The process was killed at a random moment in 100 messages, in 48 of them before the answer: all 100 were
answered, the slowest in 252 ms. It took 73 MB at the start and 78 MB after 1,000 messages.

The first look at a long table or log (`code.data`, D-162) missed its limit of 200 ms twice. Through this process 95 of 100 reads take up to 80, 19 and 50 ms for a
table of 0.5 MB, one of 0.04 MB and a log, and 313, 233 and 261 ms with a new process each time.

**Not known yet, and the reason why it is off:** these measurements used the files of the plugin in Node.js. OpenCode runs them in another program, and that was not
tried. The check of the tools in a proof run does it when the setting is on. Claude Code and Codex start a command for each event, so this cannot help there.

## D-182: Twelve jobs of a measurement at the same time (2027-01-01)

**Problem.** A measurement ran 7 jobs at a time, beside the 3 jobs of the normal checks. The series that are left before the joint measurement ends would
take more than nine days.

**Decided.** A measurement runs up to 12 jobs at a time, 15 with the normal checks. The documented limit is 20. It starts only with a new series, and only
when the series before it ended without a restriction or a long wait for a machine. Every arm of a series runs with the same number. The number of sessions,
the limits and the rules do not change. After each series the speed of the machines, the sessions that hit the time limit and the jobs that lost their machine
are reported for each arm.

**Known.** Each job has a machine of its own. In four earlier series the speed of the model did not fall with more jobs at once, up to 10. More than 10 was not measured.
