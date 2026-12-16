"""Monthly sales report, printed by the finance cron job."""

import csv
import datetime
import io
from decimal import Decimal
from typing import NamedTuple


class Sale(NamedTuple):
    date: datetime.date
    region: str
    amount: Decimal


def _parse_amount(text: str) -> Decimal:
    if text.startswith("(") and text.endswith(")"):
        return -Decimal(text[1:-1])
    return Decimal(text)


def parse_sales(csv_text):
    rows = list(csv.reader(io.StringIO(csv_text)))
    header = [h.strip().lower() for h in rows[0]]
    i_date = header.index("date")
    i_region = header.index("region")
    i_amount = header.index("amount")

    sales = []
    for row in rows[1:]:
        if not row or not "".join(row).strip():
            continue
        amount_text = row[i_amount].strip().replace(",", "")
        if amount_text == "":
            continue
        amount = _parse_amount(amount_text)
        date = datetime.date.fromisoformat(row[i_date].strip())
        region = " ".join(row[i_region].split()).title() or "Unknown"
        sales.append(Sale(date, region, amount))
    return sales


def totals_by_region(sales):
    totals = {}
    for sale in sales:
        totals[sale.region] = totals.get(sale.region, Decimal("0")) + sale.amount
    return {region: totals[region] for region in sorted(totals)}


def render_report(totals, sale_count):
    lines = ["SALES REPORT", "=" * 32]
    for region in sorted(totals):
        lines.append(f"{region:<20}{totals[region]:>12,.2f}")
    lines.append("-" * 32)
    grand = sum(totals.values(), Decimal("0"))
    lines.append(f"{'TOTAL':<20}{grand:>12,.2f}")
    lines.append(f"{sale_count} sale" + ("" if sale_count == 1 else "s"))
    return "\n".join(lines) + "\n"


def build_report(csv_text):
    sales = parse_sales(csv_text)
    return render_report(totals_by_region(sales), len(sales))


if __name__ == "__main__":
    import sys

    sys.stdout.write(build_report(sys.stdin.read()))
