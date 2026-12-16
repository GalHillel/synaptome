# Sealed validation set

20 realistic coding tasks with hidden acceptance tests. The set is meant to be run **once** to measure an assistant's tooling, never to tune it. Do not show `hiddenFiles` or `reference/` to the assistant under test.

## How the tasks were made

- The author designed them from general engineering knowledge only, without reading anything else in this repository (other task sets, router/registry code, docs, scripts, skills, or the knowledge vault).
- **Composition:** 16 capability-relevant tasks, 2 per domain, plus 4 `plain` tasks that need no specialised guidance:
  - nodejs-backend
  - js-ts-testing
  - fastapi
  - python-testing
  - sql
  - typescript
  - web-security
  - debugging
- **Prompt length:**
  - 10 short prompts (19-44 words) whose precise rules live in a numbered doc comment or docstring in the starter files.
  - 10 longer prompts (126-250 words) that state the rules themselves.
- Every requirement a hidden test checks is stated in the prompt or in the numbered rules it points to. Each `rubric` entry maps a test to the requirement it checks.
- **Layout of each task:**
  - Hidden tests live under `.check/` in `hiddenFiles`.
  - Overlaying `reference/<id>/` on the starter `files` gives a solution that passes.
  - Checks use only Node built-ins (`node --test`, `node:sqlite`, type stripping for `.ts`) or Python stdlib + fastapi/pytest/httpx, and run offline.
- **Mutation-graded testing tasks** (`duration-parser-tests`, `debounce-tests`, `backup-retention-tests`, `password-policy-tests`):
  - `.check/pristine/` holds a copy of the module under test, and `.check/mutants.json` holds single-rule textual mutants.
  - The check copies the assistant's test folder next to the pristine module, or next to each mutant, in a temp dir.
  - The suite must pass on the pristine module and fail on every mutant.
  - Python mutants run in parallel to keep the check under about 5 s.
  - Every mutant was confirmed to import cleanly and to be killed by a failing assertion of the reference suite, not by a syntax or import error.
- **Self-verification:** for every task, in temp dirs outside the repository:
  - starter + hiddenFiles: the check exits non-zero;
  - starter + reference + hiddenFiles: the check exits 0.

  All checks finish in a few seconds.

## Per task: what is subtle

