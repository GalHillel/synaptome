# Evidence

Raw results behind the claims in this repository, without personal data. Each file says which versions, models and
settings produced it.

| File | What it is | How to repeat it |
|---|---|---|
| [autonomy-opencode-1.json](autonomy-opencode-1.json) | Real OpenCode sessions with a free model: twelve ordinary tasks with and without Synaptome | `scripts/autonomy-lab/run.mjs --model <provider/model>` |
| [autonomy-opencode-2.json](autonomy-opencode-2.json) | The same twelve tasks with a second free model | the same, with the other model |
| [performance-1.0.0.json](performance-1.0.0.json) | Speed at 1,000, 10,000 and 50,000 capabilities on one laptop | `scripts/perf.ts` |
| [host-messages.json](host-messages.json) | Rounds of about 200 messages in real agents, against a simulated model | `scripts/host-lab/messages.mjs <agent> --record` |
| `packages/hosts/evidence/*.json` | What real host programs loaded, in containers without accounts | `scripts/host-lab/run.mjs --record` |

**How to read the autonomy run.** The skills are fixtures with house rules that a model cannot guess, so a rule in the
finished file shows use, not only loading. It measures delivery and use. It does not measure how well
routing picks among many unknown skills, and it is one run per task and model, with two models. For the tasks a capability fits, the
median session with Synaptome used about 1.6 times as many tokens (52,000 against 32,000): the server, the routing step and
the skill are read on top of the task. Numbers in context: [docs/BENCHMARKS.md](../BENCHMARKS.md).
