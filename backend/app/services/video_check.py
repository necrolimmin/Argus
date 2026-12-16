"""Whether video really comes from each camera, not only whether its device answers.

A recorder answers on its port while a camera behind one of its channels is
dead, so Device.online alone shows such a channel as working. Every few
minutes each camera of a reachable device is read from go2rtc's restream, as
the recognizer reads it, until the first video packet arrives. A stream that
is already open costs the camera nothing: go2rtc gives the new reader the
same connection. A closed one is opened for a few seconds.

A failed check may be a wrong password, and Hikvision devices lock out after a
few wrong logins in a row, so after each failure the next check waits longer.
A change to the camera or its device asks for a check at the next round.

ISUP and cloud cameras are skipped: their bridges push video only while
someone watches, and their own state comes from the bridges.
"""

import asyncio
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select, update

from app.config import get_settings
from app.db import SessionLocal
from app.models import Camera, CameraVendor, Device, StreamQuality
from app.services.outages import aware
from app.services.rtsp_client import Rtsp, video_track
from app.services.streams import stream_name

log = logging.getLogger(__name__)

PUSHED = (CameraVendor.isup, CameraVendor.cloud)
# Minutes to the next check: after a success, then after 1, 2, 3+ failures in a row.
EVERY = 5
AFTER_FAILS = (5, 15, 60)
# How long one camera may take: go2rtc connecting to it, then the first packet.
CONNECT = 15.0
FIRST_PACKET = 8.0
AT_ONCE = 8

# Cameras changed since their last check (single backend process, as login_guard).
_soon: set[uuid.UUID] = set()


def soon(camera_ids) -> None:
    """Check these cameras at the next round: their address or login changed."""
    _soon.update(camera_ids)


def wait_after(fails: int) -> timedelta:
    if fails <= 0:
        return timedelta(minutes=EVERY)
    return timedelta(minutes=AFTER_FAILS[min(fails, len(AFTER_FAILS)) - 1])


def is_due(cam: Camera, now: datetime) -> bool:
    if cam.id in _soon or cam.video_checked_at is None:
        return True
    return now - aware(cam.video_checked_at) >= wait_after(cam.video_fails or 0)


async def has_video(url: str) -> bool | None:
    """True once a video packet arrives, False if none does; None when go2rtc itself is out of reach."""
    rtsp = Rtsp(url)
    try:
        await rtsp.open()
    except (OSError, asyncio.TimeoutError):
        return None
    try:
        status, headers, body = await asyncio.wait_for(rtsp.request("DESCRIBE", url, {"Accept": "application/sdp"}), CONNECT)
        if status != 200:
            return False
        _, track = video_track(body.decode("utf-8", "replace"), headers.get("content-base") or url)
        if not track:
            return False
        status, headers, _ = await asyncio.wait_for(
            rtsp.request("SETUP", track, {"Transport": "RTP/AVP/TCP;unicast;interleaved=0-1"}), 10)
        if status != 200:
            return False
        session = headers.get("session", "").split(";")[0]
        status, _, _ = await asyncio.wait_for(rtsp.request("PLAY", url, {"Session": session, "Range": "npt=0.000-"}), 10)
        if status != 200:
            return False
        end = time.monotonic() + FIRST_PACKET
        while (left := end - time.monotonic()) > 0:
            channel, pkt = await asyncio.wait_for(rtsp.packet(), left)
            if channel == 0 and len(pkt) >= 12:
                return True
        return False
    except (asyncio.TimeoutError, OSError, asyncio.IncompleteReadError, ValueError, IndexError):
        return False
    finally:
        rtsp.close()


async def check_videos() -> None:
    now = datetime.now(timezone.utc)
    async with SessionLocal() as session:
        cams = (await session.scalars(
            select(Camera).join(Camera.device).where(
                Camera.enabled.is_(True),
                Device.vendor.not_in(PUSHED),
                Device.online.is_(True),
            )
        )).unique().all()
        due = [(c.id, c.video_fails or 0) for c in cams if is_due(c, now)]
    if not due:
        return

    base = get_settings().go2rtc_rtsp_url.rstrip("/")
    limit = asyncio.Semaphore(AT_ONCE)

    async def one(cam_id: uuid.UUID) -> bool | None:
        async with limit:
            return await has_video(f"{base}/{stream_name(cam_id, StreamQuality.sub)}")

    results = await asyncio.gather(*(one(cid) for cid, _ in due))
    if all(r is None for r in results):
        log.warning("video check: go2rtc restream is out of reach")
        return
    done = datetime.now(timezone.utc)
    async with SessionLocal() as session:
        for (cam_id, fails), ok in zip(due, results):
            if ok is None:
                continue
            _soon.discard(cam_id)
            await session.execute(
                update(Camera)
                .where(Camera.id == cam_id)
                # Kept as it was: a check is not an edit of the camera.
                .values(video_ok=ok, video_checked_at=done, video_fails=0 if ok else fails + 1,
                        updated_at=Camera.updated_at)
            )
        await session.commit()
