import asyncio
import logging
import uuid

import httpx
from fastapi import APIRouter, HTTPException, Request, Response, WebSocket, status
from sqlalchemy import select
from websockets.asyncio.client import connect as ws_connect
from websockets.exceptions import WebSocketException

from app.db import SessionLocal
from app.deps import AdminUser, CurrentUser, Session, can_watch, scope_path, user_from_token, viewer_cameras
from app.models import Camera, CameraVendor, OrgUnit, StreamQuality, User, UserRole
from app.schemas import CameraOut, CamerasEnabled, CameraUpdate
from app.services import cloud, isup, video_check
from app.services.folders import folder_of_unit
from app.services.org import get_unit_in_scope
from app.services.outages import aware
from app.services.streams import (
    Go2rtcError,
    go2rtc,
    has_video,
    playable_quality,
    safe_register,
    safe_unregister,
    stream_name,
)

log = logging.getLogger(__name__)

router = APIRouter(prefix="/cameras", tags=["cameras"])


def _out(cam: Camera, user: User) -> CameraOut:
    out = CameraOut.model_validate(cam)
    # A camera is reachable when its device is: the status job checks devices.
    out.online = cam.device.online
    out.last_seen_at = aware(cam.device.last_seen_at) if cam.device.last_seen_at else None
    if user.role != UserRole.admin:
        # A raw stream link may carry the device's login; only admins need it.
        out.rtsp_main = out.rtsp_sub = ""
    return out


async def _camera_in_scope(session, user, camera_id: uuid.UUID) -> Camera:
    cam = await session.get(Camera, camera_id)
    if cam is None or not can_watch(user, cam):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "camera_not_found")
    return cam


async def open_stream(cam: Camera, quality: StreamQuality) -> str:
    """Wakes the camera's stream if it is opened on demand; returns its go2rtc name.

    A cloud camera the cloud lists as off, or one whose video the bridge
    reports it cannot get, is refused at once with the reason, instead of
    letting go2rtc fail on the placeholder address and the page retry.
    """
    if cam.device.vendor == CameraVendor.isup and isup.enabled():
        await isup.touch(cam, quality)
    elif cam.device.vendor == CameraVendor.cloud:
        quality = playable_quality(cam, quality)
        if cam.device.online is False:
            raise HTTPException(status.HTTP_409_CONFLICT, "cloud_offline")
        await cloud.touch(cam, quality)
        name = stream_name(cam.id, quality)
        st = (cloud.stream_state(cam).get(quality.value) or {}).get("state")
        if st in ("offline", "encrypted") and not await has_video(name):
            raise HTTPException(status.HTTP_409_CONFLICT, f"cloud_{st}")
    return stream_name(cam.id, quality)


async def answer_offer(cam: Camera, quality: StreamQuality, offer: str) -> str:
    """go2rtc's SDP answer to a browser's offer for this camera."""
    if not cam.enabled:
        raise HTTPException(status.HTTP_409_CONFLICT, "camera_disabled")
    name = await open_stream(cam, quality)
    try:
        try:
            return await go2rtc().webrtc(name, offer)
        except LookupError:
            await go2rtc().register(cam)
            return await go2rtc().webrtc(name, offer)
    except (LookupError, Go2rtcError, httpx.HTTPError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "stream_unavailable") from exc


@router.get("", response_model=list[CameraOut])
async def list_cameras(
    user: CurrentUser,
    session: Session,
    org_unit_id: uuid.UUID | None = None,
    face_recognition: bool | None = None,
):
    """Cameras attached to the unit or anywhere below it."""
    query = select(Camera).join(Camera.org_unit).order_by(Camera.name)
    if user.role == UserRole.viewer:
        # A viewer has no units: their list is the cameras and folders given to them.
        query = query.where(viewer_cameras(user))
        org_unit_id = None
    prefix = scope_path(user) if user.role != UserRole.viewer else None
    if prefix is not None:
        query = query.where(OrgUnit.path.startswith(prefix))
    if org_unit_id is not None:
        unit = await get_unit_in_scope(session, user, org_unit_id)
        query = query.where(OrgUnit.path.startswith(unit.path))
    if face_recognition is not None:
        query = query.where(Camera.face_recognition == face_recognition)
    return [_out(c, user) for c in (await session.scalars(query)).unique().all()]


@router.post("/enabled", response_model=list[CameraOut])
async def set_enabled(body: CamerasEnabled, user: AdminUser, session: Session):
    """Turns the listed channels on or off; a disabled one leaves go2rtc and the checks."""
    ids = list(dict.fromkeys(body.ids))
    changed: list[uuid.UUID] = []
    for cid in ids:
        cam = await _camera_in_scope(session, user, cid)
        if cam.enabled != body.enabled:
            cam.enabled = body.enabled
            changed.append(cam.id)
    await session.commit()
    # Columns the database fills on update are expired by the commit.
    cams = [await session.get(Camera, cid, populate_existing=True) for cid in ids]
    for cam in cams:
        if cam.id in changed:
            await safe_register(cam)
    if body.enabled and changed:
        video_check.soon(changed)
    return [_out(c, user) for c in cams]


