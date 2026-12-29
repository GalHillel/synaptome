# Architecture

## Shape

```
        Terminal Workbench (Ink)      Web Command Center (React)       CLI            AI hosts (26, as data)
              in-process                   HTTP + SSE (loopback)     in-process        MCP stdio / skill / hook
                    \                            |                      |                    /
                     +---------------- packages/service: createApi(sys).call(name, args) ---+
                                                 |
   discovery -> acquisition (security, adapters) -> router -> forge/evaluation        (domain packages)
                                                 |
                              packages/core: SQLite (WAL, FTS5) + snapshot store + events
```

One process model: every interface opens the same home directory and calls the same library. There is no daemon
that must be running. SQLite in WAL mode with a busy timeout lets the CLI, the workbench and the dashboard run at
the same time.

**State sharing.** Every mutation appends a row to `events`. `watchEvents` (core) delivers new rows as they are
committed: rows written by the same process on the next turn of the event loop, rows written by another process
when SQLite's `data_version` changes (checked every 250 ms; the events table is read only when it changed; a rolled-back
write is never announced). The dashboard streams them over SSE (resumable with `Last-Event-ID`); the workbench
updates its status line and reloads its view (at most once per 150 ms); the CLI prints them (`synaptome events`). An action taken in
one interface therefore appears in the others without any interface-specific state. Verified: a rejection made in
the browser appeared in the CLI event log with origin `web`, and the workbench's status line showed a CLI routing
decision as it happened.

## Interfaces

- **Web Command Center** (`apps/command-center`): React, bundled by esbuild when `synaptome dashboard` starts and
  served on loopback with a per-start token sent as a header (never in a URL). `main.tsx` holds the shell (navigation,
  palette, shortcuts, theme, event stream); screens live in `views.tsx`, `screens.tsx` and `graph.tsx`; `lib.tsx`
  holds the API client, the live-event stream (exponential backoff, stops with a reload banner after a stale-token
  401) and shared components. Its pages are listed in `docs/INTERFACES.md`.
- **Design tokens** (`packages/ui-tokens`): the only definition of colours, spacing and type; emitted as CSS variables
  for the web and as a palette for the terminal workbench (D-026).
- **Terminal Workbench** (`apps/terminal-workbench`): Ink, in-process with the core. `workbench.tsx` draws the whole
  screen as a grid of exactly width x height cells (three panes when wide, two when medium, one when narrow); each of the
  views is a module in `views/` with `load`, `inspect` and `actions` over `api.call`; `kit.ts` holds shared marks and
  actions; `theme.ts` takes its palette from `packages/ui-tokens`. Live updates come from `watchEvents`. Mouse is
  opt-in (SGR reports, presses and wheel only). `SYNAPTOME_TUI_REPORT` makes it write a startup report, used by
  `scripts/tui-matrix.ps1` to run it in real terminals (D-027).

## Hosts

`packages/hosts` holds one JSON manifest for each agent host (where its settings, skills, instructions and hooks live, and in
what shape) and one engine that reads them: `detect`, `planConnection` (every change, with a fingerprint), `connect`
(journal, atomic writes, own text edits that keep comments and order), `status`, `disconnect` and `recover`. The
compatibility levels are computed from records in `evidence/`, never typed in. `packages/adapters` installs a capability
into a host through the same manifests. Records Synaptome leaves in a project are sealed with a key of its data folder, so a
record that arrives with a repository is not believed (D-079, D-081). See `docs/HOSTS.md`.

The plugins for agents that take no hook commands are the files in `packages/service/plugin`. They are shipped as they are, and
`packages/service/src/plugin-folder.ts` writes them into the data folder when a host is connected or Synaptome is upgraded.

## Code index

`packages/code` indexes the code of a project in one SQLite file (D-130). `project-files.ts` lists the files that ignore files do
not leave out, `definitions.ts` finds definitions in thirteen languages after `mask.ts` has hidden comments and strings, and
`code-index.ts` stores them with the words of each piece and answers `define`, `outline` and `search`. An update reads only
files whose size, time or hash changed. No other package uses the index yet.

