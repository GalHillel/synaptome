# Performance

Measured 2026-12-22 on version 1.0.0, on a laptop (Windows 11, Node 24.14.1), with `scripts/perf.ts` on the built package
(`npm run build`). Each size is a disposable home holding the 70 labelled routing-benchmark capabilities plus synthetic
ones up to the size (varied names, domains, tags and descriptions). In-process times exclude Node start-up; CLI and
dashboard times include it. p50 / p95 over the stated number of runs. Raw results:
[performance-1.0.0.json](evidence/performance-1.0.0.json).

| Measure | 1k | 10k | 50k |
|---|---|---|---|
| Fill the registry (one write per capability) | 2.3 s | 21.2 s | 84.7 s |
| Database size | 3.9 MB | 30.2 MB | 148.5 MB |
| Overview (20 runs) | 0.5 / 1.9 ms | 27.6 / 43.4 ms | 149.2 / 174 ms |
| First page of the registry, 200 rows (30) | 3.7 / 5.2 ms | 3.2 / 5.1 ms | 3.4 / 4.9 ms |
| Search, one word, 200 rows (50) | 3.2 / 4.5 ms | 8.4 / 11.1 ms | 16.7 / 22.5 ms |
| Capability graph, all nodes and edges (5) | 3.1 / 3.8 ms | 71.9 / 77.7 ms | 411.2 / 441.3 ms |
| Route a task (60 benchmark tasks) | 5.1 / 9.6 ms | 11.2 / 20.2 ms | 34.7 / 81.2 ms |
| Memory of the process after the above | 179 MB | 199 MB | 378 MB |
| 2,000 events written in a burst, seen by a watcher on another connection | 381.1 ms | 329.3 ms | 227.4 ms |
| Sandbox install (snapshot, write, verify, fingerprint) (5) | 12.6 / 17.9 ms | 10.3 / 15 ms | 12.3 / 12.9 ms |
| CLI `status --json`, cold (5, median / max) | 211.3 / 324.9 ms | 243.2 / 243.9 ms | 340.3 / 400.3 ms |
| CLI `route`, cold (5, median / max) | 280.2 / 376.3 ms | 257.8 / 292.3 ms | 284.7 / 313.7 ms |
| Dashboard: start to first page served | 276.3 ms | 271.9 ms | 261.7 ms |

Terminal Workbench with 1,038 capabilities (measured in November 2026): first paint 225–337 ms, first data within 1 s. Graph
drawing in the browser: 1,015 nodes in 2–3 ms per frame; 10k nodes were not measured in a browser.

## Against the targets

| Target (plan) | Result |
|---|---|
| Routing p95 ≤ 150 ms in-process at 1k capabilities | met: 9.6 ms (20.2 ms at 10k, 81.2 ms at 50k) |
| CLI cold start ≤ 500 ms | met at every size: 211.3 / 243.2 / 340.3 ms median (1k / 10k / 50k) |
| Registry queries p95 ≤ 50 ms at 10k (checked in CI by `packages/core/test/scale.test.ts`) | met: first page 5.1 ms, one-word search 11.1 ms |
| TUI startup ≤ 1.5 s | met with the built package |

## Variance and what changed

Numbers vary by up to about ±50% between runs on this machine, because other work competes for the CPU. Compared with
November 2026 some rows are faster and some slower within that range, so single values near a target are not conclusive.

One real problem was found and fixed: filling the registry slowed down as it grew (10k took 67 s, 50k took 17 minutes)
because every write looked up its full-text row by an unindexed column. Rows are now keyed by the capability rowid
(schema 9, D-029); writes take constant time (about 2 ms each at any size) and 50k fills in under two minutes.

## Where the time goes at 50k

Overview counts the whole registry; search ranks every match with BM25 before taking 200; the graph returns every node
and edge; routing scores more candidates. None of these is indexed for 50k yet. If 50k becomes a real use, the next
steps are cached counts for the overview, a match limit before ranking, and graph data per domain on demand.
