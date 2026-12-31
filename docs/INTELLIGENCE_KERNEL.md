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

**Ranking by meaning.** A small multilingual encoder comes with the package (D-097, D-098). A background process of this
home holds it and compares the task with the description and the text of every approved skill. A skill that was selected by
words stays selected only when it is also the closest by meaning. Up to ten close skills are named as not verified, and the
agent decides. The process keeps the skills in memory and reads them again when one has changed (D-115). The hook waits for
it 120 ms, and one more for every 50 skills. Without an answer in time the words decide alone. `routing.meaning.enabled`, `routing.meaning.waitMs` and
`routing.meaning.idleMinutes` control it.

## Known weaknesses

- A selection still needs words. A task that describes its subject without naming it gets close skills as names only: on
  200 real requests the right skill was given with its text 55 times and delivered, given or named, 160 times (measured, on
  the set used for tuning).
- No encoder that fits the package finds the right skill among the first three for 90 of 100 requests in every language. The
  one that ships reaches 69 on average over 52 languages, 87 in English, 67 in Hebrew and 28 in Khmer, the lowest
  (measured on a development set).
- More skills make it harder. For the 200 requests above, the right skill is among the first three 148 times and among the
  first ten 179 times with 200 skills, and 121 and 161 times with 1,005 real public skills (measured, same set). Other
  figures: [BENCHMARKS.md](BENCHMARKS.md).
- Words are matched in English and Hebrew only. A request in another language is understood by the encoder alone (D-126):
  while the background process is not ready or is turned off, it finds a skill only through words it shares with it.

## What a host receives

| Way | What it does | Who decides |
|---|---|---|
| Prompt hook, `synaptome hook user-prompt` | routes a prompt and adds a short summary of what fits, at most 800 tokens; adds nothing when nothing fits | the host, on every prompt |
| Short list, `synaptome hook skill-list` | OpenCode and Kilo Code put the description of every installed skill into every request. The plugin replaces them by the names of the closest skills (D-127), or by the names of all that Synaptome knows while the ranking process is not ready (D-174); `routing.hook.shortSkillList` turns it off | the plugin, once for a session |
| Skills by name only in Claude Code | off, and its bar failed (D-179). `synaptome hosts names-only claude-code on` makes Claude Code list the skills of one project without descriptions. They are listed again when Synaptome does not run | one value and one guard in the settings of the project |
| Short tool texts | OpenCode and Kilo Code send the description of every tool with every request. The plugin keeps the first sentence, the rules, limits, defaults, labels and warnings (D-128); `SYNAPTOME_TOOL_TEXT=whole` turns it off | the plugin, on every request |
| Helper tools that nothing uses | off until it is measured (D-177). With `SYNAPTOME_TOOLS=used` the OpenCode plugin leaves out `task` and `todowrite` when none of the last twenty sessions used them. A tool that the person has a rule for stays, and `task` stays where the person has agents or commands of their own | the plugin, when the agent starts |
| One process for all messages | off until it was seen working inside the agent (D-181). With `SYNAPTOME_PLUGIN_STAYS=on` the plugin of OpenCode and Kilo Code starts one process with the agent and asks it, instead of starting one for each message. The answers are the same; without an answer the message goes to a new process | the plugin, on every message |
| The agent's own instructions | off until it is measured (D-135). With `SYNAPTOME_INSTRUCTIONS=short` the OpenCode plugin leaves out sentences about character and style, and touches nothing that the user or the project wrote | the plugin, on every request |
| Searches that cannot find anything | off until it is measured (D-145). With `SYNAPTOME_SEARCH=mended` the OpenCode plugin asks for the files of a folder when only its name was given, for a path in a form that finds it, and for the plain text when a pattern is broken. A pattern that works is never changed | the plugin, before a search |
| A rule for new things | off until it is measured (D-151). With `code.lean` a request that asks for something new gets seven lines once: read first, use what the project has, add nothing that nobody asked for | the prompt hook, once in a session |
| Shell command, `synaptome activate` | prints an approved skill; the hook names the command where it offers one | the model |
| MCP server, `synaptome mcp` | `route_task`, `get_capability`, `search_capabilities`, `record_outcome` | the model |
| Skill or instructions file | tells the model when to ask | the model |

In Claude Code, the hook also notes how checks ended. After a shell command that ran tests, a type check, a linter or a build,
it keeps the kind of check and whether it passed, and never the command or its output. From these it sets the outcome of the
last routed request: `success` when the last result of every kind passed, `failed` when the last check failed, otherwise
`partial`. When a pipe or another command could have changed the exit code, nothing is noted. The model is not asked to report.

When one approved skill is much closer in meaning to the request than every other, the hook adds the parts of it that are closest
to the request, within the same limit. When it is less clear, the hook adds only names, and the model chooses. A small step, such as
correcting a word or asking for a version number, gets nothing (D-114).

The full text of a capability is sent only when it is asked for by `get_capability` or `synaptome activate`. Each delivery
is recorded with the decision, the host and its size. Some agents run shell commands in a sandbox that cannot write the data
folder. There `synaptome activate` still prints the skill, and says that the delivery was not recorded. The text starts with a note that it is reference material and that
the user's instructions come first.

In Claude Code, Codex, Droid, Gemini CLI, Kilo Code, Kimi Code, OpenCode, Pi and Qwen Code the person also sees one line for
every message: the chosen skill, that none is needed, or that Synaptome did not run and why (D-101, D-104, D-105, D-107, D-108). A helper that one of
these agents starts gets the context of its own task (D-106). The hook does not give that line to the model. Cline has no place
for a line: there the agent is told when Synaptome did not run, and nothing is shown.

Which hosts have a prompt hook, and what was seen in each, is in [HOSTS.md](HOSTS.md).

## Claude Code in one project

`synaptome bridge init <project>` writes hooks in `.claude/settings.local.json`. `--mcp` adds the server entry in `.mcp.json`
and one skill. `--no-hook` leaves the prompt hook out and adds those two, and `--no-observe` leaves out the hooks that record events. The
account's own settings are not touched. `synaptome bridge remove <project>` takes out what was added and keeps the rest. A
settings file that cannot be read is left as it is.

`synaptome bridge verify <project>` starts one real Claude Code session, which uses your account. It reports `VERIFIED` when
the hook offered a capability and the model loaded it, `ROUTED-NOT-LOADED`, `ROUTED-NOTHING-OFFERED`, `NOT-TRIGGERED`, or
`BLOCKED` with the error of the host. No test of this project runs it.
