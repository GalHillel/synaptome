"""Login streak report (see the task description)."""
import sqlite3

_SQL = """
WITH local_days AS (
    SELECT DISTINCT
           l.user_id,
           date(l.at, printf('%+d minutes', u.utc_offset_minutes)) AS day
    FROM logins l
    JOIN users u ON u.id = l.user_id
),
islands AS (
    SELECT user_id,
           day,
           julianday(day) - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY day) AS grp
    FROM local_days
),
runs AS (
    SELECT user_id,
           COUNT(*) AS length,
           MIN(day) AS start,
           MAX(day) AS end_day
    FROM islands
    GROUP BY user_id, grp
),
best AS (
    SELECT user_id, length, start, end_day,
           ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY length DESC, start ASC) AS pick
    FROM runs
)
SELECT b.user_id, u.name, b.length, b.start, b.end_day
FROM best b
JOIN users u ON u.id = b.user_id
WHERE b.pick = 1
ORDER BY b.length DESC, b.user_id ASC
"""


def longest_streaks(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(_SQL).fetchall()
    return [
        {"user_id": int(r[0]), "name": r[1], "length": int(r[2]), "start": r[3], "end": r[4]}
        for r in rows
    ]
