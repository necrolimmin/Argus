"""Whether video comes from each camera: the probe and the schedule of checks."""

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

from app.db import SessionLocal
from app.models import Camera, Device
from app.services import video_check
from tests.conftest import add_camera
from tests.test_measure_streams import serve


async def _refuse(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    """go2rtc's answer when it could not get the stream from the camera."""
    while line := (await reader.readline()).decode().strip():
        if line.lower().startswith("cseq"):
            cseq = line.split(":")[1].strip()
    writer.write(f"RTSP/1.0 404 Not Found\r\nCSeq: {cseq}\r\n\r\n".encode())
    await writer.drain()
    writer.close()


def _probe(handler) -> bool | None:
    async def run():
        server = await asyncio.start_server(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        async with server:
            return await video_check.has_video(f"rtsp://127.0.0.1:{port}/s")

    return asyncio.run(run())


def test_probe_sees_video_or_its_absence():
    assert _probe(serve) is True
    assert _probe(_refuse) is False


def test_probe_without_go2rtc_knows_nothing():
    async def run():
        server = await asyncio.start_server(serve, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        server.close()
        await server.wait_closed()
        return await video_check.has_video(f"rtsp://127.0.0.1:{port}/s")

    assert asyncio.run(run()) is None


def test_checks_wait_longer_after_each_failure():
    now = datetime.now(timezone.utc)
    cam = Camera(id=uuid.uuid4(), video_checked_at=now - timedelta(minutes=6), video_fails=0)
    assert video_check.is_due(cam, now)
    cam.video_fails = 1
    assert video_check.is_due(cam, now)
    cam.video_fails = 2
    assert not video_check.is_due(cam, now)
    cam.video_fails = 9
    cam.video_checked_at = now - timedelta(minutes=59)
    assert not video_check.is_due(cam, now)
    video_check.soon([cam.id])
    assert video_check.is_due(cam, now)
    video_check._soon.clear()


def _set_online(client, device_id: str) -> None:
    async def run():
        async with SessionLocal() as session:
            dev = await session.get(Device, uuid.UUID(device_id))
            dev.online = True
            await session.commit()

    client.portal.call(run)


def _check(client, monkeypatch, answer) -> None:
    async def fake(url: str):
        return answer

    monkeypatch.setattr(video_check, "has_video", fake)
    client.portal.call(video_check.check_videos)


def test_camera_list_tells_a_dead_channel_from_a_dead_device(client, admin, tree, monkeypatch):
    cam = add_camera(client, admin, tree["section"]["id"], "Gate")

    def listed():
        return {c["id"]: c for c in client.get("/api/cameras", headers=admin).json()}[cam["id"]]

    # A device not seen online is not probed.
    _check(client, monkeypatch, False)
    assert listed()["video_ok"] is None

    _set_online(client, cam["device_id"])
    # go2rtc out of reach: nothing is concluded about the camera.
    _check(client, monkeypatch, None)
    assert listed()["video_ok"] is None

    _check(client, monkeypatch, False)
    row = listed()
    assert row["online"] is True and row["video_ok"] is False

    # Not due again for a while; a change to the camera makes it due at once.
    _check(client, monkeypatch, True)
    assert listed()["video_ok"] is False
    video_check.soon([uuid.UUID(cam["id"])])
    _check(client, monkeypatch, True)
    assert listed()["video_ok"] is True
