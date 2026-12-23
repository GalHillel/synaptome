# Benchmarks

What was measured, how, and what it does not show. Every figure comes from a file or a command in this repository, or, where
it says so, in the source of version 1.0.0.

## Does an agent use the right capability without being asked?

Real agent program, real model, throwaway containers. The request is an ordinary one ("Write the release notes for version
1.4.0 from commits.txt") and names neither a skill nor Synaptome. Each fixture skill holds house rules that a model cannot
guess, so a rule in the finished file shows that the text was used, not only fetched. What happened is read from
Synaptome's records and from the files, never from what the model says.

<!-- autonomy:start -->
| Agent and model | Asked Synaptome | Loaded the right one | House rules followed | Loaded something when none was needed | Median tokens |
|---|---|---|---|---|---|
| [opencode 1.19.6](evidence/autonomy-opencode-1.json), opencode/big-pickle | 8 of 8 | 7 of 8 | 22 of 24 | 0 of 4 | 52k |
| the same, without Synaptome | 0 of 8 | 0 of 8 | 0 of 24 | 0 of 4 | 32k |
| [opencode 1.19.6](evidence/autonomy-opencode-2.json), opencode/deepseek-v4.1-flash-free | 8 of 8 | 7 of 8 | 20 of 24 | 0 of 4 | 62k |
| the same, without Synaptome | 0 of 8 | 0 of 8 | 0 of 24 | 0 of 4 | 34k |
<!-- autonomy:end -->

Both misses are the same task: for a database migration the router preferred a general PostgreSQL skill to the one with the
house rules. In one more session the right skill was loaded and one of its three rules was not followed. A trial with a
second agent, Kilo Code, was weaker: it asked Synaptome in one of two tasks that needed it, too few to say more.

**What it does not show.** The registry held 82 capabilities, and the skills that fit were written for the test. It is one run with each model
for each task. It says nothing about whether the rules made the work better in general, only that they were followed.

Repeat it: `npx tsx scripts/autonomy-lab/seed.ts <new home>`, then `node scripts/autonomy-lab/run.mjs --home <home> --model <provider/model>`.

## Does the agent at least see a fitting capability?

On a copy of a real registry of about a thousand skills, with tasks labelled in advance. "Router alone" is the first
choice of the local router. "In view" adds the near matches it lists when it is unsure, from which the agent's model
picks.

| Task set | Router alone, first choice fits | A fitting one is in view |
|---|---|---|
| Hard tasks | 8 of 16 | 13 of 16 |
| Sealed set | 4 of 16 | 9 of 16 |
| Validation set, run once | 6 of 16 | 8 of 16 |

So in a large, noisy registry a fitting skill is still missed about half the time. This was measured
for 1.0.0 on a private registry; the script and the tasks are in the source of that version.

## Speed

Routing takes 10 ms at 1,000 capabilities and 81 ms at 50,000 (95th percentile), on a laptop, without a network or a
model. All sizes: [PERFORMANCE.md](PERFORMANCE.md), `scripts/perf.ts`.

## Compatibility

[HOSTS.md](HOSTS.md) lists what each agent program was seen doing. `scripts/host-lab/run.mjs` repeats the checks.
