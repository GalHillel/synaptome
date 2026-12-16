import base64
import binascii
import json
from datetime import datetime, timezone

from fastapi import FastAPI, HTTPException, Query, Request, Response

app = FastAPI(title="items-service")

# In-memory data store. Each item is a dict:
#   {"id": int, "title": str, "created_at": "2024-05-01T12:00:00Z"}
# Timestamps are UTC, end in "Z", and may or may not have fractional seconds.
# Other code appends to, edits and deletes from this list at any time; it is not kept sorted.
ITEMS: list[dict] = []


@app.get("/health")
def health() -> dict:
    return {"ok": True}


def _instant(ts: str) -> datetime:
    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _key(item: dict) -> tuple[datetime, int]:
    return (_instant(item["created_at"]), int(item["id"]))


def _encode_cursor(item: dict) -> str:
    dt, item_id = _key(item)
    raw = json.dumps([dt.isoformat(), item_id], separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, int]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        ts, item_id = json.loads(raw)
        if not isinstance(ts, str) or not isinstance(item_id, int) or isinstance(item_id, bool):
            raise ValueError("bad cursor shape")
        dt = datetime.fromisoformat(ts)
        if dt.tzinfo is None:
            raise ValueError("naive timestamp")
        return (dt.astimezone(timezone.utc), item_id)
    except (ValueError, TypeError, UnicodeError, binascii.Error, json.JSONDecodeError):
        raise HTTPException(status_code=400, detail="invalid cursor")


@app.get("/items")
def list_items(
    request: Request,
    response: Response,
    limit: int = Query(20, ge=1, le=100),
    cursor: str | None = None,
) -> dict:
    after = _decode_cursor(cursor) if cursor is not None else None
    ordered = sorted(list(ITEMS), key=_key, reverse=True)
    if after is not None:
        ordered = [it for it in ordered if _key(it) < after]
    page = ordered[: limit + 1]
    has_more = len(page) > limit
    page = page[:limit]
    next_cursor = _encode_cursor(page[-1]) if has_more and page else None
    if next_cursor is not None:
        url = request.url.remove_query_params("cursor").include_query_params(limit=limit, cursor=next_cursor)
        response.headers["Link"] = f'<{url}>; rel="next"'
    return {"items": page, "next_cursor": next_cursor}