@router.get("/{camera_id}", response_model=CameraOut)
async def get_camera(camera_id: uuid.UUID, user: CurrentUser, session: Session):
    return _out(await _camera_in_scope(session, user, camera_id), user)


@router.put("/{camera_id}", response_model=CameraOut)
async def update_camera(camera_id: uuid.UUID, body: CameraUpdate, user: AdminUser, session: Session):
    """Channel settings. Address and credentials are changed on the device."""
    cam = await _camera_in_scope(session, user, camera_id)
    await get_unit_in_scope(session, user, body.org_unit_id)
    streams_changed = (cam.rtsp_main, cam.rtsp_sub, cam.enabled) != (body.rtsp_main, body.rtsp_sub, body.enabled)
    # A folder is kept unless one is named; it cannot follow the camera to another unit.
    folder_id = body.folder_id if "folder_id" in body.model_fields_set else cam.folder_id
    if folder_id is not None:
        if "folder_id" in body.model_fields_set:
            await folder_of_unit(session, folder_id, body.org_unit_id)
        elif cam.org_unit_id != body.org_unit_id:
            folder_id = None
    data = body.model_dump(exclude={"schedule", "folder_id"})
    cam.folder_id = folder_id
    for key, value in data.items():
        setattr(cam, key, value)
    cam.schedule = [w.model_dump() for w in body.schedule]
    await session.commit()
    cam = await session.get(Camera, cam.id, populate_existing=True)
    if streams_changed:
        await safe_register(cam)
        video_check.soon([cam.id])
    return _out(cam, user)


@router.delete("/{camera_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_camera(camera_id: uuid.UUID, user: AdminUser, session: Session):
    """Removes one channel; a single-camera device goes with its last camera."""
    cam = await _camera_in_scope(session, user, camera_id)
    device = cam.device
    await session.delete(cam)
    await session.flush()
    await session.refresh(device)
    if not device.cameras:
        await session.delete(device)
    await session.commit()
    await safe_unregister(camera_id)


@router.post("/{camera_id}/webrtc", response_class=Response)
async def webrtc(
    camera_id: uuid.UUID,
    user: CurrentUser,
    session: Session,
    request: Request,
    quality: StreamQuality = StreamQuality.sub,
):
    """Exchanges the browser's SDP offer with go2rtc.

    Only the handshake passes through the backend; the video itself flows
    straight from go2rtc to the browser.
    """
    offer = (await request.body()).decode()
    cam = await _camera_in_scope(session, user, camera_id)
    return Response(await answer_offer(cam, quality, offer), media_type="application/sdp")


@router.websocket("/{camera_id}/mse")
async def mse(ws: WebSocket, camera_id: uuid.UUID, token: str = "", quality: StreamQuality = StreamQuality.sub):
    """Relays go2rtc's MSE stream (fragmented MP4 over WebSocket).

    Used when WebRTC cannot carry the camera's codec: browsers play H.265
    through MSE with hardware decoding, so cameras left on H.265 still work
    without re-encoding on the server.
    """
    async with SessionLocal() as session:
        user = await user_from_token(session, token)
        cam = await session.get(Camera, camera_id)
        allowed = user is not None and cam is not None and cam.enabled and can_watch(user, cam)
    if not allowed:
        await ws.close(code=status.WS_1008_POLICY_VIOLATION)
        return

    await relay_mse(ws, cam, quality)


async def relay_mse(ws: WebSocket, cam: Camera, quality: StreamQuality) -> None:
    """Accepts the socket and pipes go2rtc's MSE stream through it until either side leaves."""
    camera_id = cam.id
    await ws.accept()
    try:
        name = await open_stream(cam, quality)
    except HTTPException as exc:
        # The page shows why, as it does for WebRTC.
        await ws.send_json({"type": "error", "value": exc.detail})
        await ws.close()
        return
    try:
        await go2rtc().ensure(cam, name)
        async with ws_connect(go2rtc().ws_url(name), max_size=None) as upstream:

            async def to_go2rtc():
                while True:
                    msg = await ws.receive()
                    if msg["type"] == "websocket.disconnect":
                        return
                    if msg.get("text") is not None:
                        await upstream.send(msg["text"])
                    elif msg.get("bytes") is not None:
                        await upstream.send(msg["bytes"])

            async def to_browser():
                async for msg in upstream:
                    if isinstance(msg, str):
                        await ws.send_text(msg)
                    else:
                        await ws.send_bytes(msg)

            tasks = [asyncio.create_task(to_go2rtc()), asyncio.create_task(to_browser())]
            _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
    except (OSError, httpx.HTTPError, WebSocketException) as exc:
        log.info("mse relay for %s ended: %s", camera_id, exc)
    except Exception as exc:  # noqa: BLE001  (client went away mid-send)
        log.debug("mse relay for %s closed: %s", camera_id, exc)
    finally:
        try:
            await ws.close()
        except RuntimeError:
            pass