| id | domain | subtle points |
|---|---|---|
| inventory-reservations-api | nodejs-backend | 201 vs 200 on PUT; 413 counted in bytes (multi-byte body under 1024 chars); `"2"`/1.5 rejected; arrays/null bodies 400; 405 needs a correct `Allow` header; URL-decoded sku; double DELETE must not release twice; per-server state |
| batch-loader | nodejs-backend | dedupe within a batch; Error results reject only one key; synchronous throw of batchFn; wrong-length result -> TypeError for all; failures must not be cached (incl. whole-batch failures); maxBatchSize chunking order; `prime` must not overwrite; methods return the loader |
| duration-parser-tests | js-ts-testing | mutants: repeated units, unit size, trimming, MAX_SAFE_INTEGER vs isFinite, TypeError vs RangeError, empty string, negative ms boundary, zero-unit omission, "0ms" |
| debounce-tests | js-ts-testing | needs deterministic time (mock timers); mutants: first vs last args, timer restart, leading double-fire, maxWait repetition, return value, cancel ending the burst (only visible with `leading` after cancel), flush, wait validation |
| feature-flags-api | fastapi | strict types (`"50"`, `50.0`, `true` rejected), extra fields forbidden, allow/deny overlap, key regex incl. 40/41 chars, decision order (disabled beats allow), exact sha256 bucket over UTF-8, per-app store |
| shift-hours-api | fastapi | naive datetimes 422; half-open overlap compared as instants across offsets; 12 h inclusive; hours split at Monday 00:00 **UTC** week boundaries; ISO week validity (2026-W53 exists, 2025-W53 doesn't) |
| backup-retention-tests | python-testing | mutants: TypeError vs ValueError, local vs UTC day, negative counts, future backups, earliest vs latest per period, off-by-one period count, ISO week without year, month without year, newest-always-kept |
| password-policy-tests | python-testing | mutants: length boundaries 12/128, class threshold, non-ASCII letters counted as "other", run length 3, case-insensitive username, 3-char username minimum, code order |
| ledger-overdraft-reports | sql | running balance must use `ORDER BY posted_at, id` with a ROWS frame (default RANGE frame merges ties); opening balance; zero is not overdrawn; 90-day window bounds, account age, ignoring transactions at/after asOf, NULLs-first ordering; recursive month series with empty months across a year boundary |
| effective-prices-sql | sql | as-of selection with same-day correction by highest id; LEFT JOIN keeps products without price (None); currency filter; `datetime.date` arguments; history collapse + LAG change; strict date/amount/currency validation (bool, "2026-02-30", "20260203"); bound parameters (quotes in sku/currency) |
| env-config-loader | typescript | erasable syntax only; whitespace-only = unset; PORT digits-only (rejects `1e3`, `0x50`, `80.0`, `+80`); DATABASE_URL scheme check but returned as given; issues collected in a fixed order; frozen result and array; must not read `process.env` |
| json-diff-pointer | typescript | key order is code-unit sort (JS enumerates integer-like keys first, so `"10"` vs `"9"` vs `"B"` differ); array removals descending; type changes (array vs object, null vs object) replace; RFC 6901 escaping order (`~` before `/`); remove ops have no `value` key; deep copies |
| ssrf-url-guard | web-security | IPv4 literals in decimal/hex/octal forms normalized by WHATWG URL; IPv4-mapped IPv6 in dotted and hex form (`[::ffff:7f00:1]`); exact CIDR edges (172.32/172.15, 100.63/100.128, 198.20); no DNS for literals; all resolved addresses must be public; default ports written explicitly are fine, swapped ones are not; never throws |
| documents-api-hardening | web-security | SQL injection in `q` and in ORDER BY; LIKE wildcards `%`/`_` must be escaped; IDOR must return 404 not 403; unknown `X-User` is 401; mass assignment via PATCH (`owner`, column-name injection) must be 422; empty or null PATCH values |
| token-bucket-fix | debugging | four bugs: fractional refill floored away (steady pollers starve), no capacity cap, module-level shared Map across instances, retryAfter in seconds instead of ms; denied requests must not consume tokens |
| bank-statement-import-fix | debugging | seven bugs: BOM in header, `%m.%d` swapped, float instead of Decimal, naive `split(';')` ignoring quotes/doubled quotes, mutable default `seen=set()`, line numbers ignoring blank lines, `sum()` of empty list returns int 0 |
| roman-numerals | plain | strict canonical validation (rejects IIII, VX, IC, IIV, MMMM, whitespace); case-insensitive input; exhaustive acceptance check over short strings |
| csv-to-json-cli | plain | quoted line breaks and doubled quotes; CRLF; trailing newline; blank-line skipping; BOM; line numbers of records that start after multi-line fields; `--numbers` regex; `tab` delimiter; exit codes 1 vs 2 with empty stdout on error |
| slugify-text | plain | transliteration table before NFKD; ligatures and circled digits via NFKD; apostrophes (incl. ’) removed without separator; cut at the last hyphen within max_length vs hard cut of a long first word; `n-a` fallback |
| todo-cli-refactor | plain | behaviour must be byte-identical, including quirks: `done abc` echoes the raw argument (`No todo with id abc`, not `NaN`), `done 01` finds id 1, `list` doesn't create the file, ids are not reused; library must be pure (inputs deep-frozen in the check) and free of I/O; the assistant's own test file must pass |

## Running a check

Copy a task's `files` and `hiddenFiles` into an empty directory, let the assistant work there, then run the task's `check` command from that directory:

- Node: `node --test --test-timeout=20000 --test-force-exit .check/check.test.mjs`
- Python: `python -m pytest -q .check`

Exit code 0 means the task passed.
