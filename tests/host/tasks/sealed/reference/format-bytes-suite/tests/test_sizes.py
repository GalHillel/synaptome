import pytest

from sizes import format_bytes


@pytest.mark.parametrize("bad", [True, False, 1.5, "10", None])
def test_rule1_non_int_raises_type_error(bad):
    with pytest.raises(TypeError):
        format_bytes(bad)


@pytest.mark.parametrize(
    "n, expected",
    [(0, "0 B"), (999, "999 B"), (-5, "-5 B"), (-999, "-999 B")],
)
def test_rule3_small_values_in_bytes(n, expected):
    assert format_bytes(n) == expected


def test_rule2_rule3_threshold_is_the_base():
    assert format_bytes(1000) == "1 kB"
    assert format_bytes(1000, binary=True) == "1000 B"
    assert format_bytes(1023, binary=True) == "1023 B"
    assert format_bytes(1024, binary=True) == "1 KiB"


@pytest.mark.parametrize(
    "n, expected",
    [(1500, "1.5 kB"), (2_500_000, "2.5 MB"), (3 * 10**9, "3 GB"), (7 * 10**12, "7 TB"), (10**15, "1 PB")],
)
def test_rule2_rule4_si_units(n, expected):
    assert format_bytes(n) == expected


@pytest.mark.parametrize(
    "n, expected",
    [(1536, "1.5 KiB"), (10240, "10 KiB"), (1024**2, "1 MiB"), (5 * 1024**3, "5 GiB"), (1024**5, "1 PiB")],
)
def test_rule2_binary_units(n, expected):
    assert format_bytes(n, binary=True) == expected


def test_rule4_half_rounds_away_from_zero():
    assert format_bytes(1250) == "1.3 kB"
    assert format_bytes(1249) == "1.2 kB"
    assert format_bytes(1350) == "1.4 kB"
    assert format_bytes(-1250) == "-1.3 kB"


def test_rule5_trailing_zero_dropped():
    assert format_bytes(1000) == "1 kB"
    assert format_bytes(1040) == "1 kB"
    assert format_bytes(12_000_000) == "12 MB"


def test_rule6_carry_to_next_unit():
    assert format_bytes(999_950) == "1 MB"
    assert format_bytes(999_949) == "999.9 kB"
    assert format_bytes(1_048_575, binary=True) == "1 MiB"


def test_rule7_negative_values():
    assert format_bytes(-1500) == "-1.5 kB"
    assert format_bytes(-2048, binary=True) == "-2 KiB"
    assert format_bytes(-999_950) == "-1 MB"


def test_rule8_largest_unit_is_capped():
    assert format_bytes(5 * 10**18) == "5000 PB"
    assert format_bytes(2 * 1024**6, binary=True) == "2048 PiB"
