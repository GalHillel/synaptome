"""Import bank statement exports (CSV) downloaded from our bank's web portal.

File format:
 - UTF-8 text, possibly starting with a byte order mark (U+FEFF). Lines end with \\n or \\r\\n.
 - Semicolon-separated. The first non-blank line is the header and contains the columns
   Date, Description, Amount and Reference, in any order (names match exactly).
 - Fields may be enclosed in double quotes; a quoted field may contain semicolons, and a
   doubled quote ("") inside it stands for one literal quote. Fields never contain newlines.
 - Date is DD.MM.YYYY. Amount uses "." as thousands separator and "," as decimal
   separator, with an optional leading "-": "-1.234,56".
 - Blank lines are ignored.

API:
 - parse_statement(text) -> list[Transaction], in file order. `date` is a datetime.date,
   `amount` is a decimal.Decimal with exactly the value written in the file, `description`
   and `reference` are stripped of surrounding whitespace.
   A malformed row raises ValueError whose message contains "line N", N being the row's
   1-based line number in the file (the header is line 1 when the file starts with it;
   blank lines count).
 - summarize(transactions) -> {"count": int, "credits": Decimal, "debits": Decimal,
   "net": Decimal}: credits is the sum of positive amounts, debits the sum of the absolute
   values of negative amounts, net = credits - debits. All three are Decimals, also for an
   empty list.
 - new_transactions(transactions, seen=None) -> list[Transaction]: the transactions whose
   reference is not in `seen` and has not appeared earlier in the same list, in order;
   their references are added to `seen`. Without a `seen` argument each call starts from
   an empty set.
"""

import csv
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

REQUIRED_COLUMNS = ("Date", "Description", "Amount", "Reference")


@dataclass(frozen=True)
class Transaction:
    date: date
    description: str
    amount: Decimal
    reference: str


def _parse_date(raw):
    return datetime.strptime(raw.strip(), "%d.%m.%Y").date()


def _parse_amount(raw):
    text = raw.strip().replace(".", "").replace(",", ".")
    try:
        value = Decimal(text)
    except InvalidOperation:
        raise ValueError(f"invalid amount: {raw!r}") from None
    if not value.is_finite():
        raise ValueError(f"invalid amount: {raw!r}")
    return value


def _split(line):
    return next(csv.reader([line], delimiter=";", quotechar='"', doublequote=True, strict=True))


def parse_statement(text):
    if text.startswith("﻿"):
        text = text[1:]
    column = None
    transactions = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            fields = _split(line)
        except csv.Error as exc:
            raise ValueError(f"line {lineno}: {exc}") from exc
        if column is None:
            column = {name.strip(): i for i, name in enumerate(fields)}
            missing = [c for c in REQUIRED_COLUMNS if c not in column]
            if missing:
                raise ValueError(f"line {lineno}: missing columns {missing}")
            continue
        try:
            transactions.append(
                Transaction(
                    date=_parse_date(fields[column["Date"]]),
                    description=fields[column["Description"]].strip(),
                    amount=_parse_amount(fields[column["Amount"]]),
                    reference=fields[column["Reference"]].strip(),
                )
            )
        except (ValueError, IndexError) as exc:
            raise ValueError(f"line {lineno}: {exc}") from exc
    return transactions


def summarize(transactions):
    credits = sum((t.amount for t in transactions if t.amount > 0), Decimal(0))
    debits = sum((-t.amount for t in transactions if t.amount < 0), Decimal(0))
    return {"count": len(transactions), "credits": credits, "debits": debits, "net": credits - debits}


def new_transactions(transactions, seen=None):
    if seen is None:
        seen = set()
    fresh = []
    for t in transactions:
        if t.reference in seen:
            continue
        seen.add(t.reference)
        fresh.append(t)
    return fresh