`named.ts` finds the files, folders and definitions that a request names and reads them from the disk (D-131). The prompt hook
loads it from `code/index.mjs`, a bundle of its own, only when `code.inRequest` is on and the request is longer than a small
step. `hook-code.ts` puts the text after the chosen skills and keeps in `cache/code` what a session was already given. `map.ts`
lists the project for the first request (`code.map`), `code.whole` brings a small project in full instead (D-134), and `searched.ts` finds definitions for a search of the agent
(`code.inSearch`, hook `after-tool`, D-132). The same hook can give the small files of a
short search result with the result (`code.ahead`), the outline of a large file at its first read (`code.outline`, D-146), and
what a large table or log holds at its first read (`code.data`, D-162; `rows.ts` reads the table, `columns.ts` describes it).

`closed.ts` reads the rules with which a person closes files to an agent, and `project-files.ts` leaves such files out for every feature that reads a
project (D-149). Both are in `files/index.mjs`, which the bundles for code, capsules, checks and renames load.

`rename.ts` gives a definition of a JavaScript or TypeScript project another name (D-148), for `synaptome rename`. It is a bundle of its own,
`rename/index.mjs`, because it holds the TypeScript compiler; only that command loads it. `renaming.ts` tells the agent about the command
(`code.rename`), without the compiler. `lean.ts` gives a request for something new a short rule, once in a session (`code.lean`, D-151).

`packages/output` shortens what a command printed (D-133). `shorten.ts` is a pure function of the command, its text and its exit
code; `rare.ts` drops lines whose form repeats, `search.ts`, `git.ts` and `json.ts` know their kinds of output; `kept.ts` keeps the
whole text in `cache/output`, and `synaptome output KEY` prints it. The hook `after-tool` calls it when `output.shorten` is on.

`packages/capsules` does jobs that repeat (D-140), only when `capsules.enabled` is on. `samples.ts` keeps the text files of a
project before and after a request, `request.ts` compares requests and finds what changes between them, `begin.ts` decides at the
start of a request, `learn.ts` takes a program that the agent wrote, `finish.ts` compares it with what was done without it.
`sandbox.ts` runs a program in a process without rights, `entry.ts` and `shape.ts` stop it when a file is not like the earlier ones,
`write.ts` writes all of its files or none and can take them back. With `capsules.direct` on, `text.ts` answers the person
without a call of the model in the agents that can show it (D-153). The hook loads it from `capsules/index.mjs`.

`packages/checks` runs the check of a project after an edit (D-141), only when `checks.afterEdit` is on. `command.ts` decides whether
a command is nothing but a check and finds the one of a project, `run.ts` runs it with a time limit and ends all of its processes,
`failure.ts` keeps the lines that say why it failed, and `index.ts` holds what a session did. The hook loads it from `checks/index.mjs`.

`packages/usage` counts the tokens of Claude Code, Codex and OpenCode from their own logs (D-144, D-159), for `synaptome usage`. `opencode.ts` reads a
database, and `prices.ts` holds the public prices with their date. `claude.ts` and
`codex.ts` turn a log into one row for each call to a model, and `index.ts` adds the rows up. `sources.ts` shares the context of each call
of Claude Code between what caused it (D-150).

## Languages

`packages/language` turns a Hebrew request into English words before the router sees it (D-084), from `data/lexicon.json`.
Hebrew in Latin letters is written back in Hebrew letters with `data/hebrew-words.txt`; the words in `data/english.txt` are
left alone. Requests in other languages stay as they are and are understood by the encoder only (D-126).

