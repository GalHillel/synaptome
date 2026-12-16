import datetime
from decimal import Decimal

from sales_report import Sale, build_report, parse_sales, render_report, totals_by_region

CSV = "date,region,amount\n2024-03-01,north,10.50\n2024-03-02,South,\"1,000\"\n2024-03-03,north,(0.50)\n"


def test_parse_sales():
    assert parse_sales(CSV) == [
        Sale(datetime.date(2024, 3, 1), "North", Decimal("10.50")),
        Sale(datetime.date(2024, 3, 2), "South", Decimal("1000")),
        Sale(datetime.date(2024, 3, 3), "North", Decimal("-0.50")),
    ]


def test_totals_by_region():
    totals = totals_by_region(parse_sales(CSV))
    assert totals == {"North": Decimal("10.00"), "South": Decimal("1000")}
    assert list(totals) == ["North", "South"]


def test_render_and_build_agree():
    sales = parse_sales(CSV)
    assert build_report(CSV) == render_report(totals_by_region(sales), len(sales))
    assert build_report(CSV).endswith("3 sales\n")
