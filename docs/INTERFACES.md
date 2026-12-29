# Interfaces

The Terminal Workbench, the Web Command Center and the command line call the same function,
`createApi(sys).call(name, args)` in `packages/service`. Each query and action is defined once. An action taken in one
interface shows up in the others through the events table.

## Terminal Workbench

Start: `synaptome` or `synaptome tui`, with `--theme dark`, `light` or `auto`.

It is written with Ink, runs in the process of the command line and shares its types. It draws the screen itself as a grid
of exactly the size of the terminal, so no line wraps.

| Width | Layout |
|---|---|
| 132 columns or more | navigation, list, inspector |
| 78 to 131 | navigation and list; Enter or `i` opens the inspector in place of the list |
| under 78 | one pane; the title line names the view |

Views: Overview, Discover, Skills, Queue, Security, Routing, Forge, Workflows, Logs, Hosts, Sessions, Autonomy, Host
integration, Grants, Network, Sources, Notifications, Integrations, Agents, Evaluation Lab, Settings, Get started.

Keys: `↑ ↓ j k` move, `PgUp PgDn g G` jump, `← → h l Tab` and `1` to `9` switch the view, `Enter` or `a` lists the
actions, `i` opens the inspector, `[ ]` scrolls it, `Space` marks a row, `/` filters, `:` or `Ctrl+K` opens the palette,
`o` shows the last result in full, `r` refreshes, `t` changes the theme, `?` shows the help, `q` or `Ctrl+C` quits.

- An action that changes something shows what it will do. `y` counts only after the last line was on the screen.
- Without a terminal it prints a hint and ends with exit code 2.
- `NO_COLOR` is respected. A state is always a mark and a word, never a colour alone.
- The mouse is off by default; the setting `ui.mouse` turns on presses and the wheel.
- On an error or on exit it leaves the alternate screen and restores the cursor.

## Web Command Center

Start: `synaptome dashboard`, with `--port 4319` and `--no-open`. It listens on this machine only. Every request needs the
token of this start, and the origin and host are checked.

| Place | Pages |
|---|---|
| Home | Home, Get started |
| Agents | Agents, Sessions, Claude Code map |
| Library | Capabilities, Graph |
| Discovery | Candidates, Sources |
| Review | Queue, Security |
| Routing | Routing |
| Studio | Skill Forge, Evaluations |
| Teamwork | Workflows, Specialists |
| Autonomy | Decisions, Standing grants |
| Activity | Events, Notifications |
| Settings | Settings, Model providers |

Keys: `/` searches, `Ctrl+K` opens the palette, `0` to `9` open the first ten places, `t` changes the theme, `Esc` closes,
`?` shows the help. A real installation is not offered here; it needs the command line.

## Command line

Every command takes `--json`, `--home <folder>` and `--help`.

| Exit code | Meaning |
|---|---|
| 0 | done |
| 1 | an error, or a part of the command failed |
| 2 | the command line is wrong |
| 3 | refused by a policy |
| 4 | the named thing does not exist |
| 5 | something it needs is not available |

### Set up and maintain

| Command | Parts | What it does |
|---|---|---|
| `init` | | sets up the data folder and shows what is on this machine |
| `demo` | | plays the life of a capability in a folder of its own |
| `status` | | what the registry, discovery and routing hold |
| `doctor` | | runs the diagnostics |
| `repair` | | finds drift, and fixes what is safe with `--fix` |
| `events` | | the append-only event log |
| `config` | `get` `set` | reads and changes settings |
| `privacy` | `report` `purge` | what is kept and what leaves the machine; removes your history |
| `versions` | | every version in use |
| `self-update` | `check` `stage` `apply` `rollback` `history` `launchers` | updates Synaptome from the registry |
| `upgrade` | | installs another version, or goes back to the one before |
| `migrate` | | copies a data folder of the earlier product name |
| `uninstall` | | removes one installation, or everything with `--everything` |

### Agent hosts

| Command | Parts | What it does |
|---|---|---|
| `hosts` | `list` `show` `connect` `disconnect` `status` `check` `repair` `matrix` `add` `template` | finds and connects agents |
| `bridge` | `init` `verify` `remove` `status` `refresh` `update` `adopt` | the connection of one project to Claude Code |
| `bootstrap` | | gives a project a few approved skills that fit it, and a lockfile |
| `desktop` | `bundle` | builds an extension file for Claude Desktop |
| `sessions` | | sessions seen through the hooks |
| `mcp` | | the MCP server on standard input and output |
| `hook` | | what a host calls on a prompt or an event |

