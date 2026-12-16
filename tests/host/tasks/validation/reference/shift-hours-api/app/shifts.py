"""Shift tracking API.

create_app() returns a new FastAPI app with its own empty in-memory storage.

Rules:
 1. POST /employees/{employee_id}/shifts with JSON {"start": datetime, "end": datetime,
    "note": optional string of at most 200 characters}. employee_id is 1-32 characters
    from [A-Za-z0-9_-]; anything else is 422.
 2. start and end must be ISO 8601 datetimes WITH a UTC offset (e.g. "2026-03-02T09:00:00+01:00"
    or "...Z"); naive datetimes are rejected with 422.
 3. end must be strictly after start, and a shift may last at most 12 hours (exactly 12 is
    fine). Violations are 422.
 4. Shifts of the same employee must not overlap. Shifts are half-open intervals [start, end),
    so a shift may start exactly when another one ends. Times are compared as instants, so
    10:00+02:00 is the same moment as 08:00Z. An overlapping shift is rejected with 409.
    Shifts of different employees never conflict.
 5. A created shift is returned with 201 as {"id": int, "employee_id": str, "start": str,
    "end": str, "note": str | null}. ids are integers assigned from 1 upwards per app.
    start and end in responses are converted to UTC (offset +00:00 or "Z").
 6. DELETE /shifts/{id} returns 204, or 404 if there is no such shift. A deleted shift no
    longer blocks overlapping shifts and no longer counts towards hours.
 7. GET /employees/{employee_id}/hours?week=YYYY-Www (ISO 8601 week, e.g. "2026-W10")
    returns {"employee_id": str, "week": str, "hours": float}: the hours the employee worked
    inside that ISO week, where the week runs from Monday 00:00 UTC (inclusive) to the next
    Monday 00:00 UTC (exclusive). A shift crossing a week boundary only counts the part that
    falls inside the requested week. hours is rounded to 2 decimal places; an employee with
    no shifts has 0.
 8. week must have exactly the form YYYY-Www with a week number that exists in that ISO
    year: "2026-W53" exists, "2025-W53" does not, "2026-W00", "2026-W1" and "2026-10" are
    invalid. Invalid or missing week is 422.
"""
import re
from datetime import date, datetime, time, timedelta, timezone
from typing import Annotated, Optional

from fastapi import FastAPI, HTTPException, Path, Query, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

EmployeeId = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,32}$")]
WEEK_RE = re.compile(r"^(\d{4})-W(\d{2})$")
MAX_SHIFT = timedelta(hours=12)


class ShiftIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    start: AwareDatetime
    end: AwareDatetime
    note: Optional[str] = Field(default=None, max_length=200)


def _iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _week_bounds(week: str) -> tuple[datetime, datetime]:
    m = WEEK_RE.match(week)
    if not m:
        raise HTTPException(status_code=422, detail="week must look like YYYY-Www")
    try:
        monday = date.fromisocalendar(int(m.group(1)), int(m.group(2)), 1)
    except ValueError:
        raise HTTPException(status_code=422, detail="no such ISO week") from None
    start = datetime.combine(monday, time(0, 0), tzinfo=timezone.utc)
    return start, start + timedelta(days=7)


def create_app() -> FastAPI:
    app = FastAPI(title="shifts")
    shifts: dict[int, dict] = {}
    counter = {"next": 1}

    def view(shift: dict) -> dict:
        return {
            "id": shift["id"],
            "employee_id": shift["employee_id"],
            "start": _iso_utc(shift["start"]),
            "end": _iso_utc(shift["end"]),
            "note": shift["note"],
        }

    @app.post("/employees/{employee_id}/shifts", status_code=201)
    def create_shift(employee_id: EmployeeId, body: ShiftIn) -> dict:
        start = body.start.astimezone(timezone.utc)
        end = body.end.astimezone(timezone.utc)
        if end <= start:
            raise HTTPException(status_code=422, detail="end must be after start")
        if end - start > MAX_SHIFT:
            raise HTTPException(status_code=422, detail="a shift may last at most 12 hours")
        for other in shifts.values():
            if other["employee_id"] == employee_id and start < other["end"] and other["start"] < end:
                raise HTTPException(status_code=409, detail=f"overlaps shift {other['id']}")
        shift = {"id": counter["next"], "employee_id": employee_id, "start": start, "end": end, "note": body.note}
        counter["next"] += 1
        shifts[shift["id"]] = shift
        return view(shift)

    @app.delete("/shifts/{shift_id}", status_code=204)
    def delete_shift(shift_id: int) -> Response:
        if shift_id not in shifts:
            raise HTTPException(status_code=404, detail="shift not found")
        del shifts[shift_id]
        return Response(status_code=204)

    @app.get("/employees/{employee_id}/hours")
    def hours(employee_id: EmployeeId, week: Annotated[str, Query()]) -> dict:
        week_start, week_end = _week_bounds(week)
        seconds = 0.0
        for s in shifts.values():
            if s["employee_id"] != employee_id:
                continue
            lo = max(s["start"], week_start)
            hi = min(s["end"], week_end)
            if hi > lo:
                seconds += (hi - lo).total_seconds()
        return {"employee_id": employee_id, "week": week, "hours": round(seconds / 3600, 2)}

    return app
