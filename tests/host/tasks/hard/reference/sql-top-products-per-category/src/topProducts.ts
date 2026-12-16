import type { DatabaseSync } from 'node:sqlite';

export interface TopProductRow {
  category: string;
  product: string;
  revenueCents: number;
  rank: number;
}

const SQL = `
WITH revenue AS (
  SELECT p.id                               AS product_id,
         p.name                             AS product,
         COALESCE(c.name, 'Uncategorized')  AS category,
         SUM(oi.quantity * oi.unit_price_cents) AS revenue_cents
  FROM order_items oi
  JOIN orders o        ON o.id = oi.order_id
  JOIN products p      ON p.id = oi.product_id
  LEFT JOIN categories c ON c.id = p.category_id
  WHERE o.status = 'paid'
    AND o.created_at >= :from
    AND o.created_at <  :to
  GROUP BY p.id
),
ranked AS (
  SELECT category, product, revenue_cents,
         RANK() OVER (PARTITION BY category ORDER BY revenue_cents DESC) AS rnk
  FROM revenue
)
SELECT category, product, revenue_cents, rnk
FROM ranked
WHERE rnk <= :n
ORDER BY category COLLATE BINARY, rnk, product COLLATE BINARY
`;

export function topProducts(db: DatabaseSync, opts: { n: number; from: string; to: string }): TopProductRow[] {
  const { n, from, to } = opts;
  if (!Number.isInteger(n) || n < 1) throw new RangeError('n must be a positive integer');
  const rows = db.prepare(SQL).all({ from, to, n }) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    category: String(r.category),
    product: String(r.product),
    revenueCents: Number(r.revenue_cents),
    rank: Number(r.rnk),
  }));
}
