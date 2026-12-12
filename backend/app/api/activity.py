"""Camera activity: what is reachable now and when each device was not.

Reachability is checked per device, so the cameras of one recorder share
its outages.
"""

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import or_, select

from app.deps import CurrentUser, Session, in_scope
from app.models import Device, Outage, UserRole
from app.schemas import ActivityCamera, ActivityDevice, ActivityOut, OutageOut
from app.services.outages import aware

router = APIRouter(prefix="/activity", tags=["activity"])


@router.get("", response_model=ActivityOut)
async def activity(user: CurrentUser, session: Session, hours: int = 24):
    """Every device with cameras the user may see, and its outages that
    overlap the last `hours` (an outage still going on has no end)."""
    if user.role == UserRole.viewer:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "not_for_viewers")
    hours = min(max(hours, 1), 31 * 24)
    now = datetime.now(timezone.utc)
    start = now - timedelta(hours=hours)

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
            .where(or_(Outage.ended_at.is_(None), Outage.ended_at > start))
            .order_by(Outage.started_at)
        )
    ).all() if ids else []
    by_device: dict = {}
    for o in rows:
        by_device.setdefault(o.device_id, []).append(
            OutageOut(start=aware(o.started_at), end=aware(o.ended_at) if o.ended_at else None)
        )

    return ActivityOut(
        start=start,
        end=now,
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
