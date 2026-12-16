import pytest

from semver import compare, parse


# Rule 1 / 2: parsing

@pytest.mark.parametrize("v", [
    "0.0.0", "1.2.3", "10.20.30", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-0.3.7",
    "1.0.0-x.7.z.92", "1.0.0-x-y-z.--", "1.0.0+20130313144700", "1.0.0-beta+exp.sha.5114f85",
    "1.0.0+21AF26D3----117B344092BD", "1.0.0-0A.is.legal",
])
def test_valid_versions_parse(v):
    parse(v)


def test_parse_fields():
    p = parse("1.22.333-rc.1+build.7")
    assert (p.major, p.minor, p.patch) == (1, 22, 333)
    assert p.prerelease == ("rc", "1")
    assert p.build == ("build", "7")


@pytest.mark.parametrize("v", [
    "1.2", "1", "1.2.3.4", "", "01.2.3", "1.02.3", "1.2.03", "1.2.3-", "1.2.3+",
    "1.2.3-01", "1.2.3-alpha.01", "1.2.3-alpha..1", "1.2.3-alpha_1", "v1.2.3", "V1.2.3",
    " 1.2.3", "1.2.3 ", "1.2.3-+b", "-1.2.3",
])
def test_invalid_versions_raise_valueerror(v):
    with pytest.raises(ValueError):
        parse(v)
    with pytest.raises(ValueError):
        compare(v, "1.0.0")


@pytest.mark.parametrize("v", [None, 1, 1.2, b"1.2.3", ["1", "2", "3"]])
def test_non_string_raises_valueerror(v):
    with pytest.raises(ValueError):
        parse(v)


# Rule 3: core numeric

@pytest.mark.parametrize("a,b", [
    ("1.0.0", "2.0.0"), ("2.0.0", "2.1.0"), ("2.1.0", "2.1.1"),
    ("9.0.0", "10.0.0"), ("1.9.0", "1.10.0"), ("1.0.9", "1.0.10"), ("1.99.99", "2.0.0"),
])
def test_core_numeric_order(a, b):
    assert compare(a, b) == -1
    assert compare(b, a) == 1


def test_exact_return_values():
    assert compare("3.0.0", "1.0.0") == 1
    assert compare("1.0.0", "3.0.0") == -1
    assert compare("1.5.0", "1.1.0") == 1
    assert compare("1.0.9", "1.0.2") == 1
    assert compare("1.0.0", "1.0.0") == 0
    for a, b in [("10.0.0", "2.0.0"), ("0.0.1", "7.3.2")]:
        assert compare(a, b) in (-1, 1)
        assert compare(a, b) == -compare(b, a)


# Rule 4

def test_prerelease_lower_than_release():
    assert compare("1.0.0-rc.1", "1.0.0") == -1
    assert compare("1.0.0", "1.0.0-alpha") == 1
    assert compare("1.0.0-alpha", "0.9.9") == 1


# Rule 5: the SemVer spec example chain

CHAIN = [
    "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta",
    "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0",
]


@pytest.mark.parametrize("i", range(len(CHAIN) - 1))
def test_spec_precedence_chain(i):
    assert compare(CHAIN[i], CHAIN[i + 1]) == -1
    assert compare(CHAIN[i + 1], CHAIN[i]) == 1


def test_numeric_identifiers_numeric():
    assert compare("1.0.0-beta.2", "1.0.0-beta.11") == -1
    assert compare("1.0.0-9", "1.0.0-10") == -1


def test_numeric_lower_than_alphanumeric():
    assert compare("1.0.0-1", "1.0.0-a") == -1
    assert compare("1.0.0-alpha.1", "1.0.0-alpha.a") == -1
    assert compare("1.0.0-999", "1.0.0-0a") == -1
    assert compare("1.0.0-a", "1.0.0-1") == 1


def test_alphanumeric_ascii_order():
    assert compare("1.0.0-Beta", "1.0.0-alpha") == -1
    assert compare("1.0.0-alpha", "1.0.0-Beta") == 1
    assert compare("1.0.0-RC", "1.0.0-rc") == -1
    assert compare("1.0.0-a-b", "1.0.0-a.b") == 1  # '-' (45) vs end of identifier: "a-b" > "a"


def test_fewer_identifiers_lower():
    assert compare("1.0.0-alpha", "1.0.0-alpha.1") == -1
    assert compare("1.0.0-alpha.1.2", "1.0.0-alpha.1") == 1


def test_equal_prereleases():
    assert compare("1.0.0-alpha.1", "1.0.0-alpha.1") == 0


# Rule 6

def test_build_metadata_ignored():
    assert compare("1.0.0+a", "1.0.0+b") == 0
    assert compare("1.0.0+b", "1.0.0+a") == 0
    assert compare("1.0.0", "1.0.0+zzz") == 0
    assert compare("1.0.0-rc.1+1", "1.0.0-rc.1+2") == 0
    assert compare("1.0.0-rc.1+999", "1.0.0") == -1
