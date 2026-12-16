"""Convert our legacy .ini service configs to JSON.

Usage: python ini2json.py PATH
"""

import json
import re
import sys

_INT = re.compile(r"[+-]?\d+")


def _parse_quoted(raw: str, lineno: int) -> str:
    # raw starts with '"'
    out = []
    i = 1
    while i < len(raw):
        c = raw[i]
        if c == "\\" and i + 1 < len(raw) and raw[i + 1] in ('"', "\\"):
            out.append(raw[i + 1])
            i += 2
            continue
        if c == '"':
            rest = raw[i + 1 :].strip()
            if rest and rest[0] not in ";#":
                raise ValueError(f"line {lineno}: unexpected text after closing quote: {rest!r}")
            return "".join(out)
        out.append(c)
        i += 1
    raise ValueError(f"line {lineno}: unterminated quoted value")


def _convert(value: str):
    lowered = value.lower()
    if lowered == "true":
        return True
    if lowered == "false":
        return False
    if _INT.fullmatch(value):
        return int(value)
    return value


def _parse_value(raw: str, lineno: int):
    if raw.startswith('"'):
        return _parse_quoted(raw, lineno)
    m = re.search(r"\s[;#]", raw)
    if m:
        raw = raw[: m.start()]
    return _convert(raw.strip())


def parse_ini(text: str) -> dict:
    root: dict = {}
    current = root
    for lineno, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if not stripped or stripped[0] in ";#":
            continue
        if stripped.startswith("["):
            if not stripped.endswith("]"):
                raise ValueError(f"line {lineno}: section header without closing ']'")
            parts = [p.strip() for p in stripped[1:-1].strip().split(".")]
            if any(not p for p in parts):
                raise ValueError(f"line {lineno}: empty section name")
            node = root
            for part in parts:
                child = node.setdefault(part, {})
                if not isinstance(child, dict):
                    raise ValueError(f"line {lineno}: section [{'.'.join(parts)}] conflicts with value {part!r}")
                node = child
            current = node
            continue
        positions = [p for p in (stripped.find("="), stripped.find(":")) if p != -1]
        if not positions:
            raise ValueError(f"line {lineno}: expected 'key = value', a [section] or a comment")
        split = min(positions)
        key = stripped[:split].strip()
        if not key:
            raise ValueError(f"line {lineno}: empty key")
        value = _parse_value(stripped[split + 1 :].strip(), lineno)
        if isinstance(current.get(key), dict):
            raise ValueError(f"line {lineno}: key {key!r} conflicts with a section of the same name")
        current[key] = value
    return root


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: python ini2json.py PATH", file=sys.stderr)
        return 2
    with open(argv[0], encoding="utf-8-sig") as fh:
        text = fh.read()
    try:
        result = parse_ini(text)
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
