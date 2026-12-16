"""Effective-dated product prices on SQLite (schema in schema.sql).

Every function takes an open sqlite3.Connection.

Rules:
 1. prices_as_of(conn, day, currency="USD") -> list[tuple[str, int | None]]
    One (sku, amount_cents) tuple per product, sorted by sku. The applicable price is the
    row in that currency with the greatest effective_from that is <= day; if several rows
    share that effective_from, the one with the highest id wins. A product with no
    applicable price is listed with None.
 2. `day` arguments may be a 'YYYY-MM-DD' string or a datetime.date.
 3. price_history(conn, sku, currency="USD") -> list[dict]
    Oldest first, one dict per distinct effective_from:
    {"effective_from": str, "amount_cents": int, "change_cents": int | None}.
    Rows sharing an effective_from collapse to the one with the highest id. change_cents is
    amount_cents minus the previous entry's amount_cents (None for the first entry).
    Unknown sku -> LookupError. A known sku without prices in that currency -> [].
 4. set_price(conn, sku, day, amount_cents, currency="USD") -> int
    Inserts a price row and returns its id. Raises ValueError if amount_cents is not an int
    greater than 0 (bool is not accepted), if day is not a real calendar date written exactly
    as YYYY-MM-DD (or a datetime.date), or if currency is not three uppercase ASCII letters.
    Raises LookupError for an unknown sku.
 5. Values are always passed as bound parameters, never formatted into the SQL text.
"""
import datetime as _dt
import re
import sqlite3
from pathlib import Path

SCHEMA = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)


def _day_text(day) -> str:
    if isinstance(day, _dt.datetime):
        raise ValueError("day must be a date, not a datetime")
    if isinstance(day, _dt.date):
        return day.isoformat()
    if isinstance(day, str) and _DAY_RE.match(day):
        try:
            return _dt.date.fromisoformat(day).isoformat()
        except ValueError:
            pass
    raise ValueError(f"invalid day: {day!r}")


def _product_id(conn, sku):
    row = conn.execute("SELECT id FROM products WHERE sku = ?", (sku,)).fetchone()
    if row is None:
        raise LookupError(f"unknown sku: {sku!r}")
    return row[0]


def prices_as_of(conn, day, currency="USD"):
    sql = """
        WITH ranked AS (
            SELECT product_id, amount_cents,
                   ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY effective_from DESC, id DESC) AS rn
            FROM prices
            WHERE currency = ? AND effective_from <= ?
        )
        SELECT p.sku, r.amount_cents
        FROM products p
        LEFT JOIN ranked r ON r.product_id = p.id AND r.rn = 1
        ORDER BY p.sku
    """
    return [(sku, amount) for sku, amount in conn.execute(sql, (currency, _day_text(day)))]


def price_history(conn, sku, currency="USD"):
    product_id = _product_id(conn, sku)
    sql = """
        WITH daily AS (
            SELECT effective_from, amount_cents,
                   ROW_NUMBER() OVER (PARTITION BY effective_from ORDER BY id DESC) AS rn
            FROM prices
            WHERE product_id = ? AND currency = ?
        )
        SELECT effective_from, amount_cents,
               amount_cents - LAG(amount_cents) OVER (ORDER BY effective_from) AS change_cents
        FROM daily
        WHERE rn = 1
        ORDER BY effective_from
    """
    return [
        {"effective_from": eff, "amount_cents": amount, "change_cents": change}
        for eff, amount, change in conn.execute(sql, (product_id, currency))
    ]


def set_price(conn, sku, day, amount_cents, currency="USD"):
    if isinstance(amount_cents, bool) or not isinstance(amount_cents, int) or amount_cents <= 0:
        raise ValueError(f"amount_cents must be a positive int, got {amount_cents!r}")
    day_text = _day_text(day)
    if not isinstance(currency, str) or not _CURRENCY_RE.match(currency):
        raise ValueError(f"invalid currency: {currency!r}")
    product_id = _product_id(conn, sku)
    cur = conn.execute(
        "INSERT INTO prices (product_id, currency, effective_from, amount_cents) VALUES (?, ?, ?, ?)",
        (product_id, currency, day_text, amount_cents),
    )
    return cur.lastrowid
