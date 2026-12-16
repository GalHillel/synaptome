"""Latency summary for the API gateway access log.

Each log line looks like:

    2024-05-01T10:00:00Z client=203.0.113.9 method=GET path=/api/items?page=2 status=200 dur=12.5ms

Fields after the timestamp are space-separated key=value pairs (values contain no spaces).
`dur` is a number followed by a unit: "ms" (milliseconds) or "s" (seconds).

summarize(lines) returns:

    {
        "count": <number of parsed lines>,
        "skipped": <number of non-blank lines that could not be parsed>,
        "by_path": {
            <path without query string>: {"count": n, "p50": ms, "p95": ms, "max": ms},
            ...
        },
    }

Rules:
 1. Blank lines are ignored (neither counted nor skipped). A line is skipped when it lacks
    `path` or `dur`, or `dur` is not a number followed by "ms" or "s".
 2. Durations are reported in milliseconds as floats ("1.2s" -> 1200.0).
 3. Paths are grouped without their query string ("/api/items?page=2" -> "/api/items").
 4. Percentiles use the nearest-rank method: for n sorted values, the p-th percentile is the value
    at 1-based rank ceil(p / 100 * n). E.g. for 20 values, p95 is the 19th smallest value.
 5. Every call to summarize() is independent of previous calls.
"""

import re

_DUR = re.compile(r"^(\d+(?:\.\d+)?)(ms|s)$")


def parse_line(line):
    parts = line.split()
    if len(parts) < 2:
        return None
    fields = {}
    for part in parts[1:]:
        key, sep, value = part.partition("=")
        if not sep:
            return None
        fields[key] = value
    if "path" not in fields or "dur" not in fields:
        return None
    raw = fields["dur"]
    if not _DUR.match(raw):
        return None
    number, unit = _DUR.match(raw).groups()
    ms = float(number) if unit == "ms" else float(number) * 1000
    return {"path": fields["path"].split("?")[0], "ms": ms}


def percentile(sorted_values, p):
    n = len(sorted_values)
    rank = max(1, -(-p * n // 100))  # ceil(p * n / 100) in exact integer arithmetic
    return sorted_values[rank - 1]


def summarize(lines):
    groups = {}
    count = 0
    skipped = 0
    for line in lines:
        if not line.strip():
            continue
        try:
            entry = parse_line(line)
        except ValueError:
            entry = None
        if entry is None:
            skipped += 1
            continue
        count += 1
        groups.setdefault(entry["path"], []).append(entry["ms"])
    by_path = {}
    for path, values in groups.items():
        values = sorted(values)
        by_path[path] = {
            "count": len(values),
            "p50": percentile(values, 50),
            "p95": percentile(values, 95),
            "max": values[-1],
        }
    return {"count": count, "skipped": skipped, "by_path": by_path}
