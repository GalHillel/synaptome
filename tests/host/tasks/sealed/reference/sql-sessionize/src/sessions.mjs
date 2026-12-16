// Usage analytics: per-user session statistics computed from the raw events table.
//
// Schema (SQLite, opened with node:sqlite):
//   CREATE TABLE events (user_id TEXT NOT NULL, ts TEXT);
// `ts` is an ISO 8601 timestamp such as '2024-05-01T09:15:00Z' or '2024-05-01T11:15:00+02:00'.

// unixepoch() converts offsets to UTC and returns integer seconds, so gap comparisons and
// durations are exact (julianday() arithmetic would introduce floating-point noise).
const SQL = `
WITH e AS (
  SELECT user_id, unixepoch(ts) AS t
  FROM events
  WHERE ts IS NOT NULL
),
marked AS (
  SELECT user_id, t,
         CASE WHEN t - LAG(t) OVER (PARTITION BY user_id ORDER BY t) > :gap_seconds THEN 1 ELSE 0 END AS starts_new
  FROM e
),
numbered AS (
  -- default RANGE frame: rows with the same instant always share a session number
  SELECT user_id, t, SUM(starts_new) OVER (PARTITION BY user_id ORDER BY t) AS session_no
  FROM marked
),
per_session AS (
  SELECT user_id, session_no, MAX(t) - MIN(t) AS duration, COUNT(*) AS n
  FROM numbered
  GROUP BY user_id, session_no
)
SELECT user_id,
       COUNT(*) AS sessions,
       MAX(duration) AS longest_seconds,
       SUM(n) AS events
FROM per_session
GROUP BY user_id
ORDER BY user_id
`;

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ gapMinutes?: number }} [options]
 * @returns {{ user_id: string, sessions: number, longest_seconds: number, events: number }[]}
 */
export function sessionSummary(db, { gapMinutes = 30 } = {}) {
  const rows = db.prepare(SQL).all({ gap_seconds: gapMinutes * 60 });
  return rows.map((r) => ({
    user_id: r.user_id,
    sessions: Number(r.sessions),
    longest_seconds: Number(r.longest_seconds),
    events: Number(r.events),
  }));
}
