"""Camera activity: what is reachable now and when each device was not.

Reachability is checked per device, so the cameras of one recorder share
its outages. Besides the period asked for, the answer carries the period
before it (to say whether things got better) and the last seven days hour
by hour (to show when the connection usually drops).
"""

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import or_, select

from app.deps import CurrentUser, Session, in_scope
from app.models import Device, Outage, UserRole
from app.schemas import ActivityCamera, ActivityDevice, ActivityOut, OutageOut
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


@router.get("", response_model=ActivityOut)
async def activity(user: CurrentUser, session: Session, hours: int = 24):
    """Every device with cameras the user may see, and its outages that
    overlap the last `hours` (an outage still going on has no end)."""
    if user.role == UserRole.viewer:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "not_for_viewers")
    hours = min(max(hours, 1), 31 * 24)
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=hours)
    before = start - timedelta(hours=hours)
    first_day = attendance.today() - timedelta(days=HEAT_DAYS - 1)
    heat_from, _ = attendance.day_bounds(first_day)
    since = min(before, heat_from)

    devices = (await session.scalars(select(Device).order_by(Device.name))).unique().all()
    shown: list[tuple[Device, list]] = []
    for dev in devices:
        cams = [c for c in dev.cameras if in_scope(user, c.org_unit.path)]
        if cams:
            shown.append((dev, cams))

    ids = [d.id for d, _ in shown]
    rows = (
        await session.scalars(
            select(Outage)
            .where(Outage.device_id.in_(ids), Outage.started_at < now)
            .where(or_(Outage.ended_at.is_(None), Outage.ended_at > since))
            .order_by(Outage.started_at)
        )
    ).all() if ids else []
    by_device: dict = {}
    spans: list[tuple[object, datetime, datetime]] = []
    for o in rows:
        a, b = aware(o.started_at), aware(o.ended_at) if o.ended_at else None
        spans.append((o.device_id, a, b or now))
        if b is None or b > start:
            by_device.setdefault(o.device_id, []).append(OutageOut(start=a, end=b))

    weights = {dev.id: (dev, len(cams)) for dev, cams in shown}

    # Day by hour: the share of camera time without connection in each hour.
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

    return ActivityOut(
        start=start,
        end=now,
        previous_uptime=_uptime(spans, weights, before, start),
        heat_days=[first_day + timedelta(days=d) for d in range(HEAT_DAYS)],
        heat=heat,
        devices=[
            ActivityDevice(
                id=dev.id,
                name=dev.name,
                kind=dev.kind,
                vendor=dev.vendor,
                org_unit_id=dev.org_unit_id,
                online=dev.online,
                last_seen_at=aware(dev.last_seen_at) if dev.last_seen_at else None,
                created_at=aware(dev.created_at),
                cameras=[
                    ActivityCamera(
                        id=c.id, name=c.name, channel=c.channel, enabled=c.enabled,
                        org_unit_id=c.org_unit_id, folder_id=c.folder_id,
                    )
                    for c in sorted(cams, key=lambda c: c.channel)
                ],
                outages=by_device.get(dev.id, []),
            )
            for dev, cams in shown
        ],
    )
