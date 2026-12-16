import pytest

from intervals import merge_ranges, total_covered


def test_rule1_start_after_end_raises():
    with pytest.raises(ValueError):
        merge_ranges([(1, 2), (5, 3)])
    with pytest.raises(ValueError):
        total_covered([(2, 1)])


def test_rule1_single_point_range_is_valid():
    assert merge_ranges([(4, 4)]) == [(4, 4)]
    assert total_covered([(4, 4)]) == 1


def test_rule2_result_sorted_by_start():
    assert merge_ranges([(10, 12), (1, 2), (5, 6)]) == [(1, 2), (5, 6), (10, 12)]


def test_rule3_overlapping_ranges_merge():
    assert merge_ranges([(1, 5), (3, 8)]) == [(1, 8)]
    assert merge_ranges([(3, 8), (1, 5)]) == [(1, 8)]


def test_rule4_adjacent_ranges_merge():
    assert merge_ranges([(1, 3), (4, 6)]) == [(1, 6)]
    assert merge_ranges([(4, 6), (1, 3)]) == [(1, 6)]


def test_rule4_gap_keeps_ranges_separate():
    assert merge_ranges([(1, 3), (5, 6)]) == [(1, 3), (5, 6)]


def test_rule5_contained_range_does_not_shrink():
    assert merge_ranges([(1, 10), (2, 3)]) == [(1, 10)]
    assert merge_ranges([(1, 10), (2, 3), (11, 12)]) == [(1, 12)]


def test_rule6_returns_tuples_and_does_not_modify_input():
    data = [(5, 6), (1, 3)]
    result = merge_ranges(data)
    assert result == [(1, 3), (5, 6)]
    assert all(type(r) is tuple for r in result)
    assert data == [(5, 6), (1, 3)]
    assert result is not data


def test_rule7_empty_input():
    assert merge_ranges([]) == []


def test_rule8_total_covered():
    assert total_covered([(1, 3), (2, 5)]) == 5
    assert total_covered([(1, 3), (5, 6)]) == 5
    assert total_covered([]) == 0
    assert total_covered([(0, 9), (3, 4)]) == 10
