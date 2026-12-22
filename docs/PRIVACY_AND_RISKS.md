# Privacy and risk register

## Privacy

**What leaves the machine** (`synaptome privacy` prints this and the counts below)

| Destination | When | What is sent |
|---|---|---|
| Discovery sources (GitHub API, the MCP Registry, npm search, PyPI feeds, crates.io, skills.sh sitemap, plugin marketplaces, Docker's catalog, Collective Brain and the other enabled sources) | scans, update checks, `discover watch` / `service run` | search terms from the strategy list or typed by you, page cursors, repository paths; your GitHub token as the Authorization header for GitHub (read from `gh`, never stored). Never task text: gap searches use taxonomy keywords |
| `registry.npmjs.org` (or the registry npm is set to use) | `versions`, `self-update`, the service's daily check | a request for the public `synaptome` package document; the package file when you apply an update |
| Model providers (Anthropic, OpenAI-compatible, Gemini, a local server) | only when a workflow, agent, forge or evaluation step runs one, and only with a key you set | that step's prompt |
| Claude Code headless (`claude -p`) | `forge author`, `forge eval`, agent and model steps using it | the same prompts, through your own Claude login |

Nothing else: no telemetry, no analytics, no remote storage. The local API and dashboard bind to 127.0.0.1 only.

**What stays local, and for how long**

| Kind | What | Kept |
|---|---|---|
| Routed tasks | the text of each task routed by the hook, CLI or MCP server, the capabilities served, gap samples | until you purge |
| Claude Code sessions | session ids, project folders, event and tool names, the skill or capability loaded; never prompts, tool inputs, file contents or commands | events 30 days (`service.retentionDays`); sessions until you purge |
| Workflow runs | inputs, step inputs and outputs (can contain task text and model answers), agent notes, call sizes and costs | until you purge |
| Backups | daily and pre-upgrade database copies; they hold the above as it was | the newest `service.backupsKept` daily copies; pre-upgrade copies until removed |

`synaptome privacy purge --routing --sessions --workflows [--before YYYY-MM-DD] [--backups] --yes` removes that
history. Without `--yes` it only shows what would go. Deleted text is overwritten in the database file (SQLite
`secure_delete`) and the write-ahead log is emptied, so it does not linger. Capabilities, audits, policy decisions and
your verdicts are not history of your work and stay. Conversations are never stored.

**Reading your existing skills.** `synaptome inventory` reads `~/.claude/skills` and installed plugin skill folders
to index and audit them. It writes nothing there.

**Not built:** encryption at rest (the home is protected by your account's file permissions).

## Risk register

| # | Risk | Likelihood | Impact | Mitigation now | Residual |
|---|---|---|---|---|---|
| 1 | Unprompted routing does not happen in real sessions, so the registry adds little | High (observed once for the skill path) | High | MCP path verified when invoked; deterministic hook installed by `bridge init` and tested through the CLI | Hook not yet observed in a live session (`bridge verify` is blocked by the expired login). Top priority. |
| 2 | Lexical routing recommends a poor capability | Medium | Medium | Rarity weighting, weak-signal rules, exclusions shown, outcomes recorded | No learning from outcomes yet |
| 3 | Static audit misses a malicious skill | Medium | High | Tier B always needs approval; real installs need explicit confirmation and budget; snapshots pinned | No sandboxed execution, no dependency data |
| 4 | Static audit blocks legitimate skills | Medium | Low | Findings shown with file and line; cautionary prose lowered a level | Rules need tuning against more samples |
| 5 | Forge evaluation overstates usefulness | High | Medium | Sample size and method recorded with every run; gate still applies | Cases authored with the skill; n = 5 |
| 6 | Licence misjudged | Low | High | Licence from text only; unknown never passes; acceptance recorded with a reason | Pattern-based detection of a fixed set of licences |
| 7 | Third-party proprietary material redistributed without written permission | Low | High | No third-party proprietary code or text in the repository; ingested copies stay in the local quarantine and are never redistributed; see `docs/internal/PROVENANCE.md` | Third-party licence audit of dependencies and bundled content is a release gate (Phase 11) |
| 8 | Name collision or trademark conflict for "Synaptome" | Medium | Medium | Preliminary clearance in `docs/history/NAMING_CLEARANCE.md`: package registries free, no USPTO record for the name | A live US application for the neighbouring mark SYNAPTOMIX (class 42) is an accepted, unresolved risk; EUIPO, WIPO and the Israeli register are unchecked; legal review is a release gate |
| 9 | Host update changes skill or MCP conventions | Medium | Medium | Adapter per host; status tied to evidence | Only Claude Code exercised |
| 10 | `node:sqlite` is still marked experimental in Node 24 | Low | Medium | Warning suppressed only in the launcher; migrations back up the file | Swap to `better-sqlite3` is isolated to `packages/core/src/db.ts` |
| 11 | Two processes write at once | Low | Low | WAL, busy timeout, short transactions | Long scans hold no transaction |
| 12 | Windows-only validation | Certain | Medium | Paths and process spawning written portably | macOS and Linux untested |
