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
| [Google Antigravity](https://antigravity.google/docs) | contract tested | contract tested | experimental | contract tested | documentation of 2026-12-24 |
| [Claude Code](https://code.claude.com/docs) | native verified | experimental | experimental | experimental | 2.1.354 |
| [Cline](https://docs.cline.bot) | configuration verified (user scope) | native verified | experimental | experimental | 3.0.77 |
| [OpenAI Codex CLI](https://learn.chatgpt.com/docs) | native verified | native verified | native verified (project scope) | experimental | 0.179.0 |
| [GitHub Copilot CLI](https://docs.github.com/copilot/how-tos/copilot-cli) | configuration verified (user scope) | native verified | native verified (project scope) | – | 1.0.129 |
| [Crush](https://github.com/charmbracelet/crush) | protocol compatible | experimental | – | – | – |
| [Cursor](https://cursor.com/docs) | protocol compatible | experimental | experimental | experimental | – |
| [Devin (formerly Windsurf)](https://docs.devin.ai) | protocol compatible | experimental | experimental | experimental | – |
| [Factory Droid](https://docs.factory.com) | native verified | experimental | experimental | experimental | 1.38.1 |
| [Gemini CLI](https://geminicli.com/docs) | native verified | native verified | experimental | experimental | 0.74.1 |
| [Goose](https://goose-docs.ai) | configuration verified (user scope) | native verified | experimental | – | 1.64.0 |
| [Grok Build](https://docs.x.ai) | native verified | native verified | experimental | – | 1.0.116 |
| [Hermes Agent](https://hermes-agent.nousresearch.com/docs) | protocol compatible | experimental | experimental | – | – |
| [JetBrains Junie](https://junie.jetbrains.com/docs) | protocol compatible | experimental | experimental | – | – |
| [Kilo Code](https://kilo.ai/docs) | native verified | native verified | experimental | experimental | 7.10.0 |
| [Kimi Code](https://www.kimi.com/code/docs) | protocol compatible | experimental | – | experimental | – |
| [Kiro](https://kiro.dev/docs) | protocol compatible | experimental | experimental | experimental | – |
| [OpenClaw](https://docs.openclaw.ai) | native verified | native verified | experimental | – | 2026.12.17 |
| [OpenCode](https://opencode.ai/docs) | end-to-end verified | native verified | end-to-end verified | experimental | 1.19.6 |
| [Pi](https://pi.dev/docs) | native verified (user scope) | experimental | experimental | experimental | 1.11.0 |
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

## Which messages reach Synaptome

One round sends about 200 messages to a real agent in a container without a network, against a simulated model: new and
resumed sessions, simple messages, a locked database, a missing program, helpers and a compacted session. A message passes
when the model got it with the right context and the agent showed the line of Synaptome. In an agent that shows no line, only
the context is checked. A round proves this for one version of one agent, and nothing about other versions.

When Synaptome fails, the agent goes on without it. Where the agent has a place for a line, it says that Synaptome did not run
and why.

<!-- asked:start -->
| Host | When Synaptome is asked | Shows a line | Messages that passed | Limits |
|---|---|---|---|---|
| Aider | instructions only | no | – | no hooks |
| Amp | when the model decides to, by MCP and instructions | no | – | It needs an account, so no plugin was written or tried. |
| Google Antigravity | every message, by a hook or plugin | no | not tried; written from the documentation | It has no place for a line from a hook. |
| Claude Code | every message, by a hook or plugin | yes | not tried; written from the documentation | Never started in a check. |
| Cline | every message, by a hook or plugin | no | 192 of 208 (3.0.77) | It has no place for a line from a plugin; the agent itself is told when Synaptome did not run. It leaves out a plugin that does not start in 8 seconds. |
| OpenAI Codex CLI | every message, by a hook or plugin | yes | 208 of 208 (0.180.0) | It runs a hook only after you accept it once in /hooks. The line appears in the terminal interface. |
| GitHub Copilot CLI | when the model decides to, by MCP and instructions | no | – | the output of its prompt hook is dropped, so nothing can be added to a prompt; the instruction block is used instead |
| Crush | when the model decides to, by MCP and instructions | no | – | no prompt event confirmed |
| Cursor | when the model decides to, by MCP and instructions | no | not tried; written from the documentation | The hook is added only with `--hook`: it was written from the documentation and never tried inside Cursor. The text comes after the first tool, so a request that is answered without a tool gets nothing. |
| Devin (formerly Windsurf) | every message, by a hook or plugin | no | not tried; written from the documentation | It shows no line. |
| Factory Droid | every message, by a hook or plugin | yes | not tried; written from the documentation | It needs an account, so it was not tried. |
| Gemini CLI | every message, by a hook or plugin | yes | 204 of 208 (0.74.1) |  |
| Goose | when the model decides to, by MCP and instructions | no | – | its prompt hook is for observation; its output is logged, not added to the prompt |
| Grok Build | when the model decides to, by MCP and instructions | no | – | its prompt hook can only block a prompt, and no hook is documented to give text to the model; the instruction block is used instead |
| Hermes Agent | when the model decides to, by MCP and instructions | no | – | its shell hooks use another contract and need an approval of their own |
| JetBrains Junie | when the model decides to, by MCP and instructions | no | – | project hooks are ignored by default and the output format was not confirmed |
| Kilo Code | every message, by a hook or plugin | yes | 208 of 208 (7.11.3) |  |
| Kimi Code | every message, by a hook or plugin | yes | 203 of 208 (2.11.0) | The line is in the footer. Kimi Code drops it when its command takes more than 0.3 seconds, and the line before stays. |
| Kiro | every message, by a hook or plugin | no | not tried; written from the documentation | It shows no line. |
| OpenClaw | when the model decides to, by MCP and instructions | no | – | A plugin can add context to a message that starts a turn, but a message sent while a turn runs reaches no prompt hook, and a plugin has no place for a line in its terminal interface (2026.12.19). No plugin was written. |
| OpenCode | every message, by a hook or plugin | yes | 208 of 208 (1.19.6), 208 of 208 (2.6.7) |  |
| Pi | every message, by a hook or plugin | yes | 235 of 235 (1.11.0) | It has no helpers. |
| Qwen Code | every message, by a hook or plugin | yes | 204 of 208 (0.31.0) | The line is in the footer, and only when Synaptome is connected for the whole account. |
| GitHub Copilot in VS Code | when the model decides to, by MCP and instructions | no | – | same contract as Copilot CLI: nothing can be added to a prompt |
| Warp | instructions only | no | – | not confirmed |
| Zed | when the model decides to, by MCP and instructions | no | – | none documented |
<!-- asked:end -->

### Agents without a hook

An agent that has no hook asks Synaptome only when its model decides to. `synaptome run <agent> "<request>"` asks before the
agent starts: it shows the line of Synaptome in the terminal and starts the agent with the request and the skill that fits it.
When Synaptome fails, the line says why and the agent starts with the request alone. This covers the first message of a
session, not the later ones. `--dry-run` shows what the agent would get and starts nothing.

The commands were written from the documentation of each agent. They were tried with a stand-in program, not with the agents.

<!-- started:start -->
| Agent | What `synaptome run` starts | After the answer | Source |
|---|---|---|---|
| Aider | `aider --message <request>` | ends | [documentation](https://aider.chat/docs/scripting.html) |
| Amp | `amp -x <request>` | ends | [documentation](https://ampcode.com/docs/cli/execute-mode) |
| GitHub Copilot CLI | `copilot -i <request>` | stays open | [documentation](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) |
| Crush | `crush run <request>` | ends | [documentation](https://github.com/charmbracelet/crush) |
| Goose | `goose run -s -t <request>` | stays open | [documentation](https://goose-docs.ai/docs/guides/goose-cli-commands) |
| Grok Build | `grok -p <request>` | ends | [documentation](https://docs.x.ai/build/cli/headless-scripting) |
| Hermes Agent | `hermes chat --query <request>` | stays open | [documentation](https://hermes-agent.nousresearch.com/docs/reference/cli-commands) |
| JetBrains Junie | `junie --prompt <request>` | stays open | [documentation](https://junie.jetbrains.com/docs/junie-cli.html) |
<!-- started:end -->

Every full round that was run, also the ones that failed. The first two used an earlier, less strict check. The numbers are in
[`evidence/host-messages.json`](evidence/host-messages.json). To repeat one: `node scripts/host-lab/messages.mjs <agent>`.

<!-- rounds:start -->
| Agent | Date | Build | Passed | What did not pass |
|---|---|---|---|---|
| opencode 1.19.6 | 2026-12-24 | 5ca296e with changes | 208 of 208 |  |
| opencode2 2.6.7 | 2026-12-24 | 5ca296e with changes | 200 of 208 | 8: the agent ended with an error after a compaction. Cause: not known. |
| codex 0.180.0 | 2026-12-24 | 5ca296e with changes | 204 of 208 | 4: the line was not found on the screen after a very long message. Cause: the lab, not the agent or Synaptome: it did not read a message that the screen folds. |
| opencode 1.19.6 | 2026-12-24 | 5ca296e with changes | 208 of 208 |  |
| opencode2 2.6.7 | 2026-12-24 | 5ca296e with changes | 208 of 208 |  |
| kilo-code 7.11.3 | 2026-12-24 | 5ca296e with changes | 190 of 208 | 18: the lab stopped the agent before it answered. Cause: the lab, not the agent or Synaptome: its time limit was too short for this agent on a busy computer. |
| codex 0.180.0 | 2026-12-24 | c59347c | 208 of 208 |  |
| qwen-code 0.31.0 | 2026-12-24 | c59347c | 204 of 208 | 4: the line was not found on the screen after a very long message. Cause: the lab, not the agent or Synaptome: it did not read a message that the screen folds. Later, this kind alone passed 8 of 8. |
| kilo-code 7.11.3 | 2026-12-24 | c59347c | 208 of 208 |  |
| pi 1.11.0 | 2026-12-24 | c59347c with changes | 188 of 188 |  |
| cline 3.0.77 | 2026-12-24 | c59347c with changes | 161 of 208 | 46: the plugin did not run in one of the four sessions. Cause: the agent: it leaves out a plugin that does not start in 8 seconds, on a busy computer. 1: the context was missing. Cause: not known. |
| kimi-code 2.11.0 | 2026-12-24 | c59347c with changes | 203 of 208 | 4: the lab saw no compaction. Cause: the lab, not the agent or Synaptome: it looked before the answer was complete. Later, this kind alone passed 8 of 8. 1: the line was not shown. Cause: the agent: it drops a footer command that takes more than 0.3 seconds. |
| pi 1.11.0 | 2026-12-24 | c59347c with changes | 235 of 235 |  |
| cline 3.0.77 | 2026-12-24 | 93e10eb with changes | 192 of 208 | 6: the context was missing. Cause: the agent, seen on the screen for one of them: it waits 3 seconds for a plugin, on a busy computer; for the others not known. 8: a helper got no context. Cause: not known. 2: no compaction was seen. Cause: not known. |
| gemini-cli 0.74.1 | 2026-12-24 | 93e10eb with changes | 204 of 208 | 4: no compaction was seen. Cause: not known. Later, this kind alone passed 8 of 8. |
<!-- rounds:end -->

## What connecting writes

A host whose hook sees every message gets the hook and nothing else. The hook adds what a request needs, so an MCP server or a
skill would only take room in every turn. `--mcp` and `--skill` add them. Other hosts get an entry for the MCP server, and one
short skill or a marked block in the instructions file that tells the agent when to ask Synaptome. A host with a plugin format
gets all of it as one plugin folder. A connection that an earlier version wrote keeps its parts when it is renewed.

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
- Hooks start `launch.mjs` in the Synaptome home folder, so a hook you trusted in the agent stays the same after an update.
- After an upgrade, `synaptome repair --fix` writes the files of the new version for every connection.

### Claude Code: skills by name only

Off by default. In a project that is connected with its hook:

```bash
synaptome hosts names-only claude-code on
synaptome hosts names-only claude-code off
```

`on` writes `"skillListingBudgetFraction": 0.0001` and one `SessionStart` hook into the project's `.claude/settings.local.json`. By the
documentation of Claude Code every name then stays in the list and the descriptions go. Your personal settings are not changed. `off` takes
both out, and the file is byte for byte what it was; what you changed in between stays. A value of your own is never replaced.

The descriptions are listed again, and stay so until you run `on` again, when:

- the hook cannot answer: the data is missing, damaged, held or from another version, or the message cannot be read;
- the program of Synaptome is gone or does not start;
- a session starts without `node` or without the folder of Synaptome.

Not covered: `disableAllHooks` that is set later, and a hook that Claude Code stops because it takes too long. Run `off` then.

Everything here is calculated, not measured, and Claude Code was never started for it. With 200 skills and a window of 1M tokens a turn is about
9,100 tokens shorter. The price is choice: of 350 development requests that need a skill, the right one would be neither suggested by Synaptome
nor described in the list in up to 25.7%, against 6.8% today. That is more than the 5 points that were allowed before the calculation, so the
option stays off (D-179). With a window of 200K most descriptions are missing already: up to 25.7% against 22.8%, and about 1,100 tokens a turn.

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
