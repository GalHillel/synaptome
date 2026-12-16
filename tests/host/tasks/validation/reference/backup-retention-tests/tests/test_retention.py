from datetime import datetime, timedelta, timezone

import pytest

from retention import select_backups_to_keep

UTC = timezone.utc
PLUS2 = timezone(timedelta(hours=2))


def at(y, m, d, h=12, minute=0, tz=UTC):
    return datetime(y, m, d, h, minute, tzinfo=tz)


def only(**counts):
    base = {"daily": 0, "weekly": 0, "monthly": 0}
    base.update(counts)
    return base


# rule 1 -------------------------------------------------------------------

def test_naive_backup_raises_value_error():
    with pytest.raises(ValueError):
        select_backups_to_keep([datetime(2026, 3, 1, 12)], at(2026, 3, 2))


def test_naive_now_raises_value_error():
    with pytest.raises(ValueError):
        select_backups_to_keep([at(2026, 3, 1)], datetime(2026, 3, 2, 12))


def test_days_are_utc_days():
    a = at(2026, 3, 10, 1, tz=PLUS2)  # 2026-03-09 23:00 UTC
    b = at(2026, 3, 9, 12)
    c = at(2026, 3, 8, 12)
    keep = select_backups_to_keep([a, b, c], at(2026, 3, 10, 12), **only(daily=2))
    assert keep == {a, c}


# rule 2 -------------------------------------------------------------------

@pytest.mark.parametrize("counts", [{"daily": -1}, {"weekly": -1}, {"monthly": -1}, {"daily": 1.5}, {"weekly": "2"}])
def test_invalid_counts_raise_value_error(counts):
    with pytest.raises(ValueError):
        select_backups_to_keep([at(2026, 3, 1)], at(2026, 3, 2), **counts)


# rule 3 -------------------------------------------------------------------

def test_future_backups_are_ignored():
    past = at(2026, 3, 1)
    future = at(2026, 3, 5)
    keep = select_backups_to_keep([past, future], at(2026, 3, 2))
    assert keep == {past}


def test_future_backups_do_not_use_up_a_daily_slot():
    d1, d2, future = at(2026, 3, 1), at(2026, 3, 2), at(2026, 3, 3)
    keep = select_backups_to_keep([d1, d2, future], at(2026, 3, 2, 18), **only(daily=2))
    assert keep == {d1, d2}


def test_backup_exactly_at_now_counts():
    b = at(2026, 3, 2, 12)
    assert select_backups_to_keep([b], at(2026, 3, 2, 12), **only()) == {b}


# rule 4 -------------------------------------------------------------------

def test_daily_keeps_latest_backup_of_each_day():
    d2_early, d2_late = at(2026, 3, 2, 9), at(2026, 3, 2, 18)
    d3_early, d3_late = at(2026, 3, 3, 6), at(2026, 3, 3, 20)
    d1 = at(2026, 3, 1, 9)
    keep = select_backups_to_keep([d1, d2_early, d2_late, d3_early, d3_late], at(2026, 3, 4), **only(daily=2))
    assert keep == {d3_late, d2_late}


def test_daily_count_is_exact():
    days = [at(2026, 3, d) for d in range(1, 6)]
    keep = select_backups_to_keep(days, at(2026, 3, 6), **only(daily=3))
    assert keep == set(days[-3:])


def test_daily_counts_days_with_backups_not_calendar_days():
    a, b, c = at(2026, 1, 1), at(2026, 2, 1), at(2026, 3, 1)
    keep = select_backups_to_keep([a, b, c], at(2026, 3, 10), **only(daily=2))
    assert keep == {b, c}


# rule 5 -------------------------------------------------------------------

def test_weekly_distinguishes_iso_years():
    b1 = at(2025, 1, 15)  # 2025-W03
    b2 = at(2026, 1, 7)   # 2026-W02
    b3 = at(2026, 1, 14)  # 2026-W03
    keep = select_backups_to_keep([b1, b2, b3], at(2026, 1, 15), **only(weekly=3))
    assert keep == {b1, b2, b3}


def test_weekly_uses_iso_weeks_across_new_year():
    monday = at(2025, 12, 29)   # ISO 2026-W01
    thursday = at(2026, 1, 1)   # ISO 2026-W01
    sunday_before = at(2025, 12, 28)  # ISO 2025-W52
    keep = select_backups_to_keep([sunday_before, monday, thursday], at(2026, 1, 2), **only(weekly=2))
    assert keep == {thursday, sunday_before}


def test_weekly_count_is_exact():
    weekly = [at(2026, 3, 2) + timedelta(weeks=i) for i in range(6)]
    keep = select_backups_to_keep(weekly, at(2026, 5, 1), **only(weekly=4))
    assert keep == set(weekly[-4:])


# rule 6 -------------------------------------------------------------------

def test_monthly_distinguishes_years():
    old = at(2025, 3, 15)
    feb = at(2026, 2, 10)
    mar = at(2026, 3, 5)
    keep = select_backups_to_keep([old, feb, mar], at(2026, 3, 20), **only(monthly=3))
    assert keep == {old, feb, mar}


def test_monthly_keeps_latest_of_month():
    early, late, newer = at(2026, 1, 3), at(2026, 1, 28), at(2026, 2, 2)
    keep = select_backups_to_keep([early, late, newer], at(2026, 2, 3), **only(monthly=2))
    assert keep == {late, newer}


# rule 7 -------------------------------------------------------------------

def test_newest_is_always_kept():
    a, b = at(2026, 3, 1), at(2026, 3, 2)
    assert select_backups_to_keep([a, b], at(2026, 3, 3), **only()) == {b}


def test_union_of_rules():
    backups = [at(2026, 1, 10), at(2026, 2, 10), at(2026, 3, 1), at(2026, 3, 2), at(2026, 3, 3)]
    keep = select_backups_to_keep(backups, at(2026, 3, 4), daily=1, weekly=0, monthly=3)
    assert keep == {at(2026, 1, 10), at(2026, 2, 10), at(2026, 3, 3)}


# rule 8 -------------------------------------------------------------------

def test_empty_results():
    assert select_backups_to_keep([], at(2026, 3, 1)) == set()
    assert select_backups_to_keep([at(2026, 3, 5)], at(2026, 3, 1)) == set()


def test_input_untouched_and_original_objects_returned():
    a = at(2026, 3, 10, 1, tz=PLUS2)
    backups = [a, at(2026, 3, 1)]
    snapshot = list(backups)
    keep = select_backups_to_keep(backups, at(2026, 3, 11))
    assert backups == snapshot
    assert any(k is a for k in keep)
