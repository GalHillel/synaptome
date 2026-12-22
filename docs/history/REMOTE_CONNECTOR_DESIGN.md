# Remote connector for Claude.ai — design (plan NG M11, decision G-5: design only)

Status: **design, not built, not deployable.** Building it needs the owner's approval of a host, a domain and the
cost. Running it puts capability text and task text on a server reachable from the internet. Nothing here is enabled
by any Synaptome command today.

## 1. Why a separate design

Claude.ai (web, and Desktop's synced connectors) reaches MCP servers only as custom connectors: a person adds an
`https://` URL in Settings → Connectors, completes the server's authentication (commonly OAuth), and can turn
individual tools on or off. Source: modelcontextprotocol.io, "Connect to remote MCP servers" (read 2026-11-18).
Synaptome's MCP server speaks stdio on the user's machine and its API listens on loopback only (D-028 and M3), so
Claude.ai cannot reach it, and it must not be opened to the internet.

## 2. What the connector may and may not do

| Exposed | Never exposed |
|---|---|
| `route_task` (selection with reasons and summaries) | `record_outcome` (model claims are not learned from: D-058; a remote one even less so) |
| `get_capability` (the audited body of an **approved, instruction-only** capability, with its origin header) | installs, bridges, workflows, agents, shell, policy, grants, settings |
| `search_capabilities` (approved only) | any file path, home location, project name, session, host event, verdict or ledger entry |
| | executables, MCP server definitions, credentials, anything quarantined, registered-only or blocked |

Exposing only these makes the connector a **read-only library of reviewed instructions**. It cannot change the user's
machine, and its worst failure is serving text that the local policy already approved.

## 3. Shape: a published snapshot, not a tunnel

| Option | How | Verdict |
|---|---|---|
| A. **Snapshot service** | `synaptome remote publish` writes a signed, versioned bundle of approved instruction-only capabilities plus the routing index (no paths, no events), and uploads it to a small stateless server the owner hosts. The server answers the three tools from the bundle. | **Chosen.** Nothing on the user's machine listens to the internet; the server holds only text the owner approved for routing; it can be rebuilt from the bundle at any time. |
| B. Tunnel to the local service | A relay forwards Claude.ai's requests to the loopback API. | Rejected: exposes the live home, depends on the laptop being on, and one tunnel bug reaches local data. |
| C. Hosted multi-tenant Synaptome | Anthropic-style hosted registry. | Out of scope: accounts, billing, data custody. |

The bundle format is the same one `bootstrap --from-lock` already trusts: content hashes per capability version
(D-055). The server refuses a bundle whose signature or hashes do not verify.

## 4. Security

- **Transport:** HTTPS only (TLS 1.2+, HSTS). MCP over the streamable HTTP transport; the exact transport version is
  checked against the MCP specification when it is built.
- **Authentication:** OAuth 2.1 with PKCE, through the provider the owner chooses; dynamic client registration only if
  the provider supports it. One owner identity, or an allow-list of accounts. No anonymous access. Tokens are short
  lived and scoped to the three read tools.
- **Isolation:** the server process has no write access except its cache, no outbound network except token
  verification, and no shell. It runs as a single small container or function.
- **Input handling:** task text is used to route and then discarded. It is never logged by default, there is a
  per-identity rate limit, and requests are capped at 8 KB.
- **Content:** every served body carries the origin header and the "user's instructions take precedence" line (D-035).
  The prompt-injection audit already ran before approval. Bodies are byte-identical to the audited snapshot (hash
  checked on load).
- **Licences:** only capabilities whose licence is confirmed to allow redistribution are published. Their licence and
  notice files travel in the bundle and are served with the text (D-064).
- **Revocation:** a capability blocked or suspended locally (M6 suspensions) is removed at the next publish.
  `synaptome remote revoke` replaces the bundle with an empty one at once.

## 5. Privacy

- **What leaves the machine:** approved capability text and its routing index, at publish time; task text, from
  Claude.ai to the server, per request.
- **What never leaves:** everything else in the home (§2).
- **The owner's choice of host decides data residency.** The privacy notice (`docs/PRIVACY_AND_RISKS.md`) gets a
  section before anything is built.

## 6. Commands (when approved)

```
synaptome remote plan                 # what would be published: capabilities, sizes, what is left out and why
synaptome remote publish --to <url>   # signed bundle upload (owner's credentials for that host)
synaptome remote status               # published version, age, server health, request counts (no task text)
synaptome remote revoke               # empty bundle now
```

`remote plan` can be built and tested without any host; it is the first slice once approved.

## 7. Acceptance (for when it is built)

1. **Server confinement:** an attacker with a valid token cannot reach anything outside the three tools (adversarial
   suite, M12), and cannot obtain a non-approved, executable or quarantined capability.
2. **Revocation:** blocking a capability locally and publishing removes it within one publish; `revoke` empties the
   server within one request.
3. **Privacy:** no task text appears in server logs at the default level (log inspection test).
4. **Real use:** Claude.ai, with the connector added, calls `route_task` and `get_capability` in a real conversation
   (OBSERVED in the server's request count), or the feature is marked unsupported.

## 8. Decisions needed from the owner (approval queue)

- Whether to build it at all (G-5).
- The host (owner's account; cost).
- The domain.
- The identity provider for OAuth.
- Whether task text may be logged for debugging (default: no).
