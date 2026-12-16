"""Inventory value report per category subtree (SQLite, schema in schema.sql)."""

import sqlite3

_SQL = """
WITH RECURSIVE
scope(id, path, depth) AS (
    SELECT id, name, 0
    FROM categories
    WHERE (:root_id IS NULL AND parent_id IS NULL) OR id = :root_id
    UNION ALL
    SELECT c.id, s.path || ' > ' || c.name, s.depth + 1
    FROM categories AS c
    JOIN scope AS s ON c.parent_id = s.id
),
closure(ancestor, descendant) AS (
    SELECT id, id FROM scope
    UNION ALL
    SELECT cl.ancestor, c.id
    FROM closure AS cl
    JOIN categories AS c ON c.parent_id = cl.descendant
)
SELECT s.id,
       s.path,
       s.depth,
       COUNT(p.id) AS product_count,
       COALESCE(SUM(p.price_cents * COALESCE(p.quantity, 0)), 0) AS stock_value_cents
FROM scope AS s
JOIN closure AS cl ON cl.ancestor = s.id
LEFT JOIN products AS p ON p.category_id = cl.descendant
GROUP BY s.id, s.path, s.depth
ORDER BY s.path
"""


def category_report(conn: sqlite3.Connection, root_id: int | None = None) -> list[tuple]:
    """Return (id, path, depth, product_count, stock_value_cents) rows. See the task description."""
    return [tuple(row) for row in conn.execute(_SQL, {"root_id": root_id}).fetchall()]
