import pytest

from ttl_cache import TTLCache


class FakeClock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t

    def advance(self, dt):
        self.t += dt


@pytest.fixture
def clock():
    return FakeClock()


# Rule 1

@pytest.mark.parametrize("maxsize", [0, -1, 1.5, "2"])
def test_invalid_maxsize(maxsize, clock):
    with pytest.raises(ValueError):
        TTLCache(maxsize, 10, clock=clock)


@pytest.mark.parametrize("ttl", [0, -1, -0.5])
def test_invalid_ttl(ttl, clock):
    with pytest.raises(ValueError):
        TTLCache(2, ttl, clock=clock)


def test_minimal_valid_arguments(clock):
    c = TTLCache(1, 0.001, clock=clock)
    c.set("a", 1)
    assert c.get("a") == 1


# Rule 2

def test_replace_resets_age(clock):
    c = TTLCache(5, 10, clock=clock)
    c.set("a", 1)
    clock.advance(8)
    c.set("a", 2)
    clock.advance(8)  # 16s after first set, 8s after replace
    assert c.get("a") == 2


def test_replace_makes_most_recently_used(clock):
    c = TTLCache(2, 100, clock=clock)
    c.set("a", 1)
    c.set("b", 2)
    c.set("a", 10)  # a becomes MRU, b is LRU
    c.set("c", 3)   # evicts b
    assert "b" not in c
    assert c.get("a") == 10
    assert c.get("c") == 3


def test_replace_in_full_cache_does_not_evict(clock):
    c = TTLCache(2, 100, clock=clock)
    c.set("a", 1)
    c.set("b", 2)
    c.set("b", 3)
    assert c.get("a") == 1 and c.get("b") == 3
    assert len(c) == 2


# Rule 3

def test_get_missing_returns_default(clock):
    c = TTLCache(2, 10, clock=clock)
    assert c.get("nope") is None
    assert c.get("nope", "dflt") == "dflt"


def test_get_expired_returns_default(clock):
    c = TTLCache(2, 10, clock=clock)
    c.set("a", 1)
    clock.advance(11)
    assert c.get("a", "gone") == "gone"
    assert c.get("a") is None


def test_get_refreshes_recency(clock):
    c = TTLCache(2, 100, clock=clock)
    c.set("a", 1)
    c.set("b", 2)
    assert c.get("a") == 1  # a MRU, b LRU
    c.set("c", 3)
    assert "b" not in c
    assert "a" in c and "c" in c


def test_get_does_not_extend_lifetime(clock):
    c = TTLCache(2, 10, clock=clock)
    c.set("a", 1)
    clock.advance(9)
    assert c.get("a") == 1
    clock.advance(1)  # exactly t + ttl
    assert c.get("a") is None


def test_falsy_values_are_stored(clock):
    c = TTLCache(3, 10, clock=clock)
    c.set("z", 0)
    c.set("n", None)
    assert c.get("z", "d") == 0
    assert c.get("n", "d") is None
    assert "n" in c


# Rule 4

def test_expiry_boundary_is_inclusive(clock):
    c = TTLCache(3, 10, clock=clock)
    c.set("a", 1)
    clock.advance(9.75)
    assert "a" in c
    assert len(c) == 1
    clock.advance(0.25)  # == t + ttl
    assert "a" not in c
    assert len(c) == 0
    assert c.get("a", "x") == "x"


def test_expiry_boundary_pop(clock):
    c = TTLCache(3, 10, clock=clock)
    c.set("a", 1)
    clock.advance(10)
    assert c.pop("a", "x") == "x"


def test_expiry_boundary_frees_capacity(clock):
    c = TTLCache(2, 10, clock=clock)
    c.set("a", 1)
    c.set("b", 2)
    clock.advance(5)
    c.get("a")  # a MRU
    clock.advance(5)  # both are exactly at t + ttl -> expired
    c.set("c", 3)
    assert len(c) == 1


# Rule 5

def test_full_cache_purges_expired_before_evicting_lru(clock):
    c = TTLCache(2, 10, clock=clock)
    c.set("a", 1)            # expires at 10
    clock.advance(5)
    c.set("b", 2)            # expires at 15
    clock.advance(1)
    assert c.get("a") == 1   # a MRU, b LRU
    clock.advance(5)         # t=11: a expired, b live
    c.set("c", 3)
    assert c.get("b") == 2, "the live LRU entry must survive when an expired entry can be purged"
    assert c.get("c") == 3


def test_evicts_lru_when_no_expired(clock):
    c = TTLCache(3, 100, clock=clock)
    for k in "abc":
        c.set(k, k)
    c.get("a")
    c.get("b")
    c.set("d", "d")
    assert "c" not in c
    assert all(k in c for k in "abd")
    assert len(c) == 3


# Rule 6

def test_len_and_contains_ignore_expired(clock):
    c = TTLCache(5, 10, clock=clock)
    c.set("a", 1)
    clock.advance(5)
    c.set("b", 2)
    assert len(c) == 2
    clock.advance(6)
    assert len(c) == 1
    assert "a" not in c
    assert "b" in c


def test_contains_does_not_change_recency(clock):
    c = TTLCache(2, 100, clock=clock)
    c.set("a", 1)
    c.set("b", 2)
    assert "a" in c  # must not make a MRU
    c.set("c", 3)
    assert "a" not in c
    assert "b" in c


# Rule 7

def test_pop_live(clock):
    c = TTLCache(2, 10, clock=clock)
    c.set("a", 1)
    assert c.pop("a") == 1
    assert "a" not in c
    assert len(c) == 0


def test_pop_missing_raises_keyerror(clock):
    c = TTLCache(2, 10, clock=clock)
    with pytest.raises(KeyError):
        c.pop("nope")
    assert c.pop("nope", None) is None
    assert c.pop("nope", 5) == 5


def test_pop_expired(clock):
    c = TTLCache(2, 10, clock=clock)
    c.set("a", 1)
    clock.advance(20)
    with pytest.raises(KeyError):
        c.pop("a")
    c.set("b", 2)
    clock.advance(20)
    assert c.pop("b", "dflt") == "dflt"
