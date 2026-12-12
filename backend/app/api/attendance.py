"""Attendance report and one employee's days, from recognized faces.

Operators see the employees of their unit subtree, with everything the
cameras saw of them: an entry camera often belongs to a unit above theirs.
Viewers have no employees and get no report.
"""

import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, or_, select

from app.api.employees import _employee_in_scope
from app.deps import CurrentUser, Session, in_scope, scope_path
from app.models import Camera, Direction, Employee, EventKind, FaceEvent, OrgUnit, UserRole
from app.schemas import (
    AttDay,
    AttEmployee,
    AttendanceOut,
    AttPass,
    AttPlace,
    AttRow,
    AttSpan,
    AttSummary,
    AttVisit,
    EmployeeDaysOut,
)
from app.security import media_url
from app.services import attendance as att
from app.services.org import get_unit_in_scope, unit_labels
from app.services.outages import aware

router = APIRouter(prefix="/attendance", tags=["attendance"])

MAX_DAYS = 31


def _period(date_from: date | None, date_to: date | None) -> tuple[date, date]:
    end = date_to or date_from or att.today()
    start = date_from or end
    if start > end:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "bad_period")
    if (end - start).days >= MAX_DAYS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "period_too_long")
    return start, end


def _days(start: date, end: date) -> list[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]


def _no_viewers(user) -> None:
    if user.role == UserRole.viewer:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "not_for_viewers")


async def _employees_out(session, employees: list[Employee]) -> dict[uuid.UUID, AttEmployee]:
    labels = await unit_labels(session, [e.org_unit for e in employees])
    return {
        e.id: AttEmployee(
            id=e.id,
            full_name=e.full_name,
            personnel_number=e.personnel_number,
            position=e.position,
            org_unit_id=e.org_unit_id,
            org_unit=labels.get(e.org_unit_id, ""),
            photo_url=media_url(e.photos[0].image_path) if e.photos else "",
            work_start=e.work_start,
            work_end=e.work_end,
            work_days=e.work_days or list(att.WEEKDAYS),
        )
        for e in employees
    }


def _pass(p: att.Pass | None) -> AttPass | None:
    if p is None:
        return None
    return AttPass(
        kind=p.kind,
        at=p.at,
        camera_id=p.camera_id,
        camera_name=p.camera_name,
        face_url=media_url(p.image_path),
        missed=p.missed,
        away_ms=p.away_ms,
    )


def _summary(d: att.Day, places: list[AttPlace]) -> dict:
    return dict(
        date=d.day,
        first_seen=d.first_seen,
        last_seen=d.last_seen,
        arrived=_pass(d.arrived),
        left=_pass(d.left),
        on_site=d.on_site,
        present_ms=d.present_ms,
        away_ms=d.away_ms,
        away_count=d.away_count,
        missed=d.missed,
        places=places,
        aways=[AttSpan(start=a, end=b) for a, b in d.aways],
        plan_start=d.plan.start if d.plan else None,
        plan_end=d.plan.end if d.plan else None,
        late_ms=d.late_ms,
        early_ms=d.early_ms,
        out_since=d.out_since,
    )


async def _door_cameras(session, user) -> int:
    cams = (await session.scalars(select(Camera).where(Camera.direction != Direction.none))).unique().all()
    return sum(1 for c in cams if in_scope(user, c.org_unit.path))