### Find and check capabilities

| Command | Parts | What it does |
|---|---|---|
| `sources` | `discover` `candidates` | the sources, and new ones that were found |
| `source` | `show` `enable` `disable` `check-doc` `trail` `promote` `reject` `retire` `docs` `budget` | manages one source |
| `scan` | | looks for capabilities |
| `scans` | | the history of scans |
| `candidates` | | what was found, in order |
| `candidate` | | one of them in full |
| `publishers` | | who publishes them |
| `discover` | `watch` | keeps looking, in the foreground |
| `scheduler` | `status` `run` | runs the checks that are due |
| `schedule` | | shows or registers an hourly task |
| `service` | `run` `status` `logs` `pause` `resume` `install` | discovery, maintenance and the local API in one process |
| `notifications` | | what needs a look |
| `evaluate` | | fetches a candidate, audits, scores and tests it |

### Decide and install

| Command | Parts | What it does |
|---|---|---|
| `skills` | `search` `list` `facets` | browses the registry |
| `inspect` | | everything known about one capability |
| `review` | | the review of a skill that is already on this machine |
| `approve` | | approves the content that was shown |
| `revoke` | | withdraws an approval |
| `reject` | | rejects a capability |
| `install` | | installs into a sandbox, or for real with `--real --yes` |
| `installs` | | the queue and the history |
| `installation` | | one installation |
| `rollback` | | undoes an installation |
| `downgrade` | | installs an earlier verified version |
| `update` | `check` `inspect` `apply` | updates of capabilities |
| `inventory` | | indexes the skills you already have, read only |
| `audit` | | the security overview |
| `policy` | `show` `presets` `grant` `grants` `revoke` `ledger` `undo` `stages` `suspend-check` `test` `set-rules` | rules, grants and decisions |
| `autonomy` | `status` `set` `stop` `resume` `reanchor` `run` `task` `install` `verify` `log` | the autonomous policy engine |

### Route

| Command | Parts | What it does |
|---|---|---|
| `route` | | selects capabilities for a task |
| `run` | | selects capabilities for a request, then starts an agent that has no hook with both |
| `output` | | prints the whole output of a command that was shortened for an agent, or only some lines of it |
| `capsules` | `list` `learn` `run` `undo` `forget` | programs learned from jobs that repeat in a project: shows them, checks a new one against the earlier results, runs one, takes its files back, deletes them |
| `rename` | | gives a function, class, type or constant of a JavaScript or TypeScript project another name in every file that uses it; shows the changes, and writes them with `--write` |
| `usage` | | shows the tokens that Claude Code, Codex and OpenCode used, read from their logs, and what they would cost at public prices; `--by source` shows what was sent again and again in Claude Code |
| `activate` | | gives the text of one capability |
| `outcome` | | records how a task went |
| `decisions` | | the history of routing |
| `activations` | | what was given to which host |
| `gaps` | | tasks that nothing fitted |
| `feedback` | | your verdict on a capability |
| `signals` | | what routing learned, and from what |
| `compare` | | capabilities for the same purpose, side by side |
| `supersede` | | replaces one capability with another |
| `ranker` | | ranks the skills of this home by meaning until it is idle; it is started when needed and not listed in the help |
| `bench` | | measures routing on the labelled tasks |

### Create and work together

| Command | Parts | What it does |
|---|---|---|
| `forge` | `list` `new` `show` `author` `check` `export-evals` `eval` `revise` `heldout` `deprecate` `rollback` `decide` | turns a gap into a tested skill |
| `evalset` | `show` `add` `import` `remove` | the cases a skill is tested with |
| `eval` | | recorded evaluations |
| `workflow` | `list` `show` `validate` `run` `runs` `status` `reset-effect` `approve` `cancel` `resume` `history` | runs workflows |
| `agents` | `list` `show` | the specialists |
| `team` | `run` | gives a task to a team |
| `trace` | | every model call of a run |
| `providers` | `list` `test` `select` | the model providers |
| `dashboard` | | starts the Web Command Center |
| `tui` | | opens the Terminal Workbench |
