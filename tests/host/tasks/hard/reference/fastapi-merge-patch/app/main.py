import copy
import json

from fastapi import FastAPI, HTTPException, Request
from pydantic import ValidationError
from pydantic import BaseModel, ConfigDict, Field


class Address(BaseModel):
    model_config = ConfigDict(extra="forbid")
    street: str
    city: str
    zip: str | None = None


class Profile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: int
    name: str = Field(min_length=1)
    email: str
    tags: list[str] = []
    address: Address | None = None
    settings: dict[str, bool] = {}


app = FastAPI(title="profiles")

SEED: dict[int, dict] = {
    1: {
        "id": 1,
        "name": "Ada",
        "email": "ada@example.com",
        "tags": ["admin", "math"],
        "address": {"street": "1 Analytical St", "city": "London", "zip": "N1"},
        "settings": {"newsletter": True, "dark_mode": False},
    },
    2: {
        "id": 2,
        "name": "Grace",
        "email": "grace@example.com",
        "tags": [],
        "address": None,
        "settings": {},
    },
}

# Stored profiles, keyed by id. Values are plain dicts as produced by Profile.model_dump().
PROFILES: dict[int, dict] = copy.deepcopy(SEED)


def reset() -> None:
    PROFILES.clear()
    PROFILES.update(copy.deepcopy(SEED))


@app.get("/profiles/{profile_id}")
def get_profile(profile_id: int) -> dict:
    if profile_id not in PROFILES:
        raise HTTPException(status_code=404, detail="profile not found")
    return PROFILES[profile_id]


_MISSING = object()


def merge_patch(target, patch):
    """RFC 7396 MergePatch; returns a new value and never mutates its inputs."""
    if not isinstance(patch, dict):
        return copy.deepcopy(patch)
    result = copy.deepcopy(target) if isinstance(target, dict) else {}
    for key, value in patch.items():
        if value is None:
            result.pop(key, None)
        else:
            result[key] = merge_patch(result.get(key, _MISSING), value)
    return result


@app.patch("/profiles/{profile_id}")
async def patch_profile(profile_id: int, request: Request) -> dict:
    content_type = request.headers.get("content-type", "")
    media_type = content_type.split(";", 1)[0].strip().lower()
    if media_type != "application/merge-patch+json":
        raise HTTPException(status_code=415, detail="use application/merge-patch+json")
    if profile_id not in PROFILES:
        raise HTTPException(status_code=404, detail="profile not found")
    raw = await request.body()
    try:
        patch = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=400, detail="invalid JSON")
    current = PROFILES[profile_id]
    merged = merge_patch(current, patch)
    if isinstance(merged, dict) and merged.get("id", profile_id) != profile_id:
        raise HTTPException(status_code=422, detail="id cannot be changed")
    try:
        profile = Profile.model_validate(merged)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=json.loads(exc.json()))
    if profile.id != profile_id:
        raise HTTPException(status_code=422, detail="id cannot be changed")
    stored = profile.model_dump()
    PROFILES[profile_id] = stored
    return stored
