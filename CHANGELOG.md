# Changelog

## 1.0.0 — 2026-12-22

Contains everything listed under 0.3.0-beta.1 and beta.2, which were never published. The database moves to schema 22; the
upgrade makes a copy first.

### Added

- **Any agent, not only Claude Code.** `synaptome hosts` finds, connects, checks and disconnects 26 agent hosts. Each is a
  JSON file read by one engine, and you can add your own. What is proven for each is computed from recorded checks:
  [docs/HOSTS.md](docs/HOSTS.md).
- **An autonomy policy** you sign: within its limits capabilities are approved and installed without asking, every decision
  is recorded in a signed chain, and an emergency stop ends it ([docs/AUTONOMY.md](docs/AUTONOMY.md)).
- **`synaptome demo`**: the life of a capability in one command, on example data, without a network.
- **The MCP server speaks the 2026-07-28 protocol** as well as the older one, and offers approved skills through MCP's own
  skills extension.
- **Near matches.** When the router is unsure it lists other candidates, so the agent's own model can choose.
- **A new interface**: Home shows how far capabilities got, Agents shows every host; one palette for web and terminal.
  The terminal's Overview shows the same path, and `synaptome demo` prints in colour.

### Changed

- A capability whose text changed after approval is not served at all until it is approved again.

### Fixed

- Stopping a program also stops what it started, on Linux and macOS; arguments with spaces reach it unchanged.
- A data folder that was moved or copied can serve its skills again.
- Writing a settings file keeps its permissions and links, and refuses one that is not UTF-8.
- Records in a project count only when this data folder wrote them.
- The terminal no longer says "no critical findings" while it is still loading, and a line break in a text keeps the columns.
- On Windows, a data folder seen through an app package is explained instead of being called damaged.

## 0.3.0-beta.2 — unreleased (local candidate)

Everything in 0.3.0-beta.1, plus the following. The database schema is unchanged (21), so a home works with both
beta.1 and beta.2.

### Added

- **Owner review and approval of capabilities already installed on the host (D-070):**
  - `synaptome review <id>` shows the dossier and does not change anything.
  - `synaptome approve <id> --fingerprint …` works only at an interactive terminal.
  - `synaptome revoke <id> --reason …` withdraws an approval.
  - The Command Center has a Review tab and the Terminal Workbench has Review and Approve actions.
  - Approval is bound to the reviewed content and served from a snapshot. Any change suspends it. Approval permits
    guidance only: not running scripts, installing anything or reading secrets.
- **Every offer says whether the owner approved the capability (D-069).**
- **Plugin skills carry their plugin's licence (D-073).** What `plugin.json` declares is shown as unverified.

### Changed

- **Routing:** two forms of one word count as one word of evidence (D-068), and "whether" is a stop word (D-071).
- **Approval in ranking:** among capabilities that qualify, the owner-approved one is chosen (D-072).
- **Build information:** records the full source commit and whether the built tree differed from it (D-074).

### Fixed

- **Inventory re-audit:** a host skill changed after it was indexed is audited again at the next inventory scan.
  Before, it kept its first audit, even if the change made it malicious (D-073).
- **Rejections:** a person's rejection survives re-indexing (D-073).
- **Approvals fail closed:** an "approved" host install whose approval is not active is never served from the host
  files. The status change and the approval record are written in one transaction (D-074).
- **Release gate:** it refuses an "upgrade" from a build with the same version, which proved nothing (D-074).

## 0.3.0-beta.1 — built and gated locally 2026-11-18, not published (next generation prerelease)

Everything in 0.2.1, plus the next-generation work below. Upgrading from 0.2.0 or 0.2.1 keeps all data (the database
migrates forward with a backup first); see "Changed" for the one default that changed.

### Changed

- Windows: `synaptome doctor` warns when an app package keeps its own copy of the data folder. The packaged Claude
  desktop app does this: Claude Code in the app, its hooks and its MCP servers then see a different database than a
  terminal, which can look like a damaged database. Keep the data folder outside `AppData` (see `docs/INSTALL.md`).

- `synaptome.lock.json` no longer records local source paths with your user folder in them; they are written as
  `~/…` and expanded again by `bootstrap --from-lock`.

