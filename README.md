<h1><img src="branding/mark.svg" alt="" width="34" height="34" align="top"> Synaptome</h1>

**Your AI agent gets the right skill for the task, without you asking for it.**

There are thousands of skills, agents and MCP servers for AI coding agents. Installing them all fills the context;
choosing by hand means knowing they exist; and any of them can carry hostile instructions. Synaptome runs on your machine
between your agents and those capabilities. It finds them, checks them before anything can run, and gives each task the
few that fit.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/path-dark.svg">
  <img src="docs/media/path-light.svg" alt="A capability is found, checked, approved, offered for a task, loaded by the agent, and learned from.">
</picture>

[![CI](https://github.com/GalHillel/synaptome/actions/workflows/ci.yml/badge.svg)](https://github.com/GalHillel/synaptome/actions/workflows/ci.yml)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-0b5c60)](LICENSE)

## See it in ten seconds

Needs [Node.js](https://nodejs.org) 24 or later.

```
npm install -g https://github.com/GalHillel/synaptome/releases/download/v1.0.0/synaptome-1.0.0.tgz
synaptome demo
```

<sub>The npm registry still has 0.2.1, which lacks the demo and most of what is described here.</sub>

`synaptome demo` plays the whole story in a folder of its own: it connects two agents, meets a task nothing fits, finds two
candidates, blocks the hostile one, serves the good one over MCP, refuses a broken upgrade and puts everything back. No
network, no account, nothing of yours is read. It says which parts are stand-ins.

## Use it

```
synaptome init                                   # its own data folder; changes nothing else
synaptome inventory                              # audits the skills you already have (reads only)
synaptome hosts list                             # which agents are on this machine
synaptome hosts connect opencode --project .     # shows every change, then asks
```

Then work as usual. The agent asks Synaptome when a task may need more than it knows, and gets an approved text or
nothing. `synaptome hosts disconnect` takes out exactly what was put in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/home-dark.webp">
  <img src="docs/media/home-light.webp" alt="The home screen: how many capabilities were found, checked, approved, offered, loaded and helped, what is waiting for you, and which agents are connected.">
</picture>

<sub>Example data. The same state is in the browser (`synaptome dashboard`), the terminal (`synaptome`) and the command line
(`--json` everywhere).</sub>

## Does it work?

We gave a real agent (OpenCode, with two different models) twelve everyday requests such as "Write the release notes for version
1.4.0 from commits.txt". None mentions a skill or Synaptome. The skills hold house rules a model cannot guess, so a rule in
the result shows the skill was used.

| | With Synaptome | Without |
|---|---|---|
| Loaded the right skill, when one fits | **14 of 16** | 0 of 16 |
| House rules followed | **42 of 48** | 0 of 48 |
| Loaded something when nothing was needed | 0 of 8 | 0 of 8 |

One run for each task and model, with 82 capabilities to choose from. In a registry of a thousand real skills the harder part is
finding the right one, and there Synaptome still misses often. [Method, raw data and the weaker
numbers](docs/BENCHMARKS.md).

## Which agents?

OpenCode, Codex, Claude Code, Gemini CLI, Qwen Code, Kilo Code, Copilot CLI, Cursor, Zed and others: 26 in all, and you
can add one with a JSON file. How far each is proven differs a lot, from "a model used it in a real session" to "written
from its documentation". [The full table](docs/HOSTS.md) is computed from recorded checks.

## What it does on its own, and what it does not

| On its own | Only with your yes | Never |
|---|---|---|
| Route a task, offer and serve approved texts | Approve a capability, unless you signed a policy that covers it | Run code from something it downloaded |
| Audit what is found, and block what fails | Connect an agent or change its settings | Switch off a host's own trust question |
| Suspend a capability whose text changed | Scan public sources, or send text to a model | Let a model approve, or count its own praise as evidence |

An [autonomy policy](docs/AUTONOMY.md) widens the first column within limits you sign: sources, publishers, risk, daily
budget. An emergency stop ends it at once. The dashboard listens on this machine only.

## What is inside

- **Router.** Full-text retrieval and evidence rules, local and fast ([numbers](docs/PERFORMANCE.md)). When it is unsure it
  says so and lists near matches, so the agent's own model can choose at no extra cost.
- **Supply chain.** Quarantine, static audit, licences, pinned content, signed decisions, rollback.
  [Threats and controls](docs/THREAT_MODEL.md).
- **Skill Forge.** A task nothing fits becomes a draft skill, promoted only on tests its author did not write.
  [How](docs/SKILL_FORGE.md).
- **Teamwork.** Workflows with specialists, approvals and budgets that survive a restart.
- **Hosts as data.** One engine, one JSON file for each agent. [How](docs/HOSTS.md).

## Limits

- An audit reads text and files. It lowers the risk of a hostile skill; it cannot rule it out.
- The router finds a fitting capability for some tasks and misses others. [Measured recall](docs/BENCHMARKS.md).
- Asking costs tokens. In the runs above, sessions that used a skill took about 1.6 to 2 times as many.
- Forge and Teamwork need a model you choose and allow. Everything else works offline, once the package is installed.

## Read more

[Quick start](docs/QUICKSTART.md) · [Install, upgrade, remove](docs/INSTALL.md) · [Hosts](docs/HOSTS.md) ·
[Benchmarks](docs/BENCHMARKS.md) · [Architecture](docs/ARCHITECTURE.md) · [Decisions](docs/DECISIONS.md) ·
[Research](docs/RESEARCH.md) · [Privacy](docs/PRIVACY_AND_RISKS.md) · [Security](SECURITY.md) ·
[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

Apache-2.0. Bundled third-party code keeps its own licences ([list](THIRD_PARTY_LICENSES.md)). Capabilities you find keep
theirs; none are included.
