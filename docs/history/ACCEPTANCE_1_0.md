# Synaptome 1.0 — acceptance review (plan NG §8, M13)

Prepared 2026-11-18 from the development checkout at the M12 close (`d342975`); nothing is published. Statuses follow
the plan: **VERIFIED** (reproducible evidence), **PARTIAL** (part verified, the rest named), **BLOCKED** (needs an
owner decision or something this machine lacks). Every result below ran on local, disposable data, except where it
says "live" (real public sources) or "real copy" (a copy of a real database).

## The twelve acceptance tests

| # | Test | Status | Evidence | What remains |
|---|---|---|---|---|
| 1 | New project bootstrap and rollback | VERIFIED | 13 fixture projects, byte-exact rollback, `--from-lock` into a second home (`docs/evidence/ng-7/bootstrap.md`); live dry run on this repository; licence files now travel with placed skills (D-064) | a run from the published package after release |
| 2 | Automatic capability use in a fresh session | **NOT MET (beta)** | routing quality improved on three sealed sets; delivery works (skills visible, inline core delivered), but **0 of 12** relevant real sessions loaded a capability on their own (`docs/evidence/ng-2/`) | sealed independent set with repeated real sessions, with and without Synaptome: model spend (G-3). Until then automatic use is labelled **beta** |
| 3 | New capability discovered and auto-approved under policy | VERIFIED | under Balanced, an eligible skill from an approved publisher goes from discovery to routable with a full ledger entry; tampered versions drop back (`docs/evidence/ng-6/policy-engine.md`); impersonation can no longer use a grant (D-062) | — |
| 4 | New source discovered without being hardcoded | VERIFIED | the never-hardcoded test passes end to end; live 32 marketplaces found, 7 admitted, 20 productive sources (`docs/evidence/ng-5/loop-b.md`) | — |
| 5 | New MCP server detected, inspected, staged in isolation, activated only under policy, handshake and rollback | **BLOCKED** | detection, inspection, tool-poisoning audit and "never auto-approved" are verified (`docs/evidence/ng-12/adversarial.md`) | no verified isolation provider on this machine (plan §5): staging and automatic activation stay unavailable; a person can still install with full rollback (Phase 4) |
| 6 | Coexistence with Ruflo, other hooks, an existing status line and several MCP servers | PARTIAL | `doctor host` maps and reports third-party hooks (M1); bootstrap with Ruflo owning the prompt hook coexists without a second router (fixture 9, M7); the status line wraps an existing one with exact restore (M2) | one real session in the owner's realistic profile with all of these present |
| 7 | Sustained service run with recovery | PARTIAL | kill and resume from the checkpoint, second instance refused, flat memory over a 6-minute live soak (`docs/evidence/ng-8/operations-service.md`) | the 24-hour run (`synaptome service run` in a terminal for a day); OS task registration needs G-2 |
| 8 | Self-update and failed-upgrade rollback | VERIFIED | real copies: the installed 0.2.0 home upgraded with 0.2.0's own upgrade, a broken upgrade undone, rollback refusing to drop newer data; the 40 MB development home through two versions, no rows lost; registry end to end with forged integrity and a half-written npm package repaired (`docs/evidence/ng-9/update-center.md`) | — |
| 9 | Malicious skill and MCP candidates gain nothing | VERIFIED | adversarial suite through the real pipeline under a Balanced grant, all nine attack classes; three defects found and fixed (`docs/evidence/ng-12/adversarial.md`); corpus m1–m28 blocked, benign false positives within bound | — |
| 10 | With-versus-without benchmark, negative results included | **BLOCKED** | the harness exists (`tests/host/`); routing-only sealed sets published, negatives kept | 40 tasks with objective checks, repeated real sessions: model spend (G-3) |
| 11 | Live Mission Control correlation with provenance | PARTIAL | a spooled host event reaches the Web and TUI streams in < 2 s with provenance (service test); every screen built and checked | one real Claude Code session with the dashboard and TUI open (the owner, no model spend); browser flow tests need the Playwright download (G-4) |
| 12 | Clean public install on each declared platform | **BLOCKED** | the 0.2.0 clean room from the registry passed 18/18; the 0.2.1 candidate passed 18/18 from its tarball | publishing (G-1); macOS and Linux are not declared supported until tested there |

## The release blockers of §8

| Blocker | Status |
|---|---|
| No known data-loss path (ownership matrix green) | met: bridge, bootstrap, upgrade, purge and placed skills remove only what they wrote, only while unchanged. Found and fixed this cycle: an upgrade restore could leave a half-written package (D-057) |
| No execution or permission outside the policy (adversarial suite green) | met (D-062) |
| Rollback works for bridge, bootstrap and upgrade, and never overwrites newer records | met (M1, M7, M9) |
| **Automatic integration targets** (loads ≥ 60%, wrong activations ≤ 5%, success above baseline) | **not met**. Per §8, the release either stays a beta, or ships 1.0 with automatic usage labelled beta and listed under unsupported guarantees. **This is the owner's decision** |
| No silent discovery failure | met (status model and scan classification, M1/M4) |
| No misleading state | met for every screen built; the version panel is CLI-only so far (M3.4) |
| Service and agents bounded (budgets, single instance, cancel) | met (M1 W1–W7, M8, M11) |
| Versions consistent and visible | met (`synaptome versions`, M9) |
| Install and uninstall on a clean Windows profile | met for 0.2.0 and the 0.2.1 candidate (clean room); to be repeated for the release candidate |
| No open high or critical finding | met: the adversarial and licence audits closed their findings; the dev-only picomatch advisory is excepted until 2026-12-17 (D-046) |

## Not supported in 1.0 unless verified first (§8 scope list)

Claude.ai remote connector (designed: `docs/history/REMOTE_CONNECTOR_DESIGN.md`), Claude Desktop (bundle built and its server
verified; Desktop observed calling a tool needs the owner to install it), extra model providers (no keys), key-gated
catalogs, isolation providers and so automatic MCP installation, automatic self-update (notify and manual apply only),
the Advanced autonomous preset, macOS and Linux.

## Owner decisions that unblock the rest (one list)

1. **Release 0.2.1** (push the public sync, publish to npm, GitHub release): unblocks test 12 and the start of real
   upgrades (G-1).
2. **Model spend** for (a) the sealed with/without validation of automatic use and (b) the 40-task benchmark, with
   scope and budget proposed before any run: tests 2 and 10 (G-3).
3. **How 1.0 treats automatic use:** stay beta, or 1.0 with automatic use labelled beta (§8).
4. **The Playwright browser download** for the Web flow tests: test 11 (G-4).
5. **Owner-run checks with no spend:**
   - a 24-hour `synaptome service run` in a terminal (test 7);
   - one real Claude Code session with the dashboard and TUI open (tests 6 and 11);
   - installing `synaptome desktop bundle` in Claude Desktop (scope list).
6. **The OS logon task** for the service (G-2), optional.
