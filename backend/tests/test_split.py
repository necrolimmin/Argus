"""Recognition on its own server: the restream address it gets, a password on
go2rtc's RTSP server, and the token on the recognizer's photo check."""

import asyncio
import base64

import httpx

from app.config import get_settings
from app.services import recognizer, video_check
from tests.conftest import add_camera
from tests.test_measure_streams import serve


def _guarded(seen: list[str]):
    """go2rtc with an RTSP password: Basic authorization or 401, and no password in the request line."""
    good = "Basic " + base64.b64encode(b"argus:p@ss").decode()

    async def handler(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        lines = []
        while line := (await reader.readline()).decode().strip():
            lines.append(line)
        seen.append(lines[0])
        cseq = next(x.split(":")[1].strip() for x in lines if x.lower().startswith("cseq"))
        auth = next((x.split(":", 1)[1].strip() for x in lines if x.lower().startswith("authorization")), "")
        if auth != good:
            writer.write(f"RTSP/1.0 401 Unauthorized\r\nCSeq: {cseq}\r\n"
                         'WWW-Authenticate: Basic realm="go2rtc"\r\n\r\n'.encode())
            await writer.drain()
            writer.close()
            return

        # The rest of the conversation is the ordinary fake restream.
        replay = asyncio.StreamReader()
        replay.feed_data(("\r\n".join(lines) + "\r\n\r\n").encode())

        async def pump():
            while chunk := await reader.read(4096):
                replay.feed_data(chunk)
            replay.feed_eof()

        task = asyncio.create_task(pump())
        await serve(replay, writer)
        task.cancel()

    return handler


def _probe(handler, userinfo: str) -> bool | None:
    async def run():
        server = await asyncio.start_server(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        async with server:
            return await video_check.has_video(f"rtsp://{userinfo}127.0.0.1:{port}/s")

    return asyncio.run(run())


def test_restream_password_goes_as_basic_auth():
    seen: list[str] = []
    assert _probe(_guarded(seen), "argus:p%40ss@") is True
    assert all("@" not in line and "argus" not in line for line in seen)
    assert _probe(_guarded([]), "argus:wrong@") is False
    assert _probe(_guarded([]), "") is False


def test_recognizer_gets_its_own_restream_address(client, admin, tree, monkeypatch):
    cam = add_camera(client, admin, tree["section"]["id"], face_recognition=True)
    svc = {"X-Service-Token": "svc"}
    name = f"cam_{cam['id'].replace('-', '')}_sub"

    url = client.get("/api/internal/recognizer/config", headers=svc).json()["cameras"][0]["stream_url"]
    assert url == f"{get_settings().go2rtc_rtsp_url}/{name}"

    monkeypatch.setattr(get_settings(), "recognizer_rtsp_url", "rtsp://argus:pw@10.0.0.5:8554/")
    url = client.get("/api/internal/recognizer/config", headers=svc).json()["cameras"][0]["stream_url"]
    assert url == f"rtsp://argus:pw@10.0.0.5:8554/{name}"


def test_photo_check_carries_the_service_token(monkeypatch):
    seen = {}

    def answer(request: httpx.Request) -> httpx.Response:
        seen["token"] = request.headers.get("x-service-token")
        return httpx.Response(200, json={"embedding": base64.b64encode(b"\0" * 8).decode()})

    real = httpx.AsyncClient

    def client(**kwargs):
        return real(transport=httpx.MockTransport(answer), **kwargs)

    monkeypatch.setattr(recognizer.httpx, "AsyncClient", client)
    assert asyncio.run(recognizer.embed_photo(b"x", "a.jpg")) == b"\0" * 8
    assert seen["token"] == "svc"
