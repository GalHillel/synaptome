# Discovery engine

## Contract

A source implements `DiscoveryConnector` (`packages/core/src/schema.ts`):

| Method | Purpose |
|---|---|
| `health()` | reachability, authentication state, rate-limit state |
| `search({ mode, query, limit, cursor })` | returns normalized `CandidateDraft`s, a cursor for the next scan, rate state and notes |
| `fetchPackage(candidate)` | returns the files of one unit, what was skipped and why, licence evidence, provenance |
| `checkUpdate(candidate)` | optional; whether the unit changed upstream |

The scan engine (`packages/discovery`) knows only this contract. `discovery.test.ts` proves it by defining a
connector inside the test and scanning with it.

## Scan modes

- **Broad**: walks a source's own strategy. The GitHub connector rotates through a query list three entries per
  scan (cursor `broadIndex`), so the whole list is covered across runs within the 30-searches-per-minute budget.
  The MCP registry connector walks the registry page by page with its stored cursor.
- **Incremental**: only what changed since the last scan (`pushed:>` on GitHub, `updated_since` on the registry).
- **Need-driven**: a query from the user or from a routing gap (`synaptome route … --discover`).
- **Repository**: `synaptome scan --repo owner/name` expands one repository.

## What a candidate is

Not a URL. A row in `candidates` with: source and external id, kind, name, description, location, pinned commit,
per-unit content version (git tree sha), publisher, licence and its evidence, popularity signals, topics, rank with
reasons, recommended next action, duplicate and overlap flags, first and last seen, the scan that found it.

The GitHub connector turns one repository into several candidates by reading its tree:
`**/SKILL.md` (skill), `agents/*.md` (agent), `.claude-plugin/plugin.json` (plugin), `commands/*.md` (prompt),
`workflows/*.{md,yml}` (workflow), `hooks/hooks.json` (hook), root `server.json` (MCP server).

## Ranking

`rankDraft` produces a 0–100 triage order with its reasons stored on the candidate: official publisher, licence on
the allow list, popularity (log-scaled and labelled weak evidence), freshness, description substance, query match,
user category preferences, deny list. It is explicitly not a quality score; quality is assigned only after audit.
Rank ≥ 50 with no duplicate or licence concern queues the candidate for evaluation.

## Duplicates and overlap

- Same repository and path reported by two sources: `duplicate_of`, rank reduced, action `skip-duplicate`.
- Same content hash after download: not registered twice.
- Same text after whitespace/case normalisation, or similar name and description (Jaccard ≥ 0.5): listed under
  `overlap`. Nothing is ever merged automatically.

## Updates

A rescan that sees a different tree sha for an already audited candidate sets `update_available` and stores the
new ref beside the pinned one. The audited data is not overwritten. See `INSTALLATION_POLICIES.md`.

## Sources

| Source | Status | Notes |
|---|---|---|
| GitHub | VERIFIED live | Token read from `gh auth token` or `GITHUB_TOKEN` at call time, never stored. ETag cache under `<home>/cache/github`. Stops at the search floor and keeps partial results. |
| Official MCP registry | VERIFIED live | `registry.modelcontextprotocol.io/v0.1/servers`, latest versions. `scan -m full` walks the whole registry (65,072 active servers on 2026-11-17, 178 s); deprecated and deleted entries are tracked, never added unseen. Metadata only: the implementation is not fetched, which every candidate records. |
| Skills already on this computer | VERIFIED live | Read-only. Personal skills and skills of installed plugins of Claude Code, and the user skill folders of the other agents. Indexed, never queued for acquisition. |
| Official skill repositories, curated lists | VERIFIED live | Repositories walked through the GitHub source; from curated lists only the repository links are read. |
| Claude Code marketplaces (Anthropic: claude-plugins-official, claude-code, skills) | VERIFIED live | `.claude-plugin/marketplace.json` at the head commit through the GitHub API (317 plugins on 2026-11-17). A plugin is identified by where its content lives, so one listed twice or under two names is one candidate; versions are the pinned commits. Command-installed entries are never fetched. |
| Docker MCP catalog | VERIFIED live | github.com/docker/mcp-registry (MIT) through the GitHub API: 327 server.yaml files on 2026-11-17, only changed files re-read. Images and remote endpoints recorded, never pulled or called. |
| Collective Brain | VERIFIED live | collectivebrain.de/skills.json (CC BY-SA 4.0; attribution kept): 100 curated skills on 2026-11-17, one conditional request per scan. Install commands are recorded, never run. |
| npm | VERIFIED live | Registry search by keyword; packages without an MCP or skill entry point are signals, not capabilities. |
| skills.sh | VERIFIED live (sitemap only) | `robots.txt` allows `/` and names the sitemap; `/api/`, `/search`, `/internal/` stay unused. The sitemap index and the skill sitemaps (3 requests, 20,000 listings on 2026-11-17) become metadata-only candidates pointing at their GitHub repositories; content is read from GitHub at a pinned commit when a candidate is evaluated. Incremental scans compare with the previous listing and mark removed listings. |
| PyPI | VERIFIED live (RSS only) | `rss/packages.xml` and `rss/updates.xml` only (robots.txt allows `/rss/`; the JSON API and search are never used). MCP servers among new and updated projects; author e-mails never stored. |
| GitLab | BLOCKED by policy | `robots.txt` disallows `/api/v*` for all user agents. |
| crates.io | VERIFIED live (connector document) | Rust crates with the keyword mcp-server through the documented API at 1 request/second (77 on 2026-11-17). |
| mcpservers.org | VERIFIED live (connector document, reference) | Sitemap only: 13,114 listed servers (owner and name), resolved by source discovery later. |
| Glama, Smithery, PulseMCP | AUTH_REQUIRED | Registered and never contacted until the owner supplies keys (Glama also requires visible attribution). |
| Agensi.io, cursor.directory | BLOCKED | Agensi.io: robots.txt disallows skill pages, downloads and the API, and its skills are sold. cursor.directory: answers 429 to automated clients. |

New simple sources are added as **connector documents** (JSON, no code): `synaptome source docs` lists them and `synaptome source check-doc <file>` checks one (D-050).

## Scheduling

`synaptome schedule` prints the task Synaptome would register with Windows Task Scheduler and the same task as a cron
line. It runs `scheduler run --once` every hour, with this copy of the program and this home. `--install --yes`
registers it on Windows; `--remove --yes` deletes it, and so does `synaptome uninstall --everything --yes`. The command
also says whether the task of this home is registered now. Nothing is registered by default. Scheduled scans call only
deterministic APIs; they use no model tokens. The tests check the command that is shown; registering a real task was not
tested.

## Configuration

`synaptome config get discovery` · `config set discovery.disabledSources '["mcp-registry"]'` ·
`discovery.preferredCategories`, `discovery.excludedCategories`, `policy.denyPublishers`,
`policy.officialPublishers`.

## Limits

- GitHub code search is not used yet (10 requests per minute); discovery relies on repository search plus tree
  inspection.
- At most 4 repositories per query and 10 units per repository per scan. The next scan continues where the last one
  stopped, and each scan's notes say what was left.
- No release-feed or security-advisory monitoring yet.
