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
| Agent sessions | session ids, project folders, event and tool names, the skill or capability loaded; never prompts, tool inputs, file contents or commands. With `output.shorten` on (off by default), also the whole output of the commands that were shortened, in `cache/output`, readable only by you. With `capsules.enabled` on (off by default), also your requests and the text files of the project (up to 200 files and 2 MB, never one that holds a key) as they were before and after the work, in `capsules`, readable only by you | events 30 days (`service.retentionDays`); kept output 30 days and at most 200 results; examples for capsules 30 days and at most 40 for a project, longer when a learned program rests on them; sessions until you purge |
| Workflow runs | inputs, step inputs and outputs (can contain task text and model answers), agent notes, call sizes and costs | until you purge |
| Backups | daily and pre-upgrade database copies; they hold the above as it was | the newest `service.backupsKept` daily copies; pre-upgrade copies until removed |

`synaptome privacy purge --routing --sessions --workflows [--before YYYY-MM-DD] [--backups] --yes` removes that
history. Without `--yes` it only shows what would go. Deleted text is overwritten in the database file (SQLite
`secure_delete`) and the write-ahead log is emptied, so it does not linger. Capabilities, audits, policy decisions and
your verdicts are not history of your work and stay. Conversations are never stored.

**Counting tokens.** `synaptome usage` reads the logs that Claude Code, Codex and OpenCode keep on this computer. It shows numbers, models, folders, session ids and names of tools, never the words of a session, and it
stores and sends nothing.

**Reading your existing skills.** `synaptome inventory` reads the `skills` folder of Claude Code (in `~/.claude`, or in
`CLAUDE_CONFIG_DIR` when that is set), installed plugin skill folders, and the user skill folders of the other supported
agents, such as `~/.agents/skills` and `~/.config/opencode/skills`, to index and audit them. It writes nothing there.
Permission to approve skills of the computer without asking covers the other agents' folders only when
`autonomy.inventoryRoots` names them.

**Not built:** encryption at rest (the home is protected by your account's file permissions).

## Risk register

| # | Risk | Likelihood | Impact | Mitigation now | Residual |
|---|---|---|---|---|---|
| 1 | An agent does not ask Synaptome, so the registry adds little | Medium | High | A prompt hook where the host has one; seen working in OpenCode ([BENCHMARKS.md](BENCHMARKS.md)) | Not measured in Claude Code |
| 2 | The router misses a fitting capability or picks a poor one | High | Medium | Rarity weighting, stated reasons, near matches, learning from observed use and your verdicts | In a large registry a fitting skill is missed about half the time |
| 3 | Static audit misses a malicious skill | Medium | High | Tier B always needs approval; real installs need explicit confirmation and budget; snapshots pinned | No sandboxed execution, no dependency data |
| 4 | Static audit blocks legitimate skills | Medium | Low | Findings shown with file and line; a finding is lowered a level where the sentence forbids or describes the act | Rules need tuning against more samples |
| 5 | A Forge evaluation overstates usefulness | Medium | Medium | Held-out cases by another author, sample size stored with every run, the gate still applies | Few cases |
| 6 | Licence misjudged | Low | High | Licence from text only; unknown never passes; acceptance recorded with a reason | Pattern-based detection of a fixed set of licences |
| 7 | Third-party proprietary material redistributed without written permission | Low | High | No third-party proprietary code or text in the repository; ingested copies stay in the local quarantine and are never redistributed | The licences of bundled packages are listed in `THIRD_PARTY_LICENSES.md`, written by the build |
| 8 | Name collision or trademark conflict for "Synaptome" | Medium | Medium | Preliminary clearance: package registries free, no USPTO record for the name | A live US application for the neighbouring mark SYNAPTOMIX (class 42) is an accepted, unresolved risk; EUIPO, WIPO and the Israeli register are unchecked; legal review is a release gate |
| 9 | A host update changes its skill, hook or MCP conventions | Medium | Medium | One manifest for each host, levels computed from recorded checks | Most hosts were not run |
| 10 | `node:sqlite` is still marked experimental in Node 24 | Low | Medium | Warning suppressed only in the launcher; migrations back up the file | Swap to `better-sqlite3` is isolated to `packages/core/src/db.ts` |
| 11 | Two processes write at once | Low | Low | WAL, busy timeout, short transactions | Long scans hold no transaction |
| 12 | macOS and Linux behave differently | Medium | Medium | Paths and process starts are written portably; the CI workflow names all three systems | Version 2 has not run there yet |
