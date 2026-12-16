import base64
import binascii
import hashlib
import hmac
import json
import time
from typing import Callable

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, Field

REALM = 'Bearer realm="notes"'


class NoteIn(BaseModel):
    text: str = Field(min_length=1)


def _b64url_decode(segment: str) -> bytes:
    if not segment or "=" in segment:
        raise ValueError("bad base64url segment")
    padded = segment + "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def _unauthenticated() -> HTTPException:
    return HTTPException(status_code=401, detail="authentication required", headers={"WWW-Authenticate": REALM})


def _invalid_token() -> HTTPException:
    return HTTPException(
        status_code=401,
        detail="invalid token",
        headers={"WWW-Authenticate": f'{REALM}, error="invalid_token"'},
    )


def _insufficient_scope(scope: str) -> HTTPException:
    return HTTPException(
        status_code=403,
        detail="insufficient scope",
        headers={"WWW-Authenticate": f'{REALM}, error="insufficient_scope", scope="{scope}"'},
    )


def create_app(secret: bytes, clock: Callable[[], float] = time.time) -> FastAPI:
    """Build the notes API. `secret` signs access tokens; `clock` returns the current Unix time."""
    app = FastAPI(title="notes")
    notes: dict[int, dict] = {}
    counter = {"next": 1}

    def verify(token: str) -> dict:
        parts = token.split(".")
        if len(parts) != 2:
            raise _invalid_token()
        payload_b64, sig_b64 = parts
        try:
            payload_b64.encode("ascii")
            sig = _b64url_decode(sig_b64)
            expected = hmac.new(secret, payload_b64.encode("ascii"), hashlib.sha256).digest()
            if not hmac.compare_digest(sig, expected):
                raise _invalid_token()
            claims = json.loads(_b64url_decode(payload_b64))
        except (ValueError, UnicodeError, binascii.Error):
            raise _invalid_token()
        if not isinstance(claims, dict):
            raise _invalid_token()
        sub, scope, exp = claims.get("sub"), claims.get("scope"), claims.get("exp")
        if not isinstance(sub, str) or not sub:
            raise _invalid_token()
        if not isinstance(scope, str):
            raise _invalid_token()
        if isinstance(exp, bool) or not isinstance(exp, (int, float)):
            raise _invalid_token()
        if not clock() < exp:
            raise _invalid_token()
        return {"sub": sub, "scopes": set(scope.split()), "exp": exp}

    def require(scope: str):
        def dependency(request: Request) -> dict:
            header = request.headers.get("authorization")
            if header is None:
                raise _unauthenticated()
            scheme, _, rest = header.strip().partition(" ")
            if scheme.lower() != "bearer":
                raise _unauthenticated()
            token = rest.strip()
            if not token:
                raise _invalid_token()
            claims = verify(token)
            if scope not in claims["scopes"]:
                raise _insufficient_scope(scope)
            return claims

        return dependency

    @app.post("/notes", status_code=201)
    def create_note(note: NoteIn, claims: dict = Depends(require("notes:write"))) -> dict:
        note_id = counter["next"]
        counter["next"] += 1
        stored = {"id": note_id, "owner": claims["sub"], "text": note.text}
        notes[note_id] = stored
        return stored

    @app.get("/notes/{note_id}")
    def read_note(note_id: int, claims: dict = Depends(require("notes:read"))) -> dict:
        note = notes.get(note_id)
        if note is None or (note["owner"] != claims["sub"] and "notes:admin" not in claims["scopes"]):
            raise HTTPException(status_code=404, detail="note not found")
        return note

    return app
