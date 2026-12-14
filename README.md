# Synaptome

Synaptome is a local tool for discovering and reviewing skills, agents and MCP servers for AI coding hosts such as Claude Code. It quarantines discovered content, records audit results in a local registry, and suggests a short list of capabilities for a task. A suggestion is not an installation: approval, installation and host activation are separate steps.

The terminal, browser dashboard and CLI share a local SQLite database and a store for rollback snapshots. Discovery and configured model providers can make network requests.

| Interface | Start it with | For |
|---|---|---|
| Terminal Workbench | `synaptome` | working next to an AI coding tool in a terminal |
| Web Command Center | `synaptome dashboard` | reviewing, inspecting and approving in a browser (loopback only) |
| CLI | `synaptome <command> [--json]` | scripts and agents; stable exit codes |

## Status

**Pre-release: [v0.2.1](https://github.com/GalHillel/synaptome/releases/tag/v0.2.1).** This hotfix protects user-owned project files during cleanup and verifies recovery from failed upgrades. If you are on 0.2.0, read the release notes and upgrade before running cleanup on projects with edited bridge files.

The release notes and [acceptance matrix](docs/ACCEPTANCE_MATRIX.md) describe the historical Windows verification. The [December 14 CI run](https://github.com/GalHillel/synaptome/actions/runs/49246398950) failed, so do not treat the current branch as green. A real install on macOS and Linux is not yet verified.

Executable content requires manual approval; dynamic isolation is not verified. Explicit invocation is supported for the tested Claude Code workflow. In the measured sessions, Claude Code did not automatically load an offered capability. Most providers other than headless Claude Code have not been verified with a live call.

## Reviewer route: recommendation is not execution

Start with the [acceptance matrix](docs/ACCEPTANCE_MATRIX.md) to separate verified behavior from planned or partial support. The useful demo is one local fixture: inspect the reasoning behind a suggestion, show where human approval is required, and point to rollback behavior. Use the [packaged black-box test guide](tests/blackbox/README.md) for repeatable checks rather than installing third-party capabilities for a demo.

## Install

Requires Node.js 24 or later.

```
npm install -g synaptome@0.2.1
synaptome init
```

To install a build of your own, make a package file from this repository (`npm run build`, then `npm pack` in
`dist/`). Details, data locations, upgrade, repair and uninstall: [`docs/INSTALL.md`](docs/INSTALL.md). Fifteen steps
from nothing to a working setup and back: [`docs/QUICKSTART.md`](docs/QUICKSTART.md).

## What a session looks like

```
synaptome inventory                       # index and audit the skills already installed for Claude Code (read only)
synaptome scan                            # discover candidates from public sources
synaptome evaluate --next 3               # quarantine, audit, score and gate the next three
synaptome approve <capability>            # approve (does not install)
synaptome install <capability>            # into a sandbox copy of the host; --real --yes for the real one
synaptome route "write release notes from the merged changes" --explain
synaptome init --project <folder>         # let that project's Claude Code ask Synaptome for capabilities
```

## The lifecycle

```
DISCOVERY     discovered -> ranked -> queued
ACQUISITION   quarantined -> audited -> scored -> tested -> registered -> approved | rejected | blocked
INSTALLATION  installed for one host (sandbox first; a real host only with explicit confirmation)
ACTIVATION    served for one task, recorded with its outcome
```

Approved is not installed. Installed is not activated. Each stage has its own records and commands.

## Safety

- Discovered content is treated as untrusted and quarantined. The audit does not run downloaded executable content.
- A capability that fails the audit is blocked from routing and installation; executable content needs a person.
- Installs and cleanup track file ownership. The 0.2.1 cleanup fixes preserve user-owned and edited files when disconnecting a project.
- The Claude Code project bridge writes configuration inside the selected project rather than changing global Claude Code settings.
- The local dashboard listens on loopback, needs a per-start token sent in a header, and refuses foreign origins and
  Host names.

Threats and their controls: [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md). Reporting a vulnerability:
[`SECURITY.md`](SECURITY.md).

## Working on Synaptome

```
npm install
npm run ci          # typecheck, all tests, build, licence check, npm audit
```

[`INSTALLATION.md`](INSTALLATION.md) (working from source) · [`CONTRIBUTING.md`](CONTRIBUTING.md) ·
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/DECISIONS.md`](docs/DECISIONS.md) ·
[`docs/PERFORMANCE.md`](docs/PERFORMANCE.md) · [`CHANGELOG.md`](CHANGELOG.md).

```
packages/core          identity, schema, SQLite and migrations, events, registry, snapshot store, home migration
packages/discovery     connector contract, scan engine, ranking, overlap, scheduler, update monitor
packages/connectors    GitHub, MCP registry, npm, PyPI, GitLab, curated lists, local Claude Code inventory
packages/security      static audit, licences, supply chain, tiers, scorecard
packages/acquisition   quarantine pipeline, promotion gate, installer, rollback, update inspection, repair checks
packages/adapters      host adapters (Claude Code; OpenCode experimental)
packages/router        task analysis, retrieval, selection, budgets, gaps, activation records
packages/mcp-server    stdio MCP server for hosts
packages/evaluation    graders, runners, headless model provider
packages/forge         Skill Forge: gaps to tested, evaluated skills
packages/workflow      workflow engine (runs in SQLite, approvals, resume)
packages/providers     model providers with recorded verification
packages/agents        specialist agents as workflow steps
packages/ui-tokens     the one palette and type scale for Web and terminal
packages/service       one command surface for every interface, loopback HTTP server
apps/cli               the synaptome command (init, repair, upgrade, uninstall and everything else)
apps/terminal-workbench  Ink terminal interface
apps/command-center    React web interface
```

## Licence

Apache-2.0 ([`LICENSE`](LICENSE), [`NOTICE`](NOTICE)). The package bundles third-party code under its own licences,
listed with their texts in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md). Capabilities Synaptome discovers are
downloaded to your machine and keep their own licences; none are bundled. The name "Synaptome" has had a preliminary
clearance check only ([`docs/NAMING_CLEARANCE.md`](docs/NAMING_CLEARANCE.md)).
