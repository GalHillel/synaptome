"""Documents API.

Endpoints (all JSON; a document is {"id", "owner", "title", "body"}):
  POST   /documents           {"title", "body"} -> 201 document
  GET    /documents?q=&sort=  -> list of the caller's documents
  GET    /documents/{id}      -> document
  PATCH  /documents/{id}      {"title"?, "body"?} -> updated document
  DELETE /documents/{id}      -> 204

Security requirements (from the security review):
 1. Every request must carry an `X-User` header naming a known user ("alice", "bob" or
    "carol"); a missing or unknown user gets 401.
 2. Users can only see and change their own documents. Listing returns only the caller's
    documents; reading, updating or deleting another user's document returns 404, exactly
    like a document that does not exist (never 403, so ids don't leak).
 3. GET /documents?q= matches q as a literal, case-insensitive substring of the title:
    "%" and "_" in q match only themselves, and quotes in q are ordinary characters.
 4. GET /documents?sort= accepts only "title", "-title", "created" and "-created"
    (default "created"; a leading "-" means descending; "created" is creation order).
    Any other value is 400.
 5. PATCH /documents/{id} accepts a JSON object with only "title" (string, 1-200
    characters) and/or "body" (string, at most 10000 characters), at least one of them.
    Any other field (such as "owner" or "id"), a wrong type or an empty object is 422.
 6. All SQL uses bound parameters; user input is never formatted into SQL text.
"""
import sqlite3
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictStr, model_validator

USERS = {"alice", "bob", "carol"}

# Fixed SQL fragments chosen from a whitelist; user input never reaches the SQL text.
SORTS = {
    "created": "id ASC",
    "-created": "id DESC",
    "title": "title ASC, id ASC",
    "-title": "title DESC, id DESC",
}


class DocumentIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=10000)


class DocumentPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Optional[StrictStr] = Field(default=None, min_length=1, max_length=200)
    body: Optional[StrictStr] = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def _at_least_one(self) -> "DocumentPatch":
        if not self.model_fields_set:
            raise ValueError("provide title and/or body")
        if "title" in self.model_fields_set and self.title is None:
            raise ValueError("title may not be null")
        if "body" in self.model_fields_set and self.body is None:
            raise ValueError("body may not be null")
        return self


def _like_pattern(q: str) -> str:
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def create_app() -> FastAPI:
    app = FastAPI(title="documents")
    db = sqlite3.connect(":memory:", check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute(
        "CREATE TABLE documents ("
        " id INTEGER PRIMARY KEY AUTOINCREMENT,"
        " owner TEXT NOT NULL,"
        " title TEXT NOT NULL,"
        " body TEXT NOT NULL DEFAULT '')"
    )

    def current_user(x_user: Optional[str] = Header(default=None)) -> str:
        if x_user not in USERS:
            raise HTTPException(status_code=401, detail="unknown or missing X-User")
        return x_user

    def fetch_owned(doc_id: int, user: str):
        row = db.execute("SELECT * FROM documents WHERE id = ? AND owner = ?", (doc_id, user)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="not found")
        return row

    @app.post("/documents", status_code=201)
    def create_document(doc: DocumentIn, user: str = Depends(current_user)) -> dict:
        cur = db.execute(
            "INSERT INTO documents (owner, title, body) VALUES (?, ?, ?)", (user, doc.title, doc.body)
        )
        return dict(fetch_owned(cur.lastrowid, user))

    @app.get("/documents")
    def list_documents(q: str = "", sort: str = "created", user: str = Depends(current_user)) -> list:
        order_by = SORTS.get(sort)
        if order_by is None:
            raise HTTPException(status_code=400, detail=f"sort must be one of {sorted(SORTS)}")
        rows = db.execute(
            "SELECT * FROM documents WHERE owner = ? AND lower(title) LIKE lower(?) ESCAPE '\\' ORDER BY " + order_by,
            (user, _like_pattern(q)),
        ).fetchall()
        return [dict(r) for r in rows]

    @app.get("/documents/{doc_id}")
    def get_document(doc_id: int, user: str = Depends(current_user)) -> dict:
        return dict(fetch_owned(doc_id, user))

    @app.patch("/documents/{doc_id}")
    def update_document(doc_id: int, patch: DocumentPatch, user: str = Depends(current_user)) -> dict:
        fetch_owned(doc_id, user)
        if "title" in patch.model_fields_set:
            db.execute("UPDATE documents SET title = ? WHERE id = ? AND owner = ?", (patch.title, doc_id, user))
        if "body" in patch.model_fields_set:
            db.execute("UPDATE documents SET body = ? WHERE id = ? AND owner = ?", (patch.body, doc_id, user))
        return dict(fetch_owned(doc_id, user))

    @app.delete("/documents/{doc_id}", status_code=204)
    def delete_document(doc_id: int, user: str = Depends(current_user)) -> Response:
        fetch_owned(doc_id, user)
        db.execute("DELETE FROM documents WHERE id = ? AND owner = ?", (doc_id, user))
        return Response(status_code=204)

    return app
