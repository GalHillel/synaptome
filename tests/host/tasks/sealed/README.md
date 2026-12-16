# Sealed validation set

20 realistic coding tasks with hidden acceptance checks, written to be run **once** to measure an AI
coding assistant's tooling. Do not use them to tune routing, capabilities or prompts.

## How they were made

- Authored from general engineering knowledge only. While writing them the author did not read any other
  part of this repository (no other task sets, router/registry code, docs, skills, `~/.claude`, or the
  notes vault).
- Each task is one element of `tasks.json` (schema: `id, domain, prompt, needs, files, hiddenFiles, check, rubric`).
  `files` is the starter project the assistant sees; `hiddenFiles` (all under `.check/`) are copied in only
  for grading; `check` is the grading command, run from the project root.
- `reference/<id>/` holds a correct solution: overlaying it on the starter files makes the check pass.
  It is never shown to the assistant.
- Every requirement a check verifies is stated in the prompt or in numbered rules in a doc comment of the
  starter files. Prompts never mention `.check`.
- Checks run offline with Node 24 built-ins (`node --test`, type stripping, `node:sqlite`) or Python 3.13
  stdlib + fastapi/pydantic/pytest/httpx. Nothing has to be installed.

### Composition

| Domain | Tasks |
|---|---|
| nodejs-backend | `sse-event-stream`, `ndjson-bulk-import` |
| js-ts-testing (mutation graded) | `wrap-text-suite`, `business-days-suite` |
| fastapi | `room-bookings-api`, `catalog-search-api` |
| python-testing (mutation graded) | `merge-ranges-suite`, `format-bytes-suite` |
| sql | `sql-sessionize` (node:sqlite), `sql-category-rollup` (Python sqlite3) |
| typescript | `typed-emitter`, `object-path` |
| web-security | `safe-redirect`, `notes-authz` |
| debugging | `pool-concurrency-bugs`, `latency-report-bugs` |
| plain | `linecount-cli-args`, `markdown-toc`, `ini-to-json`, `sales-report-refactor` |

### Mutation-graded testing tasks

For the four testing tasks the starter contains a correct module and a one-test placeholder suite. The
check copies the assistant's test file and a module variant into a fresh temp directory and runs the suite:
it must pass on the pristine module (`.check/pristine/`) and fail on every mutant (`.check/mutants/`). Each
mutant violates exactly one numbered rule of the module's doc comment. During authoring each mutant was
confirmed to (a) import cleanly and (b) be killed by a behavioural assertion of the reference suite (an
`AssertionError`, a failed `pytest.raises`, or an exception the mutant itself raises at run time such as
`IndexError` / a `ValueError` the rules forbid), never by a syntax or import error. The Node variant deletes
`NODE_TEST_CONTEXT` before spawning the nested `node --test`, which is required for nested runs.

## Verification

For every task, in scratch directories outside the repository (`%TEMP%\sealed-verify\<id>-starter` and
`-reference`): starter + hidden files -> check exits non-zero; starter + reference + hidden files -> check
exits 0. `tasks.json` parses with Node. Results of the final run are in the table at the end.

## Per-task notes: what is subtle

**sse-event-stream** (nodejs-backend). Headers must be flushed immediately (an SSE response that only
`writeHead`s sends nothing until the first event). Multi-line payloads need one `data:` line per line,
splitting on `\r\n`, `\r` *and* `\n`. Replay comes from either the `Last-Event-ID` header or a
`lastEventId` query parameter, is bounded by `historySize`, and non-numeric ids mean no replay.
Disconnects must remove the client and clear its heartbeat timer.

**ndjson-bulk-import** (nodejs-backend). The classic bug is `body += chunk`, which corrupts multi-byte
UTF-8 characters split across chunks; the check sends bodies byte by byte. Also: a leading BOM, CRLF
stripping, a final line without newline, blank lines that still count for numbering, objects only
(not arrays/null/primitives), `maxLineBytes` measured in UTF-8 bytes (a 34-byte line of 21 characters must
be rejected), over-long lines reported as "line too long" rather than "invalid JSON", 415 on a wrong or
missing Content-Type while still accepting parameters and odd casing.

**wrap-text-suite** (js-ts-testing). Mutants: separator counted twice (exact-width line wraps early),
UTF-16 length instead of code points, long words not split, blank paragraphs dropped, CRLF not
normalised, non-integer widths accepted, remainder of a split word forced onto its own line, space-only
paragraphs dropped, tabs treated as separators. The remainder and space-only cases are the ones a quick
suite usually misses.

**business-days-suite** (js-ts-testing, TypeScript run via type stripping). Mutants: Saturday as a business
day, holidays ignored when adding, n = 0 rolling forward, negative n moving forward, roll-over dates such as
2023-02-29 accepted, start included in the count, reversed ranges giving 0, weekend holidays subtracted
twice, fractional n accepted, loose `2024-1-5` format accepted. The weekend-holiday and n = 0 rules are the
subtle ones.

