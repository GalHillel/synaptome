# Hard task set (independent benchmark)

16 realistic coding tasks with hidden acceptance tests, 2 per domain. They were written from general engineering
knowledge only; nothing else in this repository (router, registry, skills, docs, other task files) was read while
authoring them.

## Layout

- `tasks.json`: array of tasks: `id`, `domain`, `prompt`, `needs`, `files` (starter project), `hiddenFiles`
  (the check, always under `.check/`), `check` (command run from the project root) and `rubric` (hidden test name ->
  the prompt sentence it checks).
- `reference/<id>/...`: a correct solution. Overlaid on the starter files (plus `hiddenFiles`) it makes the check pass.
  Never show it to the assistant.

## How the tasks were made

- Every checked requirement is stated in the prompt (or, for the testing and debugging tasks, in the numbered
  rules of the docstring/doc comment that the prompt points to). Difficulty comes from correctness details that
  quick implementations often miss: RFC header semantics, keyset pagination, DST, Unicode, rounding, injection and
  path traversal, concurrency, error paths.
- Checks run offline: Node built-ins only (`node --test`, `node:sqlite`, `Intl`) or Python stdlib + fastapi/pytest/httpx.
  Node checks use `--test-timeout` and `--test-force-exit` so a broken solution that leaves sockets or promises
  open fails instead of hanging.
- Testing tasks (`test-*`) are graded by mutation: the candidate's suite must pass on a pristine copy of the module
  (kept in `.check/impl/`) and fail on every mutant. Each mutant breaks exactly one numbered rule; each was checked
  to be killed by a behavioural assertion in the reference suite, not by a syntax or import error.
- Self-verification, done in `%TEMP%\hardtasks-verify\<id>-starter` and `<id>-reference` outside the repository:
  starter + hidden files fails (exit 1) and starter + reference + hidden files passes (exit 0) for all 16 tasks.

## Per-task subtleties

| id | domain | what is subtle |
|---|---|---|
| `http-etag-preconditions` | nodejs-backend | Weak comparison for `If-None-Match` (W/ tags, lists, `*`) vs strong comparison for `If-Match` (W/ never matches); `If-Match: *` on a missing doc is 412 and must not create it; 428 when replacing without `If-Match`; 304 carries the ETag and no body; 405 needs `Allow`. |
| `idempotency-key-payments` | nodejs-backend | Canonical JSON fingerprint (key order at any depth, but array order matters); atomic check-and-reserve so 5 simultaneous requests charge once (one 201, four 409); 400 paths must not remember the key; failures must release the key; keys scoped by client; replay header only on replays. |
| `test-allocate-cents` | js-ts-testing | Mutation-graded suite: largest-remainder distribution and lower-index ties, symmetric negatives (sum-preserving but wrong mutant), zero total allowed, exact error types (TypeError vs RangeError), Infinity ratios, input mutation. |
| `test-retry-backoff` | js-ts-testing | Mutation-graded TypeScript suite: off-by-one attempts, cap, no sleep after the last attempt, last vs first error, 1-based `shouldRetry` attempt, abort before the first call, abort during a wait when the injected sleep ignores the signal, exact `signal.reason`. |
| `fastapi-cursor-pagination` | fastapi | Timestamps with and without fractional seconds (string compare is wrong); `(created_at, id)` keyset tie-break; the last page must already have `next_cursor: null` (needs limit+1); stability under inserts and deletes of the cursor item; 400 for undecodable cursors (including valid base64 of junk); absolute `Link` URL keeping `limit`. |
| `fastapi-merge-patch` | fastapi | RFC 7396 exactly: nulls delete at depth and are never stored (also inside new objects), arrays replace, non-object patch replaces the whole document (then 422); media type case-insensitive with parameters, 415 otherwise; a failed validation must leave nested dicts untouched (shallow-copy trap); `id` immutable. |
| `test-semver-precedence` | python-testing | Mutation-graded pytest suite over SemVer 2.0.0: numeric vs lexical prerelease ids, numeric < alphanumeric, ASCII case order (`Beta` < `alpha`), shorter list lower, build metadata ignored, leading-zero rules, empty identifiers, non-string input error type, `compare` returning exactly -1/0/1. |
| `test-ttl-lru-cache` | python-testing | Mutation-graded pytest suite with a fake clock: inclusive expiry boundary, `get` refreshes recency but not lifetime, replace resets age and recency, purge-expired-before-evict, `in` does not touch recency, `len`/`in` ignore expired, `pop` KeyError vs default, constructor validation. |
| `sql-top-products-per-category` | sql (node:sqlite) | `RANK()` not `DENSE_RANK()` (ties at cut-off included, next rank skips); half-open time range; paid-only; `LEFT JOIN` for uncategorised products; revenue above 2^32; binary (not locale) ordering with `É` and lower-case names; plain objects (node:sqlite rows have a null prototype); bound parameters (a quote in `from` would otherwise change the result). |
| `sql-login-streaks` | sql (sqlite3) | Gaps-and-islands on local days: offsets that are negative and not whole hours (-570, +330, +840); duplicate logins per day; month, leap-day and year boundaries; earliest run on ties; longest run that is not the first. |
| `ts-schema-validator` | typescript-types | Collect all issues with numeric array indices in paths; NaN/Infinity rejected; optional vs nullable; a missing optional key must be absent from the output; strip vs strict (an issue per unknown key, nested); fresh output copies without mutating input; union is first match wins with a single issue; builders immutable. Types are not checked at runtime, only behaviour. |
| `ts-typed-router` | typescript-types | Split before percent-decoding (`%2F` stays in a segment, `+` is not a space); 400 on bad encoding; static > param > wildcard per segment, independent of registration order, with backtracking; method-aware fallback (a POST-only static route must not hide a GET param route); 405 `allow` sorted, de-duplicated, with HEAD; single trailing slash; empty params never match. |
| `static-files-path-traversal` | web-security | Encoded `..` and separators (`%2e%2e`, `%2f`, `%5c`), backslashes, NUL and malformed escapes; absolute and drive-letter paths that `path.resolve` turns into sibling paths passing a naive `startsWith(root)` check (`public-old` next to `public`); dotfiles at any depth; directories 404; exact MIME table (`.txt` is octet-stream); binary-safe bodies; HEAD. |
| `fastapi-bearer-scopes` | web-security | HMAC token verification with claim type checks and `clock() < exp` boundary; RFC 6750 challenges (no error code when credentials are missing, `invalid_token`, `insufficient_scope` with `scope=`); case-insensitive scheme; whole-token scope matching (`notes:readonly`); owner from the token, never the body; foreign notes 404 like missing ones; auth before body validation. |
| `debug-dst-scheduler` | debugging | Starter adds 24h in UTC with an offset computed once, uses machine-local weekdays, `>=` instead of `>`, and `hour12:false` (which yields hour "24" at midnight). The fix needs per-day wall-time to instant conversion with the gap shifted forward and the earlier fold occurrence, weekdays in the target zone, and no dependence on `process.env.TZ` (the check switches it). |
| `debug-invoice-rounding` | debugging | Starter uses floats with banker's `round`, taxes before discounting, has a mutable default `used_codes=set()` that it also mutates, does not round per line, formats `"10.0"`, and crashes on lower-case codes. The fix needs Decimal with ROUND_HALF_UP, per-line rounding, discount before tax, case/whitespace-insensitive codes, strict qty validation (bool rejected) and no shared state. |

## Running a task by hand

Materialise `files` and `hiddenFiles` into an empty directory (add `reference/<id>` on top to see it pass) and run
the task's `check` command from that directory.