@router.get("", response_model=AttendanceOut)
async def report(
    user: CurrentUser,
    session: Session,
    date_from: date | None = None,
    date_to: date | None = None,
    org_unit_id: uuid.UUID | None = None,
    q: str = "",
):
    """Who came and left on each day of the period (up to a month)."""
    _no_viewers(user)
    start, end = _period(date_from, date_to)

    people = select(Employee).join(Employee.org_unit)
    prefix = scope_path(user)
    if prefix is not None:
        people = people.where(OrgUnit.path.startswith(prefix))
    if org_unit_id is not None:
        unit = await get_unit_in_scope(session, user, org_unit_id)
        people = people.where(OrgUnit.path.startswith(unit.path))
    if q.strip():
        like = f"%{q.strip()}%"
        people = people.where(
            or_(Employee.full_name.ilike(like), Employee.personnel_number.ilike(like), Employee.position.ilike(like))
        )
    employees = (await session.scalars(people.order_by(Employee.full_name))).unique().all()
    by_id = {e.id: e for e in employees}
    ids = [e.id for e in employees]
    out = await _employees_out(session, list(employees))

    now = datetime.now(timezone.utc)
    rows: list[AttRow] = []
    seen_anyone: set[uuid.UUID] = set()
    base = (FaceEvent.kind == EventKind.recognized, FaceEvent.employee_id.in_(ids))
    for day in _days(start, end) if ids else []:
        lo, hi = att.day_bounds(day)
        within = (*base, FaceEvent.occurred_at >= lo, FaceEvent.occurred_at < hi)
        # The doors in full; other cameras only as first and last time and how often,
        # since someone sitting in front of one is seen every minute.
        doors = await session.execute(
            select(
                FaceEvent.employee_id,
                FaceEvent.occurred_at,
                FaceEvent.direction,
                FaceEvent.camera_id,
                FaceEvent.camera_name,
                FaceEvent.image_path,
            ).where(*within, FaceEvent.direction != Direction.none)
        )
        places = await session.execute(
            select(
                FaceEvent.employee_id,
                FaceEvent.camera_id,
                FaceEvent.camera_name,
                func.min(FaceEvent.occurred_at),
                func.max(FaceEvent.occurred_at),
                func.count(),
            )
            .where(*within, FaceEvent.direction == Direction.none)
            .group_by(FaceEvent.employee_id, FaceEvent.camera_id, FaceEvent.camera_name)
        )
        seen: dict[uuid.UUID, list[att.Seen]] = {}
        counted: dict[uuid.UUID, list[AttPlace]] = {}
        for emp_id, at, direction, cam_id, cam_name, image in doors:
            seen.setdefault(emp_id, []).append(att.Seen(aware(at), cam_id, cam_name, direction, image))
        for emp_id, cam_id, cam_name, first, last, count in places:
            # First and last sighting stand in for the rest: enough for the day's bounds.
            for at in {aware(first), aware(last)}:
                seen.setdefault(emp_id, []).append(att.Seen(at, cam_id, cam_name, Direction.none))
            counted.setdefault(emp_id, []).append(AttPlace(camera_id=cam_id, camera_name=cam_name, count=count))
        for emp_id in ids:
            if emp_id not in seen:
                continue
            seen_anyone.add(emp_id)
            e = by_id[emp_id]
            d = att.build_day(day, seen[emp_id], now, att.plan_for(day, e.work_start, e.work_end, e.work_days))
            places_of = sorted(counted.get(emp_id, []), key=lambda p: -p.count)
            rows.append(AttRow(employee=out[emp_id], day=AttSummary(**_summary(d, places_of))))

    return AttendanceOut(
        date_from=start,
        date_to=end,
        today=att.today(),
        door_cameras=await _door_cameras(session, user),
        rows=rows,
        absent=[out[e.id] for e in employees if e.is_active and e.id not in seen_anyone],
    )


@router.get("/employees/{employee_id}", response_model=EmployeeDaysOut)
async def employee_days(
    employee_id: uuid.UUID,
    user: CurrentUser,
    session: Session,
    date_from: date | None = None,
    date_to: date | None = None,
    camera_id: uuid.UUID | None = None,
):
    """One employee's days in full: every pass through a door and every
    place they were seen. With `camera_id`, only the visits to that camera
    (where was this person seen), and only the days with any."""
    _no_viewers(user)
    start, end = _period(date_from, date_to)
    emp = await _employee_in_scope(session, user, employee_id)
    lo, _ = att.day_bounds(start)
    _, hi = att.day_bounds(end)
    query = select(
        FaceEvent.occurred_at, FaceEvent.direction, FaceEvent.camera_id, FaceEvent.camera_name, FaceEvent.image_path
    ).where(
        FaceEvent.kind == EventKind.recognized,
        FaceEvent.employee_id == emp.id,
        FaceEvent.occurred_at >= lo,
        FaceEvent.occurred_at < hi,
    )
    by_day: dict[date, list[att.Seen]] = {}
    for at, direction, cam_id, cam_name, image in await session.execute(query):
        at = aware(at)
        by_day.setdefault(att.local_day(at), []).append(att.Seen(at, cam_id, cam_name, direction, image))

    now = datetime.now(timezone.utc)
    days: list[AttDay] = []
    for day in _days(start, end):
        d = att.build_day(day, by_day.get(day, []), now, att.plan_for(day, emp.work_start, emp.work_end, emp.work_days))
        visits = d.visits
        if camera_id is not None:
            visits = [v for v in visits if v.camera_id == camera_id]
            passes = [p for p in d.passes if p.camera_id == camera_id]
            if not visits and not passes:
                continue
        elif not d.first_seen and start != end:
            continue
        else:
            passes = d.passes
        places: dict = {}
        for v in d.visits:
            key = (v.camera_id, v.camera_name)
            places[key] = places.get(key, 0) + v.count
        days.append(
            AttDay(
                **_summary(
                    d,
                    [
                        AttPlace(camera_id=k[0], camera_name=k[1], count=n)
                        for k, n in sorted(places.items(), key=lambda kv: -kv[1])
                    ],
                ),
                passes=[_pass(p) for p in passes],
                visits=[
                    AttVisit(
                        start=v.start,
                        end=v.end,
                        camera_id=v.camera_id,
                        camera_name=v.camera_name,
                        count=v.count,
                        face_url=media_url(v.image_path),
                    )
                    for v in visits
                ],
            )
        )
    return EmployeeDaysOut(
        employee=(await _employees_out(session, [emp]))[emp.id],
        date_from=start,
        date_to=end,
        today=att.today(),
        days=days,
    )