**room-bookings-api** (fastapi). Datetimes must be offset-aware (Pydantic `AwareDatetime` or an explicit
check; naive -> 422, also on the `from`/`to` query parameters, where `from` needs an alias because it is
a Python keyword). Durations and overlaps must be compared as instants: `10:00Z -> 19:00+02:00` is 7 hours,
not 9. Half-open intervals allow back-to-back bookings. Output is normalised to `...Z`, and the list is
sorted by instant, which differs from the text order of the inputs in the check. `conflict_id` is the
lowest overlapping id. `create_app()` must give independent storage.

**catalog-search-api** (fastapi). Repeated `tag` parameters need `Query()` with a list type (a plain
`list[str]` parameter would be read from the body). Multi-key sorting with mixed directions on strings
cannot be done by negating keys; descending sorts must still break ties by id *ascending* (a naive
`reverse=True` reverses the tie order too). Case-insensitive name sort, `min > max` -> 422,
unknown sort field -> 400 with an exact detail, `total` counted before paging.

**merge-ranges-suite** (python-testing). Mutants: no validation, no sorting, adjacent ranges not merged,
contained range shrinking the outer one, input list sorted in place, lists returned instead of tuples
(`[1, 3] != (1, 3)` in Python), off-by-one in `total_covered`, overlaps counted twice, ranges with a gap
merged, single-point ranges rejected. Input mutation and tuple type are the commonly missed ones.

**format-bytes-suite** (python-testing). Mutants: bool accepted as int, inclusive threshold (1000 -> "1000 B"),
no carry after rounding (999 950 -> "1000 kB"), negative values compared signed, trailing ".0" kept,
banker's rounding (1250 -> "1.2 kB"), no cap at PB (IndexError for huge values), binary mode using base
1000, sign dropped. Carry, half-up rounding and the binary threshold (1000 binary stays bytes) are subtle.

**sql-sessionize** (sql, node:sqlite). Timestamps carry different UTC offsets, so ordering by the `ts` text is
wrong and `unixepoch()`/`julianday()` must be used. `julianday()` arithmetic produces floating-point noise
(e.g. 2400.0000178 s), which both breaks the "exactly 30 minutes stays in the session" boundary and the
"exact integer seconds" requirement; `unixepoch()` (or rounding) avoids it. Identical instants written with
different offsets must stay in one session. NULL timestamps are ignored entirely and users with only NULLs
do not appear. Rows from node:sqlite are null-prototype objects; the check spreads them, so that is not
held against the solution.

**sql-category-rollup** (sql, Python sqlite3). Recursive CTE for paths/depth plus a subtree closure for
roll-ups; `SUM` over only-NULL quantities returns NULL, so `COALESCE` is needed to report 0, while the
product is still counted; categories without products need a LEFT JOIN. Ordering by path puts
`Electronics > Audio > ...` before `Electronics > Audio Cables` (byte order), which matches tree order here.
`root_id` must be bound: the check passes `"1 OR 1=1"`; an exception (ValueError/TypeError) is also accepted.

**typed-emitter** (typescript). Registrations, not functions, are the unit: the same function registered
twice is called twice, and each unsubscribe removes only its own registration (and is idempotent), which a
`indexOf(fn)` implementation gets wrong. `once` must be removed *before* it runs (re-entrant emit). Emit
iterates a snapshot but skips registrations removed mid-emit. Errors: all listeners still run; one error is
rethrown as-is, several become an `AggregateError` in call order.

**object-path** (typescript). Hand-written path parser with quoted keys and backslash escapes,
`[0]` (number) vs `.0` (string) distinction, a long list of malformed inputs that must raise
`SyntaxError`, prototype-pollution guard (`__proto__`, `constructor`, `prototype`, bare or quoted) in all
three functions, own-property-only reads that must work on `Object.create(null)` objects (so
`obj.hasOwnProperty` cannot be used), and immutable `setPath` with structural sharing that must work on
deeply frozen inputs and keep arrays as arrays.

**safe-redirect** (web-security). Open-redirect bypasses: `//host`, `/\host`, `/\t/host` (browsers strip
tabs/newlines), percent-encoded `/%2F%2Fhost` and `/%5Chost`, malformed escapes, `javascript:` in any case,
look-alike hosts (`good.com.evil.com`, `evilgood.com`, Cyrillic homoglyphs that the URL parser
punycodes), `https://good.com@evil.com`, credentials, non-default ports (while `:443` is fine because the
parser drops it), trailing-dot hosts, and returning the parser's normalised `href`. Substring checks on the
raw input fail many of these.