The encoder that ranks by meaning is in `encoder/` (`SYNAPTOME_ENCODER`), written by `scripts/encoder-pack.py`. Only the
process `synaptome ranker` loads it. The hook, the MCP server, the dashboard and `route` start that process when they need it
and ask it over a connection on 127.0.0.1. `ranker.json` in the data folder, readable by its owner, holds the port and a
secret; both sides prove that they know it before any text is sent. For the hook it makes the whole decision and stores it
once the hook confirms that it still waits (D-100); without it the hook decides alone. A request that is not in English
is ranked by the point halfway between itself and its English reading (D-123). The process ends when nobody asked for
`routing.meaning.idleMinutes`, and before an upgrade, an uninstall or a purge. `SYNAPTOME_RANKER=off` never starts it.

## Distribution and lifecycle

`npm run build` (`scripts/build.ts`, esbuild) writes `dist/`: `synaptome.mjs` (launcher: Node ≥ 24 check, warning
filter, records its own path as `SYNAPTOME_LAUNCHER`), `cli.mjs` (every workspace package and dependency in one ES
module), `hook/` (the small part that a host starts on every prompt), `web/` (prebuilt Command Center, served by the dashboard when present; in the repository the dashboard
bundles in memory instead), `package.json` (no dependencies) and `build-info.json` (bundled npm packages and sizes). The
development launcher (`apps/cli/bin/synaptome.mjs`, TypeScript through tsx) stays for work in the repository.

The program and the data folder have separate lifecycles (D-028): `init` (set up and verify; `install.json`),
`repair [--fix]` (`checkInstallations`, `restoreMissingInstall`, project bridge checks, and the renewal of what an earlier version wrote into projects and hosts), `upgrade <spec>` and
`upgrade --rollback` (`<home>/versions/`, `<home>/backups/`, `<home>/upgrades.json`; an older version refuses a newer
database), `uninstall --everything` (rollbacks newest first, `bridgeRemove` for every project recorded by
`bridge.initialised` events, every host connection and the scheduled task removed, data kept unless `--delete-data`). Commands live in `apps/cli/src/commands/setup.ts` and
`upgrade.ts`. The update center (D-057) adds `versions` and `self-update check|stage|apply|rollback|history|launchers`
(`apps/cli/src/versions.ts`, `commands/update.ts`): the package is downloaded and verified against the registry's
published integrity before `upgrade` installs it (the packages of the last three upgrades are kept for a rollback, older ones are removed), the installed version must be the one published, and a restore that
leaves a copy that does not start moves the half-written package aside and installs the saved one afresh.

## Identity

`packages/core/src/identity.ts` is the only place the product's names are defined: display name, executable,
environment prefix, data directory, database file, token header, MCP server name, install marker, snapshot
manifest and bridge record. Everything else reads `PRODUCT`. `LEGACY` holds the names used before the product
was called Synaptome and is read only by the migration, the legacy-home guard, the install-marker lookup and
`bridge remove`. `env(name)` reads `SYNAPTOME_<name>` and falls back to the old variable with a notice on
stderr. Nothing derives identity from the repository folder name.

## Storage

- `synaptome.db` — one SQLite file. Versioned migrations (`MIGRATIONS` in `packages/core/src/db.ts`); the file is
  copied to `backups/` before a pending migration is applied to an existing database.
- Full-text search: FTS5 with BM25 over name, description, tags and body. The optional check by meaning keeps its vectors
  in the same file. Known weaknesses: `docs/INTELLIGENCE_KERNEL.md`.
- Graph: `relations(src, rel, dst, weight, evidence)`. No graph database.
- `store/<capability>/<hash16>/` — immutable snapshots with a manifest of per-file hashes. Reads re-hash and refuse
  on mismatch.
- `quarantine/<candidate>/<hash16>/` — untrusted downloads. Never executed, never read as instructions.
- `sandbox-hosts/<host>/…` — staged host directories used before any real install.

Default home: `%LOCALAPPDATA%\synaptome` (or `~/.synaptome`); override with `SYNAPTOME_HOME` or `--home`.

