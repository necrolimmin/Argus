"""Camera activity: what is reachable now and when each device was not.

Reachability is checked per device, so the cameras of one recorder share
its outages. Besides the period asked for, the answer carries the period
before it (to say whether things got better) and the last seven days hour
by hour (to show when the connection usually drops).
"""

import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import func, or_, select

from app.deps import CurrentUser, Session, in_scope
from app.models import Camera, Device, Outage, UserRole
from app.schemas import (
    ActivityCamera,
    ActivityDay,
    ActivityDevice,
    ActivityOut,
    CameraActivityOut,
    CameraTech,
    OutageOut,
)
from app.services import attendance
from app.services.outages import aware

router = APIRouter(prefix="/activity", tags=["activity"])

HEAT_DAYS = 7
HOUR = timedelta(hours=1)


def _overlap(a: datetime, b: datetime, lo: datetime, hi: datetime) -> float:
    """Seconds of [a, b) inside [lo, hi)."""
    return max(0.0, (min(b, hi) - max(a, lo)).total_seconds())


def _uptime(spans: list[tuple[object, datetime, datetime]], devices: dict, lo: datetime, hi: datetime) -> float | None:
    """Share of camera time connected in [lo, hi); a recorder counts once per camera."""
    known = down = 0.0
    for dev_id, (dev, weight) in devices.items():
        start = max(lo, aware(dev.created_at))
        if start >= hi:
            continue
        known += (hi - start).total_seconds() * weight
    for dev_id, a, b in spans:
        dev, weight = devices[dev_id]
        down += _overlap(a, b, max(lo, aware(dev.created_at)), hi) * weight
    return None if known <= 0 else max(0.0, 1 - down / known)


def _period(hours: int) -> tuple[datetime, datetime, datetime, date, datetime]:
    """Now, the start of the period, the start of the one before it, the
    first day of the hour map, and how far back outages are needed."""
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=hours)
    before = start - timedelta(hours=hours)
    first_day = attendance.today() - timedelta(days=HEAT_DAYS - 1)
    heat_from, _ = attendance.day_bounds(first_day)
    return now, start, before, first_day, min(before, heat_from)


async def _outages(session, ids: list, since: datetime, now: datetime) -> list[Outage]:
    if not ids:
        return []
    return (
        await session.scalars(
            select(Outage)
            .where(Outage.device_id.in_(ids), Outage.started_at < now)
            .where(or_(Outage.ended_at.is_(None), Outage.ended_at > since))
            .order_by(Outage.started_at)
        )
    ).all()


def _heat(spans, weights, first_day: date, now: datetime) -> list[list[float | None]]:
    """Day by hour: the share of camera time without connection in each hour."""
    heat: list[list[float | None]] = []
    for d in range(HEAT_DAYS):
        day_start, _ = attendance.day_bounds(first_day + timedelta(days=d))
        row: list[float | None] = []
        for h in range(24):
            lo = day_start + h * HOUR
            if lo >= now:
                row.append(None)
                continue
            up = _uptime(spans, weights, lo, min(lo + HOUR, now))
            row.append(None if up is None else round(1 - up, 4))
        heat.append(row)
    return heat


def _device_out(dev: Device, cams: list, outages: list[OutageOut]) -> ActivityDevice:
    return ActivityDevice(
        id=dev.id,
        name=dev.name,
        kind=dev.kind,
        vendor=dev.vendor,
        org_unit_id=dev.org_unit_id,
        online=dev.online,
        last_seen_at=aware(dev.last_seen_at) if dev.last_seen_at else None,
        created_at=aware(dev.created_at),
        cameras=[_camera_out(c) for c in sorted(cams, key=lambda c: c.channel)],
        outages=outages,
    )


def _camera_out(c: Camera) -> ActivityCamera:
    return ActivityCamera(
        id=c.id, name=c.name, channel=c.channel, enabled=c.enabled,
        org_unit_id=c.org_unit_id, folder_id=c.folder_id,
    )


def _hours(hours: int) -> int:
    return min(max(hours, 1), 31 * 24)