**notes-authz** (web-security). Starter is a working but insecure API. Needs an auth dependency with
`WWW-Authenticate: Bearer` on 401, mass-assignment protection (`extra="forbid"` or equivalent; `owner`/`id`
in POST or PATCH -> 422), object-level authorisation where unreadable notes are indistinguishable from
missing ones (same 404 body), 403 only for callers who can see the note, admins read/delete but cannot
edit, and list filtering by readability before the `owner` filter.

**pool-concurrency-bugs** (debugging, Node). Bugs in the starter: results pushed in completion order;
no rejection handler (unhandled rejection, promise never settles); synchronous return values or throws
break `.then`; the launch loop ignores the end of the array (fn called with `undefined`, and in fact a
runaway stream of extra calls); `limit` not validated (0 hangs). The fix must also stop launching new work
after the first failure and ignore later errors without leaving them unhandled. Note: the starter's
runaway loop makes the starter run slow (about 2 minutes) before it fails; this does not affect a correct
solution.

**latency-report-bugs** (debugging, Python). Bugs: `part.split("=")` fails on query strings (the
ValueError is swallowed so those lines are silently counted as skipped); `raw.endswith("s")` is also true
for `"12.5ms"`, so the seconds branch is taken for everything and seconds are never multiplied by 1000
(`rstrip("ms")` strips characters, not a suffix); nearest-rank percentile is off by one; mutable default
argument accumulates across calls. Each is described by its symptom in the prompt.

**linecount-cli-args** (plain). `--min-length=N`, `--` terminator, unknown options -> exit 2 with an exact
stderr message and empty stdout, validation of the option value including a missing value at the end,
no input files. Options after file names are still options.

**markdown-toc** (plain). ATX heading recognition (max 3 leading spaces, 1-6 `#`, required space/tab),
closing `#` sequences (but `C#` is kept), fenced code blocks with tildes vs backticks and longer fences,
fences closed only by a bare fence line, GitHub-style slugs keeping Unicode letters, duplicate suffixes,
indentation relative to the minimum level.

**ini-to-json** (plain). Split at whichever of `=`/`:` comes first; quoted values with `\"`/`\\` escapes
kept verbatim and always strings; inline comments only after whitespace (`http://x/#top` survives); type
conversion including `+7` and `007`; dotted sections that merge on repetition; section/value conflicts in
both directions; error messages with line numbers; CLI reads UTF-8 with BOM (Windows' default encoding
would otherwise garble it) and reports errors on stderr with exit 1.

**sales-report-refactor** (plain). Behaviour-preserving refactor. The check compares `build_report` against
a hidden copy of the original on quirky inputs (header case/whitespace and column order, quoted thousands
separators, parenthesised negatives, whitespace-collapsed title-cased regions, `Unknown` default, rows
with a blank amount skipped before the date is validated, CRLF, singular "1 sale") and requires the same
exception types as the original for bad input (note `Decimal("ten")` raises `InvalidOperation`, which is
not a `ValueError`).

## Things the author was unsure about

- `pool-concurrency-bugs`: the starter takes about 2 minutes to fail because its runaway launch loop keeps
  the event loop busy; grading still terminates (per-test timeouts plus `--test-force-exit`).
- `sql-category-rollup`: the bound-parameter test uses a string `root_id`, outside the declared `int | None`
  type; raising `ValueError`/`TypeError` is accepted as well as returning `[]`.
- `markdown-toc`: slug rules are GitHub-like but simplified; only cases fully determined by the stated rules
  are checked (an ambiguous `## ##` case was deliberately left out).
- Timing-based checks (SSE heartbeats, chunked uploads, concurrency) use generous margins, but a heavily
  loaded machine could still make them flaky.

## Final verification run

| id | domain | starter exit | reference exit |
|---|---|---|---|
| sse-event-stream | nodejs-backend | 1 | 0 |
| ndjson-bulk-import | nodejs-backend | 1 | 0 |
| wrap-text-suite | js-ts-testing | 1 | 0 |
| business-days-suite | js-ts-testing | 1 | 0 |
| room-bookings-api | fastapi | 1 | 0 |
| catalog-search-api | fastapi | 1 | 0 |
| merge-ranges-suite | python-testing | 1 | 0 |
| format-bytes-suite | python-testing | 1 | 0 |
| sql-sessionize | sql | 1 | 0 |
| sql-category-rollup | sql | 1 | 0 |
| typed-emitter | typescript | 1 | 0 |
| object-path | typescript | 1 | 0 |
| safe-redirect | web-security | 1 | 0 |
| notes-authz | web-security | 1 | 0 |
| pool-concurrency-bugs | debugging | 1 | 0 |
| latency-report-bugs | debugging | 1 | 0 |
| linecount-cli-args | plain | 1 | 0 |
| markdown-toc | plain | 1 | 0 |
| ini-to-json | plain | 1 | 0 |
| sales-report-refactor | plain | 1 | 0 |

Mutation tasks: for all four, the reference suite passes on the original module, and an assertion in it kills each mutant (9, 10, 10 and 9 mutants). Every mutant also imports without error.
