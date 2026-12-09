"""Outages: when each device could not be reached.

Every status check (the TCP check, the ISUP bridge, the cloud accounts)
passes its devices here. An outage opens once a device has gone unseen for
GRACE, which with checks a minute apart means two failed checks in a row,
so a single lost packet is not an outage. It starts at the last time the
device was seen and ends at the check that finds it again.
"""

from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Device, Outage

GRACE = timedelta(seconds=110)


def aware(dt: datetime) -> datetime:
    """SQLite gives datetimes back without a zone; they are stored in UTC."""
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt


async def track(session: AsyncSession, devices: list[Device], now: datetime) -> None:
    """Opens and closes outages after the devices' `online` has been set."""
    checked = [d for d in devices if d.online is not None]
    if not checked:
        return
    open_ = {
        o.device_id: o
        for o in (
            await session.scalars(
                select(Outage).where(Outage.device_id.in_([d.id for d in checked]), Outage.ended_at.is_(None))
            )
        ).all()
    }
    for dev in checked:
        outage = open_.get(dev.id)
        if dev.online:
            if outage is not None:
                outage.ended_at = now
        elif outage is None:
            since = aware(dev.last_seen_at or dev.created_at)
            if now - since >= GRACE:
                session.add(Outage(device_id=dev.id, started_at=since))


async def purge(session: AsyncSession, keep_days: int) -> None:
    cutoff = datetime.now(timezone.utc) - timedelta(days=keep_days)
    await session.execute(delete(Outage).where(Outage.ended_at.is_not(None), Outage.ended_at < cutoff))