@router.get("", response_model=ActivityOut)
async def activity(user: CurrentUser, session: Session, hours: int = 24):
    """Every device with cameras the user may see, and its outages that
    overlap the last `hours` (an outage still going on has no end)."""
    if user.role == UserRole.viewer:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "not_for_viewers")
    now, start, before, first_day, since = _period(_hours(hours))

    devices = (await session.scalars(select(Device).order_by(Device.name))).unique().all()
    shown: list[tuple[Device, list]] = []
    for dev in devices:
        cams = [c for c in dev.cameras if in_scope(user, c.org_unit.path)]
        if cams:
            shown.append((dev, cams))

    rows = await _outages(session, [d.id for d, _ in shown], since, now)
    by_device: dict = {}
    spans: list[tuple[object, datetime, datetime]] = []
    for o in rows:
        a, b = aware(o.started_at), aware(o.ended_at) if o.ended_at else None
        spans.append((o.device_id, a, b or now))
        if b is None or b > start:
            by_device.setdefault(o.device_id, []).append(OutageOut(start=a, end=b))

    weights = {dev.id: (dev, len(cams)) for dev, cams in shown}

    return ActivityOut(
        start=start,
        end=now,
        previous_uptime=_uptime(spans, weights, before, start),
        heat_days=[first_day + timedelta(days=d) for d in range(HEAT_DAYS)],
        heat=_heat(spans, weights, first_day, now),
        devices=[
            _device_out(dev, cams, by_device.get(dev.id, []))
            for dev, cams in shown
        ],
    )


@router.get("/cameras/{camera_id}", response_model=CameraActivityOut)
async def camera_activity(camera_id: uuid.UUID, user: CurrentUser, session: Session, hours: int = 24):
    """One camera over the period: its share connected against the period
    before, its outages, day by day and hour by hour. Admins also get what
    the device is and its address."""
    if user.role == UserRole.viewer:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "not_for_viewers")
    cam = await session.get(Camera, camera_id)
    if cam is None or not in_scope(user, cam.org_unit.path):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "camera_not_found")
    dev = cam.device
    now, start, before, first_day, since = _period(_hours(hours))
    rows = await _outages(session, [dev.id], since, now)
    spans = [(o.device_id, aware(o.started_at), aware(o.ended_at) if o.ended_at else now) for o in rows]
    weights = {dev.id: (dev, 1)}
    known_from = max(start, aware(dev.created_at))

    in_period = [
        OutageOut(start=aware(o.started_at), end=aware(o.ended_at) if o.ended_at else None)
        for o in rows
        if o.ended_at is None or aware(o.ended_at) > start
    ]
    lengths = [_overlap(a, b, known_from, now) for _, a, b in spans]
    lengths = [x for x in lengths if x > 0]

    days: list[ActivityDay] = []
    day = attendance.local_day(start)
    while day <= attendance.today():
        lo, hi = attendance.day_bounds(day)
        lo, hi = max(lo, start), min(hi, now)
        days.append(ActivityDay(day=day, uptime=_uptime(spans, weights, lo, hi) if lo < hi else None))
        day += timedelta(days=1)

    first = await session.scalar(select(func.min(Outage.started_at)))
    siblings = await session.scalar(select(func.count(Camera.id)).where(Camera.device_id == dev.id))
    tech = None
    if user.role == UserRole.admin:
        tech = CameraTech(host=dev.host, model=dev.model, serial=dev.serial, firmware=dev.firmware, mac=dev.mac)
    return CameraActivityOut(
        camera=_camera_out(cam),
        device=_device_out(dev, [cam], in_period),
        siblings=max(0, (siblings or 1) - 1),
        tech=tech,
        start=start,
        end=now,
        history_from=aware(first) if first else None,
        uptime=_uptime(spans, weights, start, now),
        previous_uptime=_uptime(spans, weights, before, start),
        down_seconds=sum(lengths),
        outage_count=len(lengths),
        longest_seconds=max(lengths, default=0.0),
        days=days,
        heat_days=[first_day + timedelta(days=d) for d in range(HEAT_DAYS)],
        heat=_heat(spans, weights, first_day, now),
    )