A home written under the previous product name is never opened in place. `openSystem` refuses it and
`synaptome migrate` copies it to a new home as one verified, staged operation with a guarded rollback
(`packages/core/src/migrate.ts`).

## Extension interfaces

Defined in `packages/core/src/schema.ts`. Each has a real implementation and tests; nothing here is speculative.

| Interface | Implementations | Proof it is pluggable |
|---|---|---|
| `DiscoveryConnector` | one module or JSON document for each source in `packages/connectors` | `discovery.test.ts` defines a connector inside the test file and scans with it |
| `CapabilityProvider` | snapshot store | integrity test in `core.test.ts` |
| `HostAdapter` (+ `TargetOps`) | one adapter made from each host manifest, and Claude Code's own (skills as directories; agents and commands as one file with a sidecar record; MCP servers as one entry in a project `.mcp.json` with a sidecar ledger), all hosts in `packages/hosts` | `acquisition.test.ts` installs through both; `install-matrix.test.ts` and `adapter-kinds.test.ts` run the lifecycle through every target shape; a test swaps in a broken adapter |
| `RoutingStrategy` | `lexical-graph-v2` | `routeTask` accepts any strategy; the forge passes a configured one |
| `PermissionPolicy` | tiered promotion gate | used by acquisition and by the forge |
| `EvaluationRunner` | model runner, imported-transcript runner | `forge.test.ts` |
| `ModelProvider` | `packages/providers`: headless Claude Code (VERIFIED by live call), Anthropic API, OpenAI-compatible (OpenAI, Ollama, other local servers), Gemini (contract-tested; UNVERIFIED until a live call with credentials) | `providers.test.ts` drives each protocol through a fake transport |
| `WorkflowExecutor` | plan-only executor (router), and the workflow engine in `packages/workflow` (runs in SQLite, step runners: api-call, model, approval, noop, shell) | `engine.test.ts` injects its own runners; a test kills the executing process and resumes elsewhere |
| Agents | `packages/agents`: five specialists as `agent` steps of the workflow engine, with hand-offs, blackboard, budgets and per-call trace | `agents.test.ts` runs the shipped team with a deterministic fake provider |

Adding a source is one `register()` call in `packages/connectors/src/index.ts`. Adding a host is one
JSON file in `packages/hosts/manifests`, or in the data folder for a private one.

## Selective activation

The registry can hold thousands of capabilities because it is never copied into a host's skill listing. A host
reaches it through:

1. **MCP server** (`synaptome mcp`): `route_task`, `get_capability`, `search_capabilities`, `record_outcome`; both the
   2026-07-28 protocol and the older handshake. Approved skills are also served through MCP's own skills extension, with
   their SHA-256 digests. When the router is unsure it adds near matches, so the host's model can choose (D-080).
2. **Hook** (`synaptome hook user-prompt`): deterministic injection of the routed capability for a prompt, and one line for the person (D-101). For an agent whose hook runs before every model call, it answers once for each message (D-102). OpenCode and Kilo Code take only plugins: their settings name a folder in the home folder, and the small plugin there starts the same hook (D-104).
3. **Bridge skill**: one small skill that tells the model to call the above. It and the MCP server are written where no hook sees every message, or on request (D-113).

Native installation of a skill into a host directory is a separate, explicit, per-host step. Limits and what was
observed are in `docs/INTELLIGENCE_KERNEL.md`.

## Decisions

The reasons for these and later choices are in [DECISIONS.md](DECISIONS.md).

| Decision | Why |
|---|---|
| TypeScript on Node.js 24 everywhere | one language for the core, the terminal and the browser; SQLite is built into Node.js |
| Ink for the Terminal Workbench | runs in the process of the core |
| A router without a model | explainable, testable and free; near matches let the host's own model choose |
| An events table, no message bus | one machine, and a reader can continue where it stopped |
| One package without dependencies | everything is bundled at build time, so one command installs it |
