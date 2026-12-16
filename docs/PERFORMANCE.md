# Performance

Measured 2026-11-18 (NG M12, after D-063) on the development machine (Windows 11, Node 24.14.1), with `scripts/perf.ts` on the built package
(`npm run build`). Each size is a disposable home holding the 70 labelled routing-benchmark capabilities plus synthetic
ones up to the size (varied names, domains, tags and descriptions). In-process times exclude Node start-up; CLI and
dashboard times include it. p50 / p95 over the stated number of runs. Raw results: `docs/evidence/ng-12/perf.json` (the 2026-11-13 run: `docs/evidence/phase-11/perf.json`).

| Measure | 1k | 10k | 50k |
|---|---|---|---|
| Fill the registry (one write per capability) | 2.2 s | 15.2 s | 72.1 s |
| Database size | 3.9 MB | 30.2 MB | 148.5 MB |
| Overview (20 runs) | 0.9 / 2.6 ms | 20.6 / 23 ms | 214.8 / 280.3 ms |
| First page of the registry, 200 rows (30) | 4.9 / 6.4 ms | 2.9 / 3.9 ms | 4.2 / 11.9 ms |
| Search, one word, 200 rows (50) | 4.3 / 7.1 ms | 7.9 / 9 ms | 25.1 / 32.1 ms |
| Capability graph, all nodes and edges (5) | 4.2 / 4.9 ms | 59.1 / 66.5 ms | 525.8 / 548.8 ms |
| Route a task (60 benchmark tasks) | 6.3 / 11.3 ms | 10.5 / 16.9 ms | 46.6 / 97 ms |
| Memory of the process after the above | 130 MB | 199 MB | 393 MB |
| 2,000 events written in a burst, seen by a watcher on another connection | 424.4 ms | 202.7 ms | 239 ms |
| Sandbox install (snapshot, write, verify, fingerprint) (5) | 13.5 / 29.8 ms | 10.3 / 12.6 ms | 14.6 / 18.3 ms |
| CLI `status --json`, cold (5, median / max) | 199.8 / 219.4 ms | 177.7 / 181.7 ms | 412.4 / 436.3 ms |
| CLI `route`, cold (5, median / max) | 198.6 / 212.4 ms | 198 / 204.9 ms | 324.3 / 472.2 ms |
| Dashboard: start to first page served | 243.4 ms | 184.9 ms | 477.8 ms |

Terminal Workbench (real terminals, built package, development data of 1,038 capabilities): first paint 225–337 ms,
first data within 1 s (`docs/evidence/phase-9/terminal-workbench.md`). Graph drawing in the browser: 1,015 nodes in
2–3 ms per frame (Phase 8); 10k nodes not measured in a browser (needs the Playwright download approval).

## Against the targets

| Target (plan) | Result |
|---|---|
| Routing p95 ≤ 150 ms in-process at 1k capabilities (Phase 2) | met: 11.3 ms (16.9 ms at 10k, 97 ms at 50k) |
| CLI cold start ≤ 500 ms (Phase 10) | met at every size: 199.8 / 177.7 / 412.4 ms median (1k / 10k / 50k) |
| Registry queries p95 ≤ 50 ms at 10k (Phase 3; checked in CI by `packages/core/test/scale.test.ts`) | met: first page 3.9 ms, one-word search 9 ms (was 58.6 ms; 32.1 ms at 50k, was 185 ms). A plain search is now answered by the full-text index alone (D-063) |
| TUI startup ≤ 1.5 s (Phase 9) | met with the built package |

## Variance and what changed

Two full runs were made the same day. Numbers vary by up to about ±50% between runs on this machine (other work
competes for the CPU; the dashboard row moved between 249 ms and 1,026 ms with no change in between), so single
values near a target are not conclusive. Between the runs, the bundled validation library moved from zod 3 to zod 4
(security fix): the bundle grew from 1.6 to 2.3 MB and `--version` from 291 to 326 ms.

One real problem was found and fixed: filling the registry slowed down as it grew (10k took 67 s, 50k took 17 minutes)
because every write looked up its full-text row by an unindexed column. Rows are now keyed by the capability rowid
(schema 9, D-029); writes take constant time (about 1.3 ms each at any size) and 50k fills in under two minutes.

## Where the time goes at 50k

Overview counts the whole registry; search ranks every match with BM25 before taking 200; the graph returns every node
and edge; routing scores more candidates. None of these is indexed for 50k yet. If 50k becomes a real use, the next
steps are cached counts for the overview, a match limit before ranking, and graph data per domain on demand.
