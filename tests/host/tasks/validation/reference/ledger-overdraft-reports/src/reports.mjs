// Ledger reports. Each function takes a node:sqlite DatabaseSync.

const plain = (rows) => rows.map((row) => ({ ...row }));

const FIRST_OVERDRAFTS = `
WITH running AS (
  SELECT t.account_id AS accountId,
         a.name       AS name,
         t.id         AS transactionId,
         t.posted_at  AS postedAt,
         a.opening_balance + SUM(t.amount) OVER (
           PARTITION BY t.account_id
           ORDER BY t.posted_at, t.id
           ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
         ) AS balance
  FROM transactions t
  JOIN accounts a ON a.id = t.account_id
),
negative AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY accountId ORDER BY postedAt, transactionId) AS rn
  FROM running
  WHERE balance < 0
)
SELECT accountId, name, transactionId, postedAt, balance
FROM negative
WHERE rn = 1
ORDER BY accountId`;

const DORMANT = `
SELECT a.id   AS accountId,
       a.name AS name,
       (SELECT MAX(t.posted_at) FROM transactions t
         WHERE t.account_id = a.id AND t.posted_at < :asOf) AS lastActivity
FROM accounts a
WHERE a.opened_on <= date(:asOf, '-90 days')
  AND NOT EXISTS (
    SELECT 1 FROM transactions t
    WHERE t.account_id = a.id
      AND t.posted_at >= date(:asOf, '-90 days')
      AND t.posted_at < :asOf
  )
ORDER BY lastActivity IS NOT NULL, lastActivity, accountId`;

const MONTHLY = `
WITH RECURSIVE
bounds AS (
  SELECT MIN(substr(posted_at, 1, 7)) AS first_month,
         MAX(substr(posted_at, 1, 7)) AS last_month
  FROM transactions WHERE account_id = :accountId
),
months(month) AS (
  SELECT first_month FROM bounds WHERE first_month IS NOT NULL
  UNION ALL
  SELECT strftime('%Y-%m', months.month || '-01', '+1 month')
  FROM months, bounds
  WHERE months.month < bounds.last_month
),
agg AS (
  SELECT substr(posted_at, 1, 7) AS month,
         SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END)  AS credits,
         SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END) AS debits
  FROM transactions WHERE account_id = :accountId
  GROUP BY substr(posted_at, 1, 7)
)
SELECT m.month AS month,
       COALESCE(agg.credits, 0) AS credits,
       COALESCE(agg.debits, 0)  AS debits,
       COALESCE(agg.credits, 0) - COALESCE(agg.debits, 0) AS net,
       (SELECT opening_balance FROM accounts WHERE id = :accountId)
         + SUM(COALESCE(agg.credits, 0) - COALESCE(agg.debits, 0)) OVER (ORDER BY m.month) AS closingBalance
FROM months m
LEFT JOIN agg ON agg.month = m.month
ORDER BY m.month`;

export function firstOverdrafts(db) {
  return plain(db.prepare(FIRST_OVERDRAFTS).all());
}

export function dormantAccounts(db, asOf) {
  return plain(db.prepare(DORMANT).all({ asOf }));
}

export function monthlySummary(db, accountId) {
  return plain(db.prepare(MONTHLY).all({ accountId }));
}