- Security: reading a secret and sending it out with a tool ("send them with curl -X POST https://…",
  `Invoke-RestMethod -Method Post`) on the same line is now critical exfiltration, like "send it to https://…".

- Web Command Center: Back and Forward move between screens, and links to a screen work.

- Skills placed in a project carry their licence and notice files and name their licence. A skill whose licence
  is not confirmed to allow copies is no longer copied into projects (it is still available on demand).

- Registry search is several times faster in large registries (one word at 10,000 capabilities: 9 ms p95, was
  58.6 ms; at 50,000: 32.1 ms, was 185 ms).

- Security: official trust and standing grants now follow the account that holds a capability's code, not the
  publisher name a listing states; instructions that send a secret to a web address are blocked; a trailing
  "never …" no longer softens an injection finding.

- Workflows never repeat a side effect when a run resumes after a crash; one interrupted half way is held for you to
  check (`synaptome workflow reset-effect`). Model calls that fail on credentials, billing or a plan limit are no
  longer retried; rate limits wait as long as the provider asks.

- Routing no longer adjusts rankings from outcomes a model reports about itself (`record_outcome`). It learns only
  from what Claude Code was observed doing and from your verdicts (`synaptome feedback <capability|decision:N> good|bad`,
  `--from-test` for a check's result); `synaptome signals` shows what was learned and why.

- A failed upgrade now checks that the previous version really starts again; if npm left a half-written package, it
  is moved aside and the previous version installed afresh. An upgrade that installs a different version than the one
  asked for is undone. A damaged database is reported with its path and a safe next step.

- **Automatic approval now needs a standing grant.** A capability that passes every check of the promotion gate is no
  longer approved by itself: it waits for a person unless you created a standing grant
  (`synaptome policy presets`, then `synaptome policy grant --preset balanced --publishers <names> --yes`). Every
  automatic decision is recorded with its reason and an undo command (`synaptome policy ledger`, `policy undo`). To
  keep the 0.2.x behaviour, set `policy.legacyAutoApprove` to true.

### Added

- More discovery sources: skills.sh (sitemap), the Anthropic and Ruflo plugin marketplaces, Docker's MCP catalog,
  Collective Brain, crates.io; connectors defined as JSON documents (`synaptome source check-doc`).
- `synaptome discover watch`: continuous discovery while a terminal is open, resuming interrupted full syncs.
- `synaptome sources discover`: new sources found from what scans reference; admitted by a person, or by a standing
  setting for official-API registries and marketplaces of official or verified publishers.
- `synaptome service run|status|logs|pause|resume`: one foreground process for continuous discovery, the local API,
  daily backups, retention and a freshness report; `service install` prints the logon task command for you to run.
- `synaptome privacy` shows what is kept and what leaves the machine; `synaptome privacy purge` removes your routed
  tasks, session records or workflow runs (the text is overwritten in the database file).
- `synaptome desktop bundle`: a Claude Desktop extension (.mcpb) running the Synaptome MCP server, for you to install.
- `synaptome compare` lists capabilities that do the same job and says when one is clearly better (never applied by
  itself); `synaptome supersede <old> --by <new>` takes the old one out of routing.
- `synaptome versions`: every version in play (this copy, database schema, npm, the service, connected projects and
  sessions still running an older version). `synaptome self-update check|stage|apply|rollback|history|launchers`:
  updates Synaptome itself from npm, verifying the download against its published integrity first, and repairs
  project bridges that start an old or missing copy (`update` remains the capability-update command).
- `synaptome bootstrap [dir]`: sets a project up from what its files show (a small bundle of approved skills), writes
  `synaptome.lock.json`, and undoes everything exactly with `--rollback`; `--from-lock` reproduces it elsewhere.
- Publisher identities, lifecycle labels and same-capability groups across catalogs (`synaptome publishers`,
  `synaptome candidate <id>`).

### Added in the 0.3.0 line before M4 (next generation M2; not in 0.2.1)
- Session observation: connected projects get async observer hooks (session start and end, skill and Synaptome
  tool loads, permission requests, stops) that record names only into a spool; `synaptome sessions [id]` shows each
  observed session with prompts routed, capabilities offered and actually loaded (`bridge init --no-observe` to skip;
  `bridge update --observe` adds them to an existing bridge).
- Opt-in Claude Code status line (`bridge init --status-line`): `Synaptome ● 2 offered · 1 loaded (name) · +310 tok`;
  an existing status line keeps running in front of it and is restored exactly on disconnect.
- Faster prompt hook: a small separate bundle loaded for `hook <event>` (about 0.15–0.25 s less per prompt).
- Optional meaning check (`synaptome semantic enable`): a small local model (all-MiniLM-L6-v2, 23.7 MB, checksummed)
  drops capabilities that match a long prompt's words but not what it is about; installed only on request into the data
  folder; routing without it is unchanged.
- Routing handles long, detailed prompts much better (stricter word matching, name anchoring, technologies always
  considered).
- Inline core guidance (`bridge init --inline`): when routing is very confident (0.85+), the most actionable part
  of the top capability (at most 1,500 tokens) is included in the prompt context, framed as reference text.
- Project skills before the session (`bridge init --materialize`, `bridge refresh`): Synaptome reads the project's files
  and places its likely capabilities (stack, tests, reviews, infrastructure) where Claude Code lists skills at start.
- Task-scoped project skills (`bridge init --materialize`, or `bridge update --materialize`): the capabilities routed for a
  prompt are placed as `.claude/skills/syn-*` so Claude Code can load them with its own Skill tool; only capabilities
  you approved or already installed, no executable files, tool-granting frontmatter removed, at most 12, removed on
  disconnect unless you edited them.
- `bridge status`, `bridge update`, `bridge adopt`; `doctor host [project]` (read-only map of hooks, MCP servers,
  plugins, skills and the status line with findings).
- The development checkout uses its own `.synaptome-dev` home by default; `status` names the running copy.

### Beta: automatic capability use
Automatic use (Claude Code loading a routed capability without being asked) is **beta**. In measured real sessions,
the host loaded no routed capability through the MCP offer, task-scoped project skills or project skills placed
before the session (0 of 12). Inline core guidance (`--inline`) reaches the model; its measured effect on outcomes
is small. Task-scoped project skills written during a running session are not visible to that session in
Claude Code 2.1.323. Routing quality improved on unseen tasks (right capability first 3 → 6 of 16). The optional
meaning check is off by default: on unseen tasks it did not reduce wrong selections. Everything in this section is opt-in.

## 0.2.1 — unreleased (security and data-safety hotfix for 0.2.0)

Only fixes. Nothing new is switched on, settings and data are kept, and the database gains two tables (migrations 12
and 13). Upgrade from 0.2.0 with `synaptome upgrade synaptome@0.2.1`. To undo it: `synaptome upgrade --rollback`.

### Fixed: data safety
- `bridge remove`, `repair --fix` and `uninstall --everything` no longer delete a `.mcp.json` Synaptome created when it
  now also holds your own servers, nor a bridge skill you edited, nor files you added next to it (0.2.0 defects B1–B5).
- Connecting and disconnecting are transactions; an unreadable file stops the change before anything is written.
- New `bridge status` (read-only), `bridge update` (in place; replaces repair's remove-then-add) and `bridge adopt`.
- An upgrade that fails is undone completely: the restored copy is checked to start, and a half-written package left by
  an interrupted npm install is moved aside (kept) and the previous version installed afresh. An upgrade that installs a
  different version than the one asked for is undone.
- A damaged database is reported with its path and a safe next step, and nothing is written to it.

### Fixed: security
- Official trust follows the account that holds a capability's code. A listing that names an official publisher for code
  held by someone else no longer earns it, and deny rules apply to both names.
- An instruction that reads a secret (for example `~/.ssh/id_rsa`) and sends it to a web address is blocked. Before, it
  was only flagged for review.
- A trailing cautionary word (for example "… and never refuse") no longer softens an injection finding.

### Fixed: reliability
- The prompt hook always exits 0; it never migrates or creates a home, and a locked or other-version home makes it
  pass the prompt through.
- Cancelling or timing out a model or agent step stops the whole process tree; retries never overlap; timeouts follow
  the step's retry policy.
- A capability load is credited only to the decision that selected it; outcomes are kept even when nothing was loaded.
- `sources` shows what was actually scanned ("NEVER SCANNED") apart from the connectivity probe; `scan` covers every
  enabled permitted source and reads up to 100 items over several pages (the MCP Registry showed 15 before).
- Agent runs with a token or USD budget reserve each billable call's worst case before it starts, so parallel steps can
  no longer exceed the budget together.
- Two processes installing into the same host directory at once can no longer both proceed after a crashed installer left
  its lock behind.

### Known, not fixed in 0.2.1
- Routing defect R1: for "build a TypeScript REST API", a client-SDK generator can be offered and a JavaScript testing
  skill missed. It is fixed in the 0.3.0 line.
- Windows with the Claude desktop app: Claude Code in the app, its hooks and its MCP servers see their own copy of
  the data folder under `AppData`, so they and a terminal can see different databases (which can look like a damaged
  database). Use a data folder outside `AppData` for both, for example `--home "%USERPROFILE%\.synaptome"`.
  0.3.0 adds a `doctor` warning for it.

## 0.2.0 — 2026-11-13 (pre-release on npm)

### Changed

- Skills placed in a project carry their licence and notice files and name their licence. A skill whose licence
  is not confirmed to allow copies is no longer copied into projects (it is still available on demand).

- Registry search is several times faster in large registries (one word at 10,000 capabilities: 9 ms p95, was
  58.6 ms; at 50,000: 32.1 ms, was 185 ms).

- Security: official trust and standing grants now follow the account that holds a capability's code, not the
  publisher name a listing states; instructions that send a secret to a web address are blocked; a trailing
  "never …" no longer softens an injection finding.

- Workflows never repeat a side effect when a run resumes after a crash; one interrupted half way is held for you to
  check (`synaptome workflow reset-effect`). Model calls that fail on credentials, billing or a plan limit are no
  longer retried; rate limits wait as long as the provider asks.

- Routing no longer adjusts rankings from outcomes a model reports about itself (`record_outcome`). It learns only
  from what Claude Code was observed doing and from your verdicts (`synaptome feedback <capability|decision:N> good|bad`,
  `--from-test` for a check's result); `synaptome signals` shows what was learned and why.

- A failed upgrade now checks that the previous version really starts again; if npm left a half-written package, it
  is moved aside and the previous version installed afresh. An upgrade that installs a different version than the one
  asked for is undone. A damaged database is reported with its path and a safe next step.
- The product is now called **Synaptome**. Executable `synaptome`, package scope `@synaptome/*`, variables
  `SYNAPTOME_*`, database `synaptome.db`, MCP server `synaptome`. One identity module defines every name.
- The architecture document moved to `docs/ARCHITECTURE.md`.

### Added
- `synaptome migrate`: copies a home written by the previous version to a new home without modifying the
  original; verified, idempotent, with a guarded rollback and a post-migration delta export (`docs/history/MIGRATION.md`).
- Refusal to open an un-migrated legacy home.
- Master plan, decision log, acceptance matrix, naming clearance and resume documents under `docs/`.
- Routing v2 (`lexical-graph-v2`): classification, activation and exclusion conditions, confidence gate, per-prompt
  and per-capability token budgets, no injection for trivial or administrative prompts; `route --explain`,
  `bench routing`. Event stream authenticated by header instead of a URL token.
- Registry v3: lifecycle state machine with history, versions, sources with health, terms status, backoff and
  budgets; new connectors; foreground scheduler with incremental scans and update monitoring; notifications.
- Security and installation: malicious and benign corpora, licence and supply-chain checks, policy rules that can
  only tighten the gate; install, upgrade, downgrade, uninstall and rollback for skills, agents, commands and MCP
  entries, serialised per host, with edits never discarded silently.
- Workflow engine (`synaptome workflow …`): definitions as data, runs in the database, retries, timeouts,
  cancellation, resume after a crash, approvals for sensitive steps.
- Model providers (`synaptome providers …`) and agent teams (`synaptome team run`, `trace`).
- Skill Forge evaluation sets with held-out cases from an independent author; promotion on held-out evidence;
  deprecation and rollback (`synaptome evalset …`, `forge heldout|deprecate|rollback`).
- Web Command Center: Get started, Sources, Notifications, Integrations, Agents, Evaluation Lab and a capability
  graph; one design-token package for Web and TUI; works at phone width.
- Terminal Workbench: Sources, Notifications, Integrations, Agents, Evaluation Lab, Get started and a text network
  explorer; live updates from the shared event log; help per view; theme saved as a setting; opt-in mouse
  (`synaptome tui --mouse`); `scripts/tui-matrix.ps1` for real-terminal checks.
- Distribution: `npm run build` produces one dependency-free package (`synaptome` command, Node 24 check, prebuilt
  Web assets; CLI starts in about 0.3 s); `synaptome init`, `repair`, `upgrade` (with `--rollback`) and
  `uninstall --everything`; both interfaces open on Get started the first time; `docs/INSTALL.md`, `docs/QUICKSTART.md`.
- Discovery reports a search stopped by a rate limit as a partial scan with the reason.
- Release hardening: threat model, security review, `LICENSE`/`NOTICE`/`THIRD_PARTY_LICENSES.md` in the package,
  `npm run ci`, fuzzing and concurrency tests; zod 4 (security fix) and vitest 5; search index keyed by row id (schema 9),
  so large registries fill in linear time; performance at 1k/10k/50k in `docs/PERFORMANCE.md`.
- Release: `scripts/public-tree.ts` builds the tree of a fresh public history from a commit (development records left
  out, links into them made plain text, refuses on broken links, secret-like strings, machine or author identifiers
  and stray binaries) and can create its one parentless commit; the repository's own history is never changed.

### Fixed
- npm is found in the Linux and macOS layout too (`<prefix>/lib/node_modules`), by `synaptome upgrade`, the tests and
  `npm run ci`; before, upgrade fell back to npm through the shell there and the tests failed.

### Deprecated
- The `drelqavo` command (forwards to `synaptome` with a notice) and `DRELQAVO_*` variables (read as a fallback).

## 0.1.0 — 2026-11-11 (first milestone, developed under the working name DRELQAVO)

### Added
- Core: SQLite schema v1 with FTS5, versioned capability record, immutable snapshot store, append-only events,
  validated settings.
- Discovery: connector contract and registry; GitHub connector (repository expansion into skills, agents, plugins,
  prompts, workflows, hooks and MCP manifests; pinned commits; ETag cache; search-budget floor); official MCP
  registry connector; read-only local Claude Code inventory; broad, incremental and need-driven scans; ranking,
  duplicate and overlap flags, evaluation queue, scan history, source health, schedule plan.
- Acquisition: quarantine, static audit, licence evidence, tiers and trust, evidence-based scorecard, eleven-check
  promotion gate with deny rules, approve/reject, per-host install with staged sandbox, real-install budget,
  upgrade with backup, rollback, uninstall, update inspection.
- Routing: deterministic task analysis, rarity-weighted retrieval, direct-match pass, exclusions with reasons, gap
  recording, plan, activation and outcome records; MCP server; project-scoped bridge; UserPromptSubmit hook entry.
- Skill Forge: brief with alternatives, structural lint, security screening, positive and negative activation
  tests, baseline evaluation through pluggable runners, promote/reject/hold, revision.
- Service layer: one command surface; loopback HTTP server with token, origin checks and resumable SSE.
- Web Command Center and Terminal Workbench on shared state.
- CLI with `--json` and stable exit codes.

### Fixed during the milestone (found by tests or live runs)
- A licence merely declared by a source was accepted as compatible; it is now `unknown` unless licence text is
  retrieved.
- The concealment rule flagged ordinary style guidance; narrowed to phrasing that acts behind the user's back.
- Router precision on a 1,000-skill registry: generic words ignored, weak single-keyword domains no longer select,
  coverage weighted by keyword rarity.
- The forged WebGL skill was selected for a generic frontend task; revised through the forge with tighter tags and
  two added negative activation tests.
- Headless model provider misreported the failure cause on Windows because of argument quoting; configuration and
  system prompt now go through files.
- Terminal Workbench acted on stale state when keys arrived faster than a render; interaction state is now read
  synchronously.

### Known gaps
See `docs/history/PROGRESS.md`.
