"""Just enough RTSP to read one video track over TCP: go2rtc's restream and the like."""

import asyncio
import base64
from urllib.parse import unquote, urlsplit, urlunsplit


def bare(url: str) -> str:
    """The address without a user name and password: those never go into a request line."""
    parts = urlsplit(url)
    if "@" not in parts.netloc:
        return url
    return urlunsplit(parts._replace(netloc=parts.netloc.rpartition("@")[2]))


class Rtsp:
    """Just enough RTSP to play one video track over TCP.

    A user name and password in the address are sent as Basic authorization,
    which is what go2rtc asks for when its RTSP server has a password.
    """

    def __init__(self, url: str):
        parts = urlsplit(url)
        self.host, self.port = parts.hostname or "localhost", parts.port or 554
        self.auth = ""
        if parts.username is not None:
            pair = f"{unquote(parts.username)}:{unquote(parts.password or '')}"
            self.auth = "Basic " + base64.b64encode(pair.encode()).decode()
        self.cseq = 0
        self.reader: asyncio.StreamReader | None = None
        self.writer: asyncio.StreamWriter | None = None

    async def open(self) -> None:
        self.reader, self.writer = await asyncio.wait_for(asyncio.open_connection(self.host, self.port), 5)

    async def request(self, method: str, url: str, headers: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
        self.cseq += 1
        lines = [f"{method} {bare(url)} RTSP/1.0", f"CSeq: {self.cseq}", "User-Agent: argus-measure"]
        if self.auth:
            lines.append(f"Authorization: {self.auth}")
        lines += [f"{k}: {v}" for k, v in headers.items()]
        self.writer.write(("\r\n".join(lines) + "\r\n\r\n").encode())
        await self.writer.drain()
        while True:
            first = await self.reader.readexactly(1)
            if first == b"$":  # media that came before the answer
                head = await self.reader.readexactly(3)
                await self.reader.readexactly(int.from_bytes(head[1:], "big"))
                continue
            status_line = (first + await self.reader.readline()).decode("latin-1")
            if status_line.startswith("RTSP/"):
                break
        found: dict[str, str] = {}
        while line := (await self.reader.readline()).decode("latin-1").strip():
            key, _, value = line.partition(":")
            found[key.strip().lower()] = value.strip()
        size = int(found.get("content-length", "0") or 0)
        body = await self.reader.readexactly(size) if size else b""
        return int(status_line.split()[1]), found, body

    async def packet(self) -> tuple[int, bytes]:
        while True:
            first = await self.reader.readexactly(1)
            if first == b"$":
                head = await self.reader.readexactly(3)
                return head[0], await self.reader.readexactly(int.from_bytes(head[1:], "big"))
            await self.reader.readline()  # a stray text message

    def close(self) -> None:
        if self.writer:
            self.writer.close()


def video_track(sdp: str, base: str) -> tuple[str, str]:
    """The video codec and the address to SETUP it."""
    codec = control = ""
    video = False
    for raw in sdp.splitlines():
        line = raw.strip()
        if line.startswith("m="):
            video = line.startswith("m=video")
        elif video and line.startswith("a=rtpmap:") and not codec:
            codec = line.split()[1].split("/")[0].upper()
        elif video and line.startswith("a=control:") and not control:
            control = line[len("a=control:"):]
    if not control:
        return codec, ""
    if control.startswith("rtsp://"):
        return codec, control
    return codec, base.rstrip("/") + "/" + control
