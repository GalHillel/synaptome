"""Meeting-room booking service."""

from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, field_validator, model_validator

MAX_DURATION = timedelta(hours=8)


class BookingIn(BaseModel):
    start: AwareDatetime
    end: AwareDatetime
    title: str

    @field_validator("title")
    @classmethod
    def _trim_title(cls, value: str) -> str:
        value = value.strip()
        if not 1 <= len(value) <= 100:
            raise ValueError("title must be 1-100 characters")
        return value

    @model_validator(mode="after")
    def _check_range(self) -> "BookingIn":
        if self.end <= self.start:
            raise ValueError("end must be after start")
        if self.end - self.start > MAX_DURATION:
            raise ValueError("a booking may last at most 8 hours")
        return self


def _fmt(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def create_app() -> FastAPI:
    app = FastAPI(title="Room bookings")
    bookings: dict[int, dict] = {}
    state = {"next_id": 1}

    def out(b: dict) -> dict:
        return {"id": b["id"], "room_id": b["room_id"], "start": _fmt(b["start"]), "end": _fmt(b["end"]), "title": b["title"]}

    @app.post("/rooms/{room_id}/bookings", status_code=201)
    def create_booking(room_id: str, body: BookingIn):
        start = body.start.astimezone(timezone.utc)
        end = body.end.astimezone(timezone.utc)
        conflicts = sorted(
            b["id"] for b in bookings.values() if b["room_id"] == room_id and b["start"] < end and start < b["end"]
        )
        if conflicts:
            return JSONResponse(status_code=409, content={"detail": {"conflict_id": conflicts[0]}})
        booking = {"id": state["next_id"], "room_id": room_id, "start": start, "end": end, "title": body.title}
        state["next_id"] += 1
        bookings[booking["id"]] = booking
        return out(booking)

    @app.get("/rooms/{room_id}/bookings")
    def list_bookings(
        room_id: str,
        from_: Annotated[AwareDatetime | None, Query(alias="from")] = None,
        to: Annotated[AwareDatetime | None, Query()] = None,
    ):
        items = [b for b in bookings.values() if b["room_id"] == room_id]
        if from_ is not None:
            items = [b for b in items if b["end"] > from_]
        if to is not None:
            items = [b for b in items if b["start"] < to]
        items.sort(key=lambda b: (b["start"], b["id"]))
        return [out(b) for b in items]

    @app.delete("/rooms/{room_id}/bookings/{booking_id}", status_code=204)
    def delete_booking(room_id: str, booking_id: int):
        b = bookings.get(booking_id)
        if b is None or b["room_id"] != room_id:
            raise HTTPException(status_code=404, detail="booking not found")
        del bookings[booking_id]
        return Response(status_code=204)

    return app


app = create_app()
