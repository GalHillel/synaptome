"""Small text helpers for the blog.

slugify(text, max_length=60) -> str

Rules:
 1. text must be a str (TypeError otherwise); max_length must be an int >= 1 (ValueError
    otherwise).
 2. These letters are transliterated first: "ß" -> "ss", "æ" -> "ae", "Æ" -> "AE",
    "œ" -> "oe", "Œ" -> "OE", "ø" -> "o", "Ø" -> "O", "đ" -> "d", "Đ" -> "D", "ł" -> "l",
    "Ł" -> "L".
 3. Then the text is NFKD-normalized and combining marks are dropped, so accented letters
    lose their accents ("Crème Brûlée" -> "creme-brulee") and compatibility characters are
    expanded (the "ﬁ" ligature becomes "fi", "①" becomes "1").
 4. The result is lowercased.
 5. Apostrophes (' and ’) are removed without leaving a separator: "Don't stop" -> "dont-stop".
 6. Every run of other characters that are not ASCII letters or digits becomes a single
    "-". The slug never starts or ends with "-".
 7. If the slug is longer than max_length, it is cut at the last "-" that keeps it within
    max_length, so no word is split; if its first word alone is longer than max_length,
    it is cut to exactly max_length characters. A cut slug never ends with "-".
 8. If nothing is left, the result is "n-a".
"""

import re
import unicodedata

_TRANSLITERATE = str.maketrans({
    "ß": "ss", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "ø": "o", "Ø": "O",
    "đ": "d", "Đ": "D", "ł": "l", "Ł": "L",
})
_APOSTROPHES = re.compile("['’]")
_NON_ALNUM = re.compile(r"[^a-z0-9]+")


def slugify(text, max_length=60):
    if not isinstance(text, str):
        raise TypeError("text must be a str")
    if not isinstance(max_length, int) or max_length < 1:
        raise ValueError("max_length must be an int >= 1")
    value = text.translate(_TRANSLITERATE)
    value = unicodedata.normalize("NFKD", value)
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    value = value.lower()
    value = _APOSTROPHES.sub("", value)
    value = _NON_ALNUM.sub("-", value).strip("-")
    if len(value) > max_length:
        cut = value.rfind("-", 0, max_length + 1)
        value = value[:cut] if cut > 0 else value[:max_length].rstrip("-")
    return value or "n-a"
