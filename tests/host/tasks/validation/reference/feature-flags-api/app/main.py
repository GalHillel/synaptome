import hashlib
from typing import Annotated

from fastapi import FastAPI, HTTPException, Path, Query, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

KEY_PATTERN = r"^[a-z][a-z0-9-]{0,39}$"
FlagKey = Annotated[str, Path(pattern=KEY_PATTERN)]


class FlagIn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    enabled: bool
    rollout: int = Field(ge=0, le=100)
    allow: list[str] = Field(default_factory=list)
    deny: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _no_overlap(self) -> "FlagIn":
        both = set(self.allow) & set(self.deny)
        if both:
            raise ValueError(f"users listed in both allow and deny: {sorted(both)}")
        return self


def bucket_for(key: str, user: str) -> int:
    digest = hashlib.sha256(f"{key}:{user}".encode("utf-8")).hexdigest()
    return int(digest[:8], 16) % 100


def create_app() -> FastAPI:
    app = FastAPI(title="flags")
    flags: dict[str, dict] = {}

    @app.get("/health")
    def health() -> dict:
        return {"ok": True}

    @app.put("/flags/{key}")
    def put_flag(key: FlagKey, body: FlagIn, response: Response) -> dict:
        created = key not in flags
        flags[key] = {
            "key": key,
            "enabled": body.enabled,
            "rollout": body.rollout,
            "allow": list(body.allow),
            "deny": list(body.deny),
        }
        response.status_code = 201 if created else 200
        return flags[key]

    @app.get("/flags/{key}")
    def get_flag(key: FlagKey) -> dict:
        if key not in flags:
            raise HTTPException(status_code=404, detail="flag not found")
        return flags[key]

    @app.delete("/flags/{key}", status_code=204)
    def delete_flag(key: FlagKey) -> Response:
        if key not in flags:
            raise HTTPException(status_code=404, detail="flag not found")
        del flags[key]
        return Response(status_code=204)

    @app.get("/evaluate")
    def evaluate(
        flag: Annotated[str, Query()],
        user: Annotated[str, Query(min_length=1, max_length=64)],
    ) -> dict:
        stored = flags.get(flag)
        if stored is None:
            raise HTTPException(status_code=404, detail="flag not found")
        if not stored["enabled"]:
            on, reason = False, "disabled"
        elif user in stored["deny"]:
            on, reason = False, "deny"
        elif user in stored["allow"]:
            on, reason = True, "allow"
        else:
            on, reason = bucket_for(flag, user) < stored["rollout"], "rollout"
        return {"flag": flag, "user": user, "on": on, "reason": reason}

    return app


app = create_app()
