# Agent hosts

A *host* is the program that runs an AI agent: Claude Code, Codex, Gemini CLI, Cursor, OpenCode and so on. Synaptome is
not tied to any of them. Each host is one JSON file that says where it keeps things and in what shape; one engine reads
those files and does the rest.

```
synaptome hosts list                                 # what is on this machine, what is connected
synaptome hosts connect opencode --project .         # shows every change first, writes nothing without your yes
synaptome hosts check opencode --project .           # asks the host's own program what it loaded (no model, no login)
synaptome hosts disconnect opencode                  # removes what was written and you did not change
```

## What is proven

The table is computed from recorded checks in [`packages/hosts/evidence`](../packages/hosts/evidence). A test fails when
it differs from them.

<!-- matrix:start -->
| Host | MCP | Skills | Instructions | Prompt hook | Checked version |
|---|---|---|---|---|---|
| [Aider](https://aider.chat/docs) | – | – | experimental | – | – |
| [Amp](https://ampcode.com/manual) | experimental | experimental | experimental | – | 0.0.1797883240-geaeb9e |
| [Google Antigravity](https://antigravity.google/docs) | protocol compatible | experimental | experimental | – | – |
| [Claude Code](https://code.claude.com/docs) | native verified | experimental | experimental | experimental | 2.1.354 |
| [Cline](https://docs.cline.bot) | configuration verified (user scope) | native verified | experimental | – | 3.0.77 |
| [OpenAI Codex CLI](https://learn.chatgpt.com/docs) | native verified | native verified | native verified (project scope) | experimental | 0.179.0 |
| [GitHub Copilot CLI](https://docs.github.com/copilot/how-tos/copilot-cli) | configuration verified (user scope) | native verified | native verified (project scope) | – | 1.0.129 |
| [Crush](https://github.com/charmbracelet/crush) | protocol compatible | experimental | – | – | – |
| [Cursor](https://cursor.com/docs) | protocol compatible | experimental | experimental | – | – |
| [Devin (formerly Windsurf)](https://docs.devin.ai) | protocol compatible | experimental | experimental | experimental | – |
| [Factory Droid](https://docs.factory.com) | native verified | experimental | experimental | experimental | 1.38.1 |
| [Gemini CLI](https://geminicli.com/docs) | native verified | native verified | experimental | experimental | 0.74.1 |
| [Goose](https://goose-docs.ai) | configuration verified (user scope) | native verified | experimental | – | 1.64.0 |
| [Grok Build](https://docs.x.ai) | native verified | native verified | experimental | – | 1.0.116 |
| [Hermes Agent](https://hermes-agent.nousresearch.com/docs) | protocol compatible | experimental | experimental | – | – |
| [JetBrains Junie](https://junie.jetbrains.com/docs) | protocol compatible | experimental | experimental | – | – |
| [Kilo Code](https://kilo.ai/docs) | native verified | native verified | experimental | – | 7.10.0 |
| [Kimi Code](https://www.kimi.com/code/docs) | protocol compatible | experimental | – | – | – |
| [Kiro](https://kiro.dev/docs) | protocol compatible | experimental | experimental | experimental | – |
| [OpenClaw](https://docs.openclaw.ai) | native verified | native verified | experimental | – | 2026.12.17 |
| [OpenCode](https://opencode.ai/docs) | end-to-end verified | native verified | end-to-end verified | – | 1.19.6 |
| [Pi](https://pi.dev/docs) | native verified (user scope) | experimental | experimental | – | 1.11.0 |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs) | native verified | experimental | experimental | experimental | 0.30.9 |
| [GitHub Copilot in VS Code](https://code.visualstudio.com/docs/copilot) | protocol compatible | experimental | experimental | – | – |
| [Warp](https://docs.warp.dev/agents/cli) | – | experimental | experimental | – | – |
| [Zed](https://zed.dev/docs) | protocol compatible | experimental | experimental | – | – |
<!-- matrix:end -->

| Level | What has been seen |
|---|---|
| end-to-end verified | a model in the real host used it in an ordinary task |
| native verified | the real host program loaded it |
| configuration verified | the real host program read the settings; loading was not seen |
| contract tested | the files are written and removed exactly; no host program was involved |
| protocol compatible | the host's documents describe the open protocol Synaptome speaks; not run |
| experimental | written from the host's documents; not run |
| blocked | a check ran and could not finish, for example because the host needs an account |
| unsupported | the host documents no such mechanism, or it is discontinued |

Checks run in throwaway containers, without accounts. To repeat them: `node scripts/host-lab/run.mjs --record`. Hosts that
need a desktop, a licence or a login are therefore not above "protocol compatible".

**Project settings and trust.** Several hosts ignore a project's settings until you trust the folder in the host. That is
the host's protection, and Synaptome does not switch it off. If `hosts check` says the host does not see Synaptome, open
the folder in the host once and accept.

## What connecting writes

Depending on the host: an entry for the MCP server, one short skill or a marked block in the instructions file that tells
the agent when to ask Synaptome, and a prompt hook where the host has one.

- Every change is shown before it is written. For your account's settings (`--user`), a script must also pass back the
  fingerprint of the plan it was shown.
- Your comments, order and spacing stay, and disconnecting gives back every byte. A file in a form Synaptome cannot add to
  is left alone, and you get the lines to add by hand.
- Several hosts can share a file such as `AGENTS.md`; it goes when the last of them is disconnected.
- Something you changed afterwards is kept, reported and still listed by `hosts status`, not counted as a connection. What
  was there before Synaptome is never removed.
- The commands it writes run in a shell, so a data folder or program path with `$`, a backtick, a quote or `%NAME%` is
  refused before anything is written.
- A project folder that no longer exists is forgotten. If a connection record is damaged, connect again: entries that are
  still as Synaptome writes them are taken over.
- An interrupted connection is undone by `synaptome hosts repair`.
- After an upgrade, `synaptome repair --fix` writes the files of the new version for every connection.

## Add a host

`synaptome hosts template` prints a manifest to start from. Check it, then add it:

```
synaptome hosts template > my-host.json
synaptome hosts add my-host.json --check
synaptome hosts add my-host.json
```

Paths start with `{project}`, `{home}` or `{config}`. In the server entry, `$command`, `$args`, `$commandLine` and `$env`
are filled in. A manifest is data and cannot run anything. One you add yourself may write only inside its own folder and
the shared places (`AGENTS.md`, `.agents/skills`). A host you add starts as "experimental".

To propose it for everyone, put it in `packages/hosts/manifests`, run `node scripts/host-index.mjs` and
`npx tsx scripts/host-doc.ts`, and link the host's documentation in the pull request.
