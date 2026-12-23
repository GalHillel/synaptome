# Routing and what a host receives

## How a task is routed

The router is `lexical-graph-v2` in `packages/router/src/v2.ts`. It uses no model.

1. **Language.** `packages/language` reads the request as English words. Words it could not read are listed in the decision.
2. **Intent.** Trivial and administrative requests, questions about the session and short lookups select nothing.
3. **Search.** Full-text search (FTS5, BM25) over name, description, tags and text, among what may be used. For a request
   over 120 words the 24 most telling words are used.
4. **Subject.** A capability counts only if the task names what it is about: a word of its name or tags, or two words of one
   of its trigger phrases.
5. **Refusals.** Each has a reason: made for a language, vendor or framework the task does not name; a `never:` condition
   that matches; a `requires:` condition that is not met; its own text excludes such a task.
6. **Confidence.** Rare words weigh more. Below 0.55 nothing is selected. One matching word is not enough, except when it
   names the technology or the domain itself. Capabilities that failed when they were used lose confidence.
7. **Selection.** At most four, each covering a different part of the work.

`synaptome route "<task>" --explain` prints the decision with its reasons, and `synaptome decisions` lists all of them. When
nothing was selected, or the router is unsure, near matches are added and marked as not verified.

**Optional check by meaning.** `synaptome semantic enable` adds a small local model that removes selections which match only
by words. It is off by default and is a separate installation.

## Known weaknesses

- The router works on words. A task that describes its subject without naming it is often missed.
- In a registry of about a thousand skills a fitting skill is missed about half the time. Figures:
  [BENCHMARKS.md](BENCHMARKS.md).
- Hebrew comes from a word list that ships with the program. Other languages need a table that this version does not
  install yet.

## What a host receives

| Way | What it does | Who decides |
|---|---|---|
| Prompt hook, `synaptome hook user-prompt` | routes a prompt and adds a short summary of what fits, at most 800 tokens; adds nothing when nothing fits | the host, on every prompt |
| MCP server, `synaptome mcp` | `route_task`, `get_capability`, `search_capabilities`, `record_outcome` | the model |
| Skill or instructions file | tells the model when to ask | the model |

The full text of a capability is sent only when it is asked for by `get_capability` or `synaptome activate`. Each delivery
is recorded with the decision, the host and its size. The text starts with a note that it is reference material and that
the user's instructions come first.

Which hosts have a prompt hook, and what was seen in each, is in [HOSTS.md](HOSTS.md).

## Claude Code in one project

`synaptome bridge init <project>` writes the server entry in `.mcp.json`, one skill, and hooks in
`.claude/settings.local.json`. `--no-hook` leaves the hooks out and `--no-observe` only those that record events. The
account's own settings are not touched. `synaptome bridge remove <project>` takes out what was added and keeps the rest. A
settings file that cannot be read is left as it is.

`synaptome bridge verify <project>` starts one real Claude Code session, which uses your account. It reports `VERIFIED` when
the hook offered a capability and the model loaded it, `ROUTED-NOT-LOADED`, `ROUTED-NOTHING-OFFERED`, `NOT-TRIGGERED`, or
`BLOCKED` with the error of the host. No test of this project runs it.
