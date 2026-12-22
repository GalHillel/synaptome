# Synaptome 0.2.1 — release notes (safety release, pre-release)

**If you use 0.2.0, upgrade.** In 0.2.0, `synaptome bridge remove`, `synaptome repair --fix` and
`synaptome uninstall --everything` can delete a project's whole `.mcp.json`, including MCP servers you added after
connecting, and the whole bridge skill folder, including files you added or edited there. 0.2.1 removes only what
Synaptome wrote and can still prove unchanged, and reports everything it kept. Until you upgrade, do not run those
three commands on a connected project where you changed `.mcp.json` or `.claude/skills/`, or back those up first.

Full list of changes: [`CHANGELOG.md`](../../CHANGELOG.md).

## Fixed

- **Disconnecting never deletes your data.** Every file and entry Synaptome writes into a project is recorded with a
  hash; removal touches only what still matches; a file is deleted only when nothing but Synaptome's own unchanged
  content remains. Connecting and disconnecting are transactions: a failure restores every file.
- **The prompt hook cannot block Claude Code.** It always exits 0, never migrates or creates a home, and passes the
  prompt through when the home is locked or from another version.
- **Cancel means stopped.** Cancelling or timing out a model or agent step stops its whole process tree; retries
  never overlap; late results are discarded.
- **Budgets hold under parallel steps.** Each billable call reserves its worst case first; a call that does not fit
  is refused before it starts.
- **Concurrent installs are serialised safely**, also after a crashed installer left its lock behind.
- **Truthful source status.** Sources that were never scanned say so; `synaptome scan` covers every enabled permitted
  source and reads several pages.

## New, all opt-in

- `synaptome bridge status`, `synaptome bridge update`, `synaptome bridge adopt` (records from 0.2.0 are recognised).
- `synaptome doctor host` — a read-only map of the hooks, MCP servers, plugins, skills and status line that act on a
  project, with findings. It never edits.
- `synaptome sessions` — what happened in observed Claude Code sessions: prompts routed, capabilities offered and
  actually loaded.
- A Claude Code status line (`synaptome bridge init --status-line`), wrapping any existing one and restored exactly on
  disconnect.
- Project skills (`synaptome bridge init --materialize`), inline core guidance (`synaptome bridge init --inline`) and an
  optional local meaning check (`synaptome semantic enable`).

## Beta: automatic capability use

Synaptome routes tasks well enough to show the right capability first more often than 0.2.0 (3 → 6 of 16 unseen
tasks), but in measured real sessions Claude Code did not load a routed capability on its own (0 of 12 through the MCP
offer and project skills). Inline guidance reaches the model; its measured effect on outcomes is small. Treat automatic
use as beta. Routing on request (`synaptome route "…"`) and explicit installs are unaffected.

## Upgrading

```
npm install -g synaptome@0.2.1
synaptome doctor
synaptome bridge update <project>
```

`synaptome bridge update` adopts a 0.2.0 bridge into the new ownership record without removing anything. Restart
running Claude Code sessions afterwards. The database migrates forward on first use, with a backup taken first.
