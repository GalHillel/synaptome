import pytest

from password_policy import check_password

GOOD = "Correct-Horse7"  # 14 chars, lower + upper + digit + other


def test_good_password_has_no_problems():
    assert check_password(GOOD) == []
    assert check_password(GOOD, username=None) == []


@pytest.mark.parametrize("value", [None, 12345678901234, b"Correct-Horse7", ["Correct-Horse7"]])
def test_rule1_non_str_raises_type_error(value):
    with pytest.raises(TypeError):
        check_password(value)


def test_rule2_length_minimum_boundary():
    assert check_password("Abcdefghij1!") == []  # exactly 12
    assert check_password("Abcdefghi1!") == ["too_short"]  # 11
    assert check_password("") == ["too_short", "few_classes"]


def test_rule2_length_counts_code_points():
    pw = "Ab1éèêëàâîôû"  # 12 code points
    assert len(pw) == 12
    assert "too_short" not in check_password(pw)


def test_rule3_length_maximum_boundary():
    base = "Ab1!"
    pw128 = (base * 32)
    assert len(pw128) == 128
    assert check_password(pw128) == []
    assert check_password(pw128 + "x") == ["too_long"]


def test_rule4_three_classes_required():
    assert check_password("abcdefghij12") == ["few_classes"]  # lower + digit
    assert check_password("ABCDEFGHIJ!?") == ["few_classes"]  # upper + other
    assert check_password("abcdefghij1A") == []  # lower + digit + upper
    assert check_password("abcdefghij1 ") == []  # space counts as other
    assert check_password("abcdefghijk.") == ["few_classes"]


def test_rule4_non_ascii_letters_count_as_other():
    assert check_password("abcdefghij1é") == []  # lower + digit + other(e acute)
    assert check_password("abcdefghijéè") == ["few_classes"]  # lower + other only
    assert check_password("ABCDEFGHI1ßß") == []


def test_rule5_runs_of_three():
    assert check_password("Abcdefgh1!xx") == []  # two in a row is fine
    assert check_password("Abcdefgh1!xxx") == ["repeated"]
    assert check_password("Aaaa-bcdefg12") == ["repeated"]
    assert check_password("111Abcdefgh!") == ["repeated"]
    assert check_password("Abcdefg1!xyzzz") == ["repeated"]


def test_rule6_username_case_insensitive():
    assert check_password("xxJohnDoe-7Yy", username="johndoe") == ["contains_username"]
    assert check_password("xxjohndoe-7Yy", username="JohnDoe") == ["contains_username"]
    assert check_password("Correct-Horse7", username="alice") == []


def test_rule6_short_usernames_not_checked():
    assert check_password("Wxab-cdefg123", username="ab") == []
    assert check_password("Wxab-cdefg123", username="") == []
    assert check_password("Wxabc-defg123", username="abc") == ["contains_username"]


def test_rule7_order_of_all_codes():
    assert check_password("aaab", username="aaab") == ["too_short", "few_classes", "repeated", "contains_username"]
    long_bad = "a" * 130
    assert check_password(long_bad, username="aaa") == ["too_long", "few_classes", "repeated", "contains_username"]


def test_rule7_repeated_before_username():
    assert check_password("Bobbb-Builder9", username="bobbb") == ["repeated", "contains_username"]
