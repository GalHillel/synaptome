# How this team writes up a data incident

- The first line is `DI-<severity>-<yyyymmdd>`, severity S1 to S4. S1 is lost or wrong customer data, S2 is late customer
  data, S3 is wrong internal data, S4 is anything else.
- The second line is one sentence that starts with "Impact:" and has a number of rows or customers in it. If the number is
  not known, it says "Impact: unknown, counting" and never an estimate.
- Then the headings, in this order: `Detected by`, `Window`, `Backfill`, `Guard`.
- `Window` gives start and end in UTC as `2026-03-01T04:10Z / 2026-03-01T06:00Z`. Local times are converted.
- `Backfill` says "none", or names the job and the partition range.
- `Guard` names one check that would have caught it. "Be more careful" is not a guard.
- No names of people anywhere. A role is fine.
