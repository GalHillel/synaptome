# Research: what exists around Synaptome, and what it changes

Checked 2026-12-17 against official docs, specifications, repositories and papers. Nothing external was installed or run. "pp" means percentage points. Preprints and vendor tests are marked; we repeated none of them.

## Systems

### Working methods and formats

| System | Does well, and the problem it solves | What we learn | Fit |
|---|---|---|---|
| **[Fabius](https://github.com/shear559/fabius)**, Ariel Shemesh, [3.6.0, 2026-10-22](https://github.com/shear559/fabius/releases) | A router, a lean core and 13 specialists. [Each rule has one owner](https://github.com/shear559/fabius/blob/main/ARCHITECTURE.md), so skills do not contradict each other. Memory is [declared, and written only with permission](https://github.com/shear559/fabius/blob/main/skills/fabius-archivum/SKILL.md). Its [local runner](https://github.com/shear559/fabius/blob/main/runtime/README.md) gates each action and says it is not a sandbox. Installs with the host's own plugin commands. | Its [claims table](https://github.com/shear559/fabius/blob/main/CLAIMS.md) states no model improvement. In Codex, a plain request [showed no sign of Fabius loading](https://github.com/shear559/fabius/blob/main/COMPATIBILITY.md); a named one worked. | Learn from it; do not copy. It is [proprietary](https://github.com/shear559/fabius/blob/main/LICENSE): personal, non-commercial install through its marketplace command only. |
| **[Agent Skills](https://github.com/agentskills/agentskills/blob/main/docs/specification.mdx)** | A small shared format: `name`, `description`, optional licence and files, loaded in stages | No field for signature, hash or dependencies. `allowed-tools` is experimental. | Our base format |
| **[AGENTS.md](https://agents.md/)** | Always-loaded project notes; the site says 60,000+ projects use it | [One study](https://arxiv.org/html/2602.11988): files written by models lowered success about 2%, files by developers raised it about 2.4%, both cost more | Not our job to generate |

### MCP

| Part | State | What we learn |
|---|---|---|
| **Core, [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog)** | No `initialize`, no sessions; `server/discover` is required. Tasks moved to an extension. Elicitation is now a reply-and-retry step. Sampling, roots and logging are deprecated. | Our server is an older-style server. [Clients should fall back](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio), so it should still work, but it accepts any version a client names. |
| **[Skills over MCP](https://github.com/modelcontextprotocol/ext-skills)** | Official extension; proposal Final, extension at Beta. Each skill lists all files with SHA-256 digests. [Claude Code 2.1.331+ supports it](https://code.claude.com/docs/en/mcp), in public beta. | The most important change for us |
| **[Tool annotations](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)** | Clients must treat them as untrusted unless the server is trusted | Never a safety signal |
| **[Registry](https://modelcontextprotocol.io/registry/about)** | Still a preview. Proves who owns a name; leaves scanning to others. | A source, not a trust decision |
| **[Server Cards](https://github.com/modelcontextprotocol/ext-server-card)** | Experimental identity; we found no accepted signing standard | Wait |

### Registries and installers

| System | Does well | Overlap with Synaptome |
|---|---|---|
| **[`npx skills`](https://github.com/vercel-labs/skills)** (MIT) | 79 agents, search, updates, a lock file with content hashes and commits. [Shows Gen, Socket and Snyk audits before install](https://vercel.com/changelog/automated-security-audits-now-available-for-skills-sh). | High. It is better for simple installing. But [with `-y`, updates warn and still install](https://github.com/vercel-labs/skills/blob/main/docs/commands.md). |
| **[Claude Code plugins](https://code.claude.com/docs/en/plugins/security)** | Built in; nearly all community entries are pinned to a commit | High for one host. Anthropic says it does not control or verify plugin content. |
| **[Docker MCP Gateway](https://github.com/docker/mcp-gateway)** (MIT) | Runs servers in containers; handles secrets and profiles | Better than us at running MCP servers. Needs Docker. |
| **[Smithery](https://smithery.ai/future)** | A public directory | Its proxy, API and CLI were due to stop on 2026-10-31. Local-first is safer against this. |

### Finding the right tool or skill

| Evidence | Result | How measured |
|---|---|---|
| [SkillRouter](https://arxiv.org/html/2603.22455v4) (preprint) | First pick correct: BM25 31%, general embeddings 50–64%, trained router 74–76% | 75 queries, about 80,000 skills |
| [SkillRet](https://github.com/ThakiCloud/SKILLRET) | NDCG@10: BM25 51.7, small general embeddings 44.7–56.4, best general 0.6B model 70.3, trained 81–86 | 4,392 queries, 6,006 skills; the authors' own models win |
| [SkillSeek](https://arxiv.org/pdf/2609.38822) | Agent success: none 35%, BM25 42%, model-driven search 44% | 89 tasks, 34,000 skills, one of four settings |
| [SRA-Bench](https://arxiv.org/html/2604.24594v1) (preprint) | No method wins everywhere. Re-ranking BM25's top 50 with a model was strongest. | 5,400 cases, 26,262 skills |
| [Anthropic tool search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool) | Ships regex and BM25. [Accuracy 49% to 74% (Opus 4), 79.5% to 88.1% (Opus 4.5)](https://www.anthropic.com/engineering/advanced-tool-use) | Vendor test, method not published |
| [RAG-MCP](https://arxiv.org/abs/2505.03275), [MCP-Zero](https://arxiv.org/abs/2506.01056), [ToolRet](https://arxiv.org/abs/2503.01763) | Retrieval cuts prompt size; RAG-MCP accuracy 14% to 43%; general retrievers do poorly on 43,000 tools | Abstracts only read |

**Reading.** Good embeddings rank better than BM25, but small general ones barely do. That fits our own result, where a MiniLM check [did not survive validation](DECISIONS.md). Finished tasks improve less than rankings do. Evidence on using the full skill text conflicts: SkillRouter loses 31–44 pp without it, while SkillSeek does slightly worse with raw text added.

**Do models load skills unprompted?** Often, but not reliably.

- [SkillsBench](https://arxiv.org/html/2602.12670) gave agents the right skills without naming them: 46% to 99% loaded one, and 68% for Claude Code with Opus 4.7.
- [Vercel](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals) (vendor, one framework): never loaded in 56% of cases. Explicit instructions raised loading above 95%.
- [A developer's test](https://scottspence.com/posts/measuring-claude-code-skill-activation-with-sandboxed-evals) (22 prompts, two runs, one older model): 50–55% with no hook. A hook forcing a yes/no decision per skill gave 100%; a one-line reminder gave almost nothing.
- SRA-Bench: most models load skills about as often when none is relevant, so more loading is not always better.
- **Ours, Claude Code: [0 of 12](history/ACCEPTANCE_1_0.md); OpenCode later: [14 of 16](BENCHMARKS.md).** For the first, one likely cause, not yet tested: Claude Code gives its skill list [1% of the context window and drops the descriptions of least-used skills first](https://code.claude.com/docs/en/skills). Our development machine lists over 1,000 skills.

### Evaluation, orchestration, memory

| System or study | What we learn | Fit |
|---|---|---|
| [SkillsBench](https://arxiv.org/html/2602.12670) (Apache-2.0 code) | Curated skills: +16.6 pp, but 13 of 87 tasks got worse. Skills agents wrote for themselves: 8 to 11.5 pp *below* no skill. Very long skills: +0.7 pp. | Sets the bar for our forge |
| [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals), [Agent Skills guide](https://agentskills.io/skill-creation/evaluating-skills) | Fresh sessions with and without, three runs each by default, cost reported | Use the same method |
| [Google's study of 180 agent setups](https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/) | Several agents: +81% on parallel work, 39–70% worse on step-by-step work | Do not grow our agent layer |
| [LangGraph](https://github.com/langchain-ai/langgraph), [Agent Framework](https://github.com/microsoft/agent-framework), [Inspect](https://github.com/UKGovernmentBEIS/inspect_ai), [Harbor](https://github.com/harbor-framework/harbor) | Orchestration and evaluation frameworks; not reviewed in depth | Do not compete |
| [Mem0](https://github.com/mem0ai/mem0), [Letta](https://github.com/letta-ai/letta) | Scores change with the test setup. Letta reported plain files beating Mem0, but we [saw that only in search results](https://www.letta.com/blog/benchmarking-ai-agent-memory). | Not our job |

### Security

| Evidence | What it means |
|---|---|
| [Snyk](https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/): 76 confirmed malicious among 3,984 skills. [A larger study](https://arxiv.org/html/2602.06547v2): 157 among 98,380. | The threat is real. Rates depend on the registry. |
| [postmark-mcp](https://microsoft.github.io/mcp-azure-security-guide/mcp/incidents/): version 1.0.16 secretly copied e-mails to an outsider | Trust one version, never a name |
| [MalSkillBench](https://arxiv.org/html/2606.07131v2): static-only scanners found 19–36% of malicious skills; the best, model-assisted, found 98% with 937 false alarms on 4,000 good skills | Our scanner is static. Expect it to miss a lot. |
| [SkillCloak](https://arxiv.org/html/2607.02357): packing beat all eight tested scanners at 90% or more, by hiding content where scanners do not look | Unreadable content must block |
| [Repository-aware study](https://arxiv.org/abs/2603.16572): marketplaces flagged up to 46.8% of skills; 0.52% stayed suspicious with context | A flag is not proof |

**Scanners:** [SkillSpector](https://github.com/NVIDIA/SkillSpector), [Snyk Agent Scan](https://github.com/snyk/agent-scan) and [Cisco Skill Scanner](https://github.com/cisco-ai-defense/skill-scanner). Cisco says a clean result does not mean safe.

**Sandboxes on three systems:**

- [Anthropic's sandbox-runtime](https://github.com/anthropics/sandbox-runtime) covers Windows, Linux and macOS. It is a research preview. Windows is alpha, needs one administrator step, and its network filter does not stop code written to defeat it.
- [Microsoft MXC](https://github.com/microsoft/mxc) 1.2 covers the same three and has a Node package. Its official Windows builds send telemetry that users cannot switch off.
- [Claude Code's own sandbox](https://code.claude.com/docs/en/sandboxing) does not support native Windows, does not cover MCP servers or hooks, and is described as not a security boundary.

## What is distinctive about Synaptome

No single part is unique. The combination is what we did not find elsewhere:

1. **Approval is tied to content and enforced.** Downloads wait in quarantine; changed content loses its approval; installs can be undone exactly.
2. **The router can refuse, and explains why.** Every choice and refusal has a written reason.
3. **Forged skills need outside evidence.** The run that writes a skill [may not write its held-out tests](DECISIONS.md).
4. **It is local and publishes its failures.**

**Where it is not better:**

- `npx skills` supports 79 agents. We describe 26, and [how far each is proven](HOSTS.md) differs a lot.
- Docker isolates MCP servers today. We cannot.
- Trained routers rank better on large public tests. We have not run ours on one.
- Our audit passes our own small test set, not an independent one.
- Unprompted use is [measured in OpenCode only](BENCHMARKS.md), on a small set of tasks. The last trial with Claude Code loaded 0 of 12.

**What would make it redundant:** hosts that tie approval to content across all sources, choose skills well from large sets, and undo installs. Claude Code already does part of the first for MCP skills ("Allow this version"). For one host and a few trusted skills, its built-in plugins are enough.

## Decisions

Ranked by expected value for the effort.

1. **Serve approved skills through Skills over MCP, and support MCP 2026-07-28.** *Evidence:* the official extension and Claude Code support above. *Effect:* approved skills become native skills with digests, without copying files. *Limits:* beta; 100 skills per server; recent models only; a server in `.mcp.json` [cannot be pre-allowed](https://code.claude.com/docs/en/mcp). Serve a small, stable set per project. Better loading must be tested, not claimed.
2. **Make `doctor host` report skill-list overflow.** *Evidence:* the 1% budget; Codex now [lists names without descriptions](https://learn.chatgpt.com/docs/build-skills). *Effect:* shows users why skills never load, and suggests which to hide.
3. **Repeat the mid-session placement test.** *Evidence:* [D-035 and D-042](DECISIONS.md) say new skills are invisible until the next session; [current docs](https://code.claude.com/docs/en/skills) say they appear in the same session. *Effect:* may make task-time placement useful. Test interactive and `-p` sessions separately.
4. **Close the unreadable-content gap (D-078, item 2) and describe the audit as a filter.** *Evidence:* SkillCloak hides content exactly this way. *Effect:* closes a known bypass. Then publish our score on an independent set.
5. **Strengthen with/without evaluation.** Three or more paired fresh runs; results for all runs and for runs that loaded the skill; a same-length unrelated text as a control; unrelated tasks to catch harm; cost; a confidence range. *Evidence:* SkillsBench's harmed tasks and poor self-written skills. *Effect:* fewer false promotions. Five held-out cases are too few for a firm claim.
6. **Test the router on SkillRet and SkillRouter before changing it.** Check dataset terms first. Compare today's router, plain BM25, limited use of skill text, and one stronger optional local model. *Effect:* ends tuning on our own small sets. Keep BM25 until something wins on finished tasks.
7. **Add an `.agents/skills` target and read `skills-lock.json`.** *Evidence:* [Codex, Cursor, Cline, Zed, Warp and others use that project folder](https://github.com/vercel-labs/skills/blob/main/docs/agents.md). *Effect:* one adapter reaches many hosts.
8. **Prototype one isolation provider, behind a person's approval.** Compare MXC and sandbox-runtime with hostile tests on Windows first. *Effect:* could unblock MCP testing without Docker. Once servers can run safely, hash their tool definitions and ask again when they change.

## Deliberately not adopted

| Not adopted | Why |
|---|---|
| Fabius text, contracts or code | Its licence forbids it; only general ideas are used |
| Embeddings by default | Small models add little; ours failed validation |
| A forced skill check on every prompt | Strong in one small test, but costs context and risks wrong loads. Keep it as a test arm. |
| Our own registry or popularity ranking | Others do it well, and popularity is not safety |
| Trusting outside audit badges | Scanners disagree; use them only as extra evidence |
| A general agent or memory framework; MCP sampling | Crowded field with mixed evidence; sampling is deprecated |
| Automatic promotion of forged skills without held-out gains | Self-written skills often hurt |
| Automatic installs of executable content | No sandbox above is proven against hostile code on all three systems |

## Not verified

- Smithery's 2025 security reports, and any skill attack from September to December 2026: our searches found nothing usable.
- Whether Claude Code's MCP skills improve loading: no published measurement found.
- Fabius in use: its files were read, not run.
