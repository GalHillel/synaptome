"""Team notes API (in-memory prototype)."""

from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict

# Static API tokens until we wire up the identity provider.
TOKENS = {
    "tok-alice": {"id": "alice", "role": "user"},
    "tok-bob": {"id": "bob", "role": "user"},
    "tok-carol": {"id": "carol", "role": "user"},
    "tok-root": {"id": "root", "role": "admin"},
}

NOT_FOUND = "note not found"


class NoteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str
    body: str = ""
    shared_with: list[str] = []


class NotePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = None
    body: str | None = None
    shared_with: list[str] | None = None


def current_user(authorization: Annotated[str | None, Header()] = None) -> dict:
    scheme, _, token = (authorization or "").partition(" ")
    user = TOKENS.get(token) if scheme == "Bearer" and token else None
    if user is None:
        raise HTTPException(status_code=401, detail="not authenticated", headers={"WWW-Authenticate": "Bearer"})
    return user


User = Annotated[dict, Depends(current_user)]


def _is_admin(user: dict) -> bool:
    return user["role"] == "admin"


def _can_read(user: dict, note: dict) -> bool:
    return _is_admin(user) or note["owner"] == user["id"] or user["id"] in note["shared_with"]


def create_app() -> FastAPI:
    app = FastAPI(title="Notes")
    notes: dict[int, dict] = {}
    state = {"next_id": 1}

    def readable_note(note_id: int, user: dict) -> dict:
        note = notes.get(note_id)
        if note is None or not _can_read(user, note):
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        return note

    @app.post("/notes", status_code=201)
    def create_note(payload: NoteCreate, user: User):
        note = {
            "id": state["next_id"],
            "owner": user["id"],
            "title": payload.title,
            "body": payload.body,
            "shared_with": list(payload.shared_with),
        }
        notes[note["id"]] = note
        state["next_id"] += 1
        return note

    @app.get("/notes")
    def list_notes(user: User, owner: str | None = None):
        items = [n for n in sorted(notes.values(), key=lambda n: n["id"]) if _can_read(user, n)]
        if owner is not None:
            items = [n for n in items if n["owner"] == owner]
        return items

    @app.get("/notes/{note_id}")
    def get_note(note_id: int, user: User):
        return readable_note(note_id, user)

    @app.patch("/notes/{note_id}")
    def update_note(note_id: int, payload: NotePatch, user: User):
        note = readable_note(note_id, user)
        if note["owner"] != user["id"]:
            raise HTTPException(status_code=403, detail="only the owner may modify this note")
        changes = payload.model_dump(exclude_unset=True, exclude_none=True)
        note.update(changes)
        return note

    @app.delete("/notes/{note_id}", status_code=204)
    def delete_note(note_id: int, user: User):
        note = readable_note(note_id, user)
        if note["owner"] != user["id"] and not _is_admin(user):
            raise HTTPException(status_code=403, detail="only the owner or an admin may delete this note")
        del notes[note_id]
        return Response(status_code=204)

    return app


app = create_app()
