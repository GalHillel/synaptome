# Installing Synaptome

## Requirements

- **Node.js 24 or later.** Synaptome uses the SQLite engine built into Node (`node:sqlite`). Check with `node --version`.
  An older Node is refused with a message before anything runs.
- **Windows, macOS or Linux.** The automated checks of version 1.0.0 passed on all three. The terminal interface was tried by
  hand on Windows only (Windows Terminal, PowerShell and cmd).
- **GitHub access (recommended).** Discovery and evaluation read GitHub's API. Without credentials GitHub allows 60
  requests an hour, which one scan and an evaluation or two can use up; a scan stopped that way is reported as
  partial with the reset time. With the GitHub CLI signed in (`gh auth login`) or `GITHUB_TOKEN` set, the limit is
  5,000. The token is read when a request is made and never stored.
- About 4 MB for the program. The data folder grows with what you index (about 35 MB for 1,000 capabilities).

## Install

Synaptome is one npm package with no dependencies.

```
npm install -g synaptome
```

To install a build of your own instead, make a package file
from this repository (`npm run build`, then `npm pack` inside `dist/`):

```
npm install -g ./synaptome-<version>.tgz
```

Then set it up:

```
synaptome init
```

`init` checks the system, creates the data folder, lists the AI hosts it can see (it changes none of them), explains
what Synaptome will and will not do, runs the diagnostics and prints the next steps. Options:

- `--project <folder>`: connect that project's Claude Code to Synaptome (a prompt hook and observer hooks in the project's
  `.claude/settings.local.json`). Nothing outside that folder is written; global Claude Code settings are never changed.
  `--mcp` also adds an MCP server entry in the project's `.mcp.json` and a small bridge skill. `--no-hook` leaves the prompt
  hook out and adds those two in its place.
- `--inventory`: index and audit the skills already installed for the agents on this computer, read only.

Running `init` again is safe: it reports and verifies, and resets nothing.

## Where things are

| What | Where |
|---|---|
| Data (registry, history, snapshots, backups) | `%LOCALAPPDATA%\synaptome` on Windows, `~/.synaptome` elsewhere; or `SYNAPTOME_HOME` / `--home <dir>` |
| Program | the npm global folder (`npm prefix -g`) |
| Project connection | only in projects you connected: `.claude/settings.local.json`, `.synaptome-bridge.json`; with `--mcp` or `--no-hook` also `.mcp.json`, `.claude/skills/synaptome/` |
| Installed capabilities | sandbox copies inside the data folder; real host folders only after `install --real --yes` |

## Check and repair

```
synaptome doctor          # all checks; exit 1 when one fails
synaptome repair          # finds drift: missing records, deleted installs, damaged snapshots, broken project links
synaptome repair --fix    # applies the safe fixes; edited files and damaged data are reported, never overwritten
```

If program files were deleted, reinstall the package with the same command; the data folder is separate.

### Windows: Claude Code inside the Claude desktop app

The Claude desktop app for Windows is a packaged (MSIX) app. Windows gives the programs it starts their own copy of
whatever they write under `AppData`. This includes Claude Code in its Code tab, the hooks and the MCP servers that
Claude Code starts. With the default data folder (`%LOCALAPPDATA%\synaptome`), those programs and a normal terminal
then see two different databases. SQLite can pair one copy's main file with the other's write-ahead log and report the
database as malformed, although neither copy is damaged.

`synaptome doctor` warns when an app package keeps its own copy of the data folder (`Home seen the same everywhere`).
If you use Claude Code in the desktop app, keep the data folder outside `AppData` and connect projects with it:

```
synaptome --home "$env:USERPROFILE\.synaptome" init
synaptome --home "$env:USERPROFILE\.synaptome" bridge init <project>
```

Claude Code started from a normal terminal (`claude` installed with npm) is not affected.

The connection files that `bridge init` writes name this machine's launcher and data folder:
- `.claude/settings.local.json`
- `.synaptome-bridge.json`
- `.mcp.json` and `.claude/skills/synaptome/`, when you asked for them

Do not commit them. `synaptome.lock.json` is the file to commit; it carries no local paths.

## Claude Desktop

```
synaptome desktop bundle --out .        # writes synaptome-<version>.mcpb
```

Then in Claude Desktop: Settings, Extensions, install the file. Leave the data folder empty to use the default one.
Synaptome never edits Claude Desktop's configuration itself. Claude.ai (web) cannot reach a program on your computer.

## Upgrade

```
synaptome versions                        # this copy, database, npm, service, connected projects, older sessions
synaptome self-update check               # is a newer version published? (installs nothing; --channel beta)
synaptome self-update apply               # download, verify against the published integrity, then upgrade
synaptome self-update rollback            # back to the version before the last upgrade
synaptome repair --fix                    # renew what an earlier version wrote in connected projects and hosts
synaptome upgrade synaptome@<version>     # a specific version, or a package file
synaptome upgrade --status                # history (also: self-update history)
```

Claude Code sessions that were already open keep the version they started with until they are restarted;
`synaptome versions` lists them. Stop `synaptome service run` before applying an update. A copy run from a source
checkout is never updated this way (use git).

An upgrade does not touch your projects. Until `synaptome repair --fix` has run, a connected project or host keeps the
hooks, texts and pinned version that the earlier copy wrote. `synaptome versions` and `synaptome hosts status` name
them. The renewal keeps your choices, and a file whose Synaptome part you edited is left as it is and named.

Before upgrading, Synaptome keeps the running version as a package file in `<data>/versions/` and a copy of the
database in `<data>/backups/`. The new version must start and pass `doctor` on your data, or the previous version (and
database) is put back. A rollback keeps your current data when the database format did not change; when it did, the
earlier copy replaces it only if nothing was recorded after the upgrade, or when you ask with `--discard-newer-data`
(the current database is copied to backups first). An older version never opens a database written by a newer one.

## Uninstall

```
synaptome uninstall --everything               # lists what would be undone; changes nothing
synaptome uninstall --everything --yes         # rolls back every install, disconnects every project and host, removes the scheduled task
synaptome uninstall --everything --yes --delete-data    # and deletes the data folder
npm uninstall -g synaptome
```

Installs you edited after Synaptome installed them are kept (add `--force` to remove them; the edited files are copied
to the backups first). The data folder is deleted only with `--delete-data`, only when everything else was undone, and
only when it holds nothing that Synaptome did not put there.
