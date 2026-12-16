"""How long cameras take to show a picture, measured at go2rtc.

    docker compose exec backend python -m app.tools.measure_streams
    docker compose exec backend python -m app.tools.measure_streams --count 30
    docker compose exec backend python -m app.tools.measure_streams --name "Склад" --main

For each camera it reads the stream from go2rtc's RTSP restream, as the
recognizer does, and times the answer to DESCRIBE (when nobody watches the
camera, that is go2rtc connecting to it), the first packet, the first key
frame (the earliest moment a player can show a picture) and the time between
key frames. While the first reader is still connected a second one is
opened: its wait for a key frame shows whether a newcomer to a stream that is
already open gets a picture at once or waits for the camera's next key frame.

Nothing printed carries a password: the restream needs none, and only the
names of cameras are read from the database. ISUP and cloud streams are
woken up by the backend itself when someone watches; they are measured only
when they are already arriving.
"""

import argparse
import asyncio
import statistics
import time
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from sqlalchemy import select

from app.config import get_settings
from app.db import SessionLocal
from app.models import Camera, CameraVendor, StreamQuality
from app.services.streams import go2rtc, playable_quality, stream_name

PUSHED = (CameraVendor.isup, CameraVendor.cloud)
CLOCK = 90000  # RTP clock of video


@dataclass
class Reading:
    """One reader of one stream; times are seconds from its own start."""

    describe: float | None = None
    first_packet: float | None = None
    first_key: float | None = None
    codec: str = ""
    keys: list[float] = field(default_factory=list)  # key frames on the stream's own clock
    frames: int = 0
    span: float = 0.0
    error: str = ""

    @property
    def interval(self) -> float | None:
        if len(self.keys) < 2:
            return None
        gaps = [b - a for a, b in zip(self.keys, self.keys[1:])]
        return sum(gaps) / len(gaps)

    @property
    def fps(self) -> float | None:
        return (self.frames - 1) / self.span if self.frames > 1 and self.span > 0 else None


class Rtsp:
    """Just enough RTSP to play one video track over TCP."""

    def __init__(self, url: str):
        parts = urlsplit(url)
        self.host, self.port = parts.hostname or "localhost", parts.port or 554
        self.cseq = 0
        self.reader: asyncio.StreamReader | None = None
        self.writer: asyncio.StreamWriter | None = None

    async def open(self) -> None:
        self.reader, self.writer = await asyncio.wait_for(asyncio.open_connection(self.host, self.port), 5)

    async def request(self, method: str, url: str, headers: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
        self.cseq += 1
        lines = [f"{method} {url} RTSP/1.0", f"CSeq: {self.cseq}", "User-Agent: argus-measure"]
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


def _h264_key(nal_type: int) -> bool:
    return nal_type == 5


def _h265_key(nal_type: int) -> bool:
    return 16 <= nal_type <= 21


def is_key(codec: str, p: bytes) -> bool:
    """Does this RTP payload start a key frame?"""
    if not p:
        return False
    if codec == "H264":
        t = p[0] & 0x1F
        if t == 24:  # several units in one packet
            i = 1
            while i + 2 < len(p):
                size = int.from_bytes(p[i:i + 2], "big")
                if _h264_key(p[i + 2] & 0x1F):
                    return True
                i += 2 + size
            return False
        if t == 28:  # a unit in pieces: only its first piece counts
            return len(p) > 1 and bool(p[1] & 0x80) and _h264_key(p[1] & 0x1F)
        return _h264_key(t)
    if codec in ("H265", "HEVC"):
        t = (p[0] >> 1) & 0x3F
        if t == 48:
            i = 2
            while i + 2 < len(p):
                size = int.from_bytes(p[i:i + 2], "big")
                if _h265_key((p[i + 2] >> 1) & 0x3F):
                    return True
                i += 2 + size
            return False
        if t == 49:
            return len(p) > 2 and bool(p[2] & 0x80) and _h265_key(p[2] & 0x3F)
        return _h265_key(t)
    return False


async def read(url: str, seconds: float, keys_needed: int, on_key: asyncio.Event | None = None,
               hold: asyncio.Event | None = None) -> Reading:
    """Plays the stream until enough key frames came (and `hold` is set) or time is up."""
    res = Reading()
    t0 = time.monotonic()
    rtsp = Rtsp(url)
    try:
        await rtsp.open()
        status, headers, body = await asyncio.wait_for(rtsp.request("DESCRIBE", url, {"Accept": "application/sdp"}), 25)
        if status != 200:
            res.error = "go2rtc не знает этот поток" if status == 404 else f"go2rtc ответил {status}"
            return res
        res.describe = time.monotonic() - t0
        res.codec, track = video_track(body.decode("utf-8", "replace"), headers.get("content-base") or url)
        if not track:
            res.error = "в потоке нет видео"
            return res
        status, headers, _ = await asyncio.wait_for(
            rtsp.request("SETUP", track, {"Transport": "RTP/AVP/TCP;unicast;interleaved=0-1"}), 10)
        if status != 200:
            res.error = f"SETUP: {status}"
            return res
        session = headers.get("session", "").split(";")[0]
        status, _, _ = await asyncio.wait_for(rtsp.request("PLAY", url, {"Session": session, "Range": "npt=0.000-"}), 10)
        if status != 200:
            res.error = f"PLAY: {status}"
            return res

        end = time.monotonic() + seconds
        first_ts = prev_ts = None
        while (left := end - time.monotonic()) > 0:
            try:
                channel, pkt = await asyncio.wait_for(rtsp.packet(), left)
            except asyncio.TimeoutError:
                break
            if channel != 0 or len(pkt) < 12:
                continue
            offset = 12 + 4 * (pkt[0] & 0x0F)
            if pkt[0] & 0x10 and len(pkt) >= offset + 4:
                offset += 4 + 4 * int.from_bytes(pkt[offset + 2:offset + 4], "big")
            ts = int.from_bytes(pkt[4:8], "big")
            now = time.monotonic() - t0
            if res.first_packet is None:
                res.first_packet = now
                first_ts = ts
            at = ((ts - first_ts) & 0xFFFFFFFF) / CLOCK
            if ts != prev_ts:
                res.frames += 1
                res.span = at
                prev_ts = ts
            if is_key(res.codec, pkt[offset:]) and (not res.keys or at - res.keys[-1] > 0.001):
                res.keys.append(at)
                if res.first_key is None:
                    res.first_key = now
                    if on_key:
                        on_key.set()
            if len(res.keys) >= keys_needed and (hold is None or hold.is_set()):
                break
        if res.first_packet is None:
            res.error = "данные не пришли"
        elif res.first_key is None:
            res.error = "нет ключевого кадра"
    except asyncio.TimeoutError:
        res.error = "нет ответа"
    except (OSError, asyncio.IncompleteReadError, ValueError, IndexError) as e:
        res.error = type(e).__name__
    finally:
        rtsp.close()
    return res


async def stream_state(name: str) -> tuple[bool, int]:
    """Whether go2rtc already receives the stream, and how many read it; no addresses."""
    try:
        r = await go2rtc().client.get("/api/streams", params={"src": name})
        if r.status_code != 200:
            return False, 0
        body = r.json() or {}
        return any(p.get("medias") for p in body.get("producers") or []), len(body.get("consumers") or [])
    except Exception:  # noqa: BLE001
        return False, 0


async def measure(url: str, seconds: float) -> tuple[Reading, Reading | None]:
    """A first reader, and a second one that joins once the first has a picture."""
    key, hold = asyncio.Event(), asyncio.Event()
    first = asyncio.create_task(read(url, seconds, 3, on_key=key, hold=hold))
    second = None
    waiting = asyncio.create_task(key.wait())
    await asyncio.wait({first, waiting}, timeout=seconds + 40, return_when=asyncio.FIRST_COMPLETED)
    waiting.cancel()
    if key.is_set() and not first.done():
        second = await read(url, seconds, 1)
    hold.set()
    return await first, second


def pick(cams: list[Camera], count: int) -> list[Camera]:
    """A spread: one camera per device first, the makes taking turns; then the rest."""
    by_device: dict = {}
    for c in sorted(cams, key=lambda c: (c.device.name, c.channel)):
        by_device.setdefault(c.device_id, []).append(c)
    firsts: dict = {}
    for group in by_device.values():
        firsts.setdefault(group[0].device.vendor.value, []).append(group[0])
    chosen: list[Camera] = []
    queues = [list(v) for _, v in sorted(firsts.items())]
    while len(chosen) < count and any(queues):
        for q in queues:
            if q and len(chosen) < count:
                chosen.append(q.pop(0))
    rest = [c for group in by_device.values() for c in group[1:]]
    return chosen + rest[: max(0, count - len(chosen))]


def num(x: float) -> str:
    return f"{x:.1f}".replace(".", ",")


def sec(x: float | None) -> str:
    return "—" if x is None else f"{num(x)} с"


def cut(text: str, width: int) -> str:
    return text if len(text) <= width else text[: width - 1] + "…"


async def main() -> None:
    ap = argparse.ArgumentParser(description="Сколько камеры подключаются и через сколько дают картинку.")
    ap.add_argument("--count", type=int, default=15, help="сколько камер проверить (по умолчанию 15)")
    ap.add_argument("--all", action="store_true", help="проверить все включённые камеры")
    ap.add_argument("--name", default="", help="только камеры, в названии которых есть этот текст")
    ap.add_argument("--main", action="store_true", help="основной поток вместо дополнительного")
    ap.add_argument("--seconds", type=float, default=10, help="сколько секунд читать каждый поток")
    args = ap.parse_args()

    async with SessionLocal() as session:
        cams = list((await session.scalars(select(Camera).where(Camera.enabled.is_(True)))).unique().all())
    if args.name:
        needle = args.name.casefold()
        cams = [c for c in cams if needle in c.name.casefold() or needle in c.device.name.casefold()]
    else:
        cams = [c for c in cams if c.device.online is not False]
    cams = cams if args.all or args.name else pick(cams, args.count)
    if not cams:
        print("Нет камер для проверки.")
        return

    base = get_settings().go2rtc_rtsp_url.rstrip("/")
    wanted = StreamQuality.main if args.main else StreamQuality.sub
    print(f"Камер к проверке: {len(cams)}, поток: {'основной' if args.main else 'дополнительный'}, "
          f"на каждую до {args.seconds:.0f} с.\n")

    rows = []
    for i, cam in enumerate(cams, 1):
        quality = playable_quality(cam, wanted)
        name = stream_name(cam.id, quality)
        was_open, readers = await stream_state(name)
        vendor = cam.device.vendor
        label = f"{cam.name} ({cam.device.name})" if cam.name != cam.device.name else cam.name
        print(f"[{i}/{len(cams)}] {cut(label, 60)} …", flush=True)
        if vendor in PUSHED and not was_open:
            rows.append((cam, vendor, was_open, readers, None, None, "облако/ISUP: открывается, когда смотрят на сайте"))
            continue
        first, second = await measure(f"{base}/{name}", args.seconds)
        rows.append((cam, vendor, was_open, readers, first, second, first.error))

    head = ("Камера", "Тип", "Поток", "Кодек", "К/с", "Ответ", "Данные", "Картинка", "Ключ. кадр", "2-й зритель")
    widths = (30, 10, 9, 6, 5, 7, 7, 9, 11, 11)
    print()
    print("  ".join(h.ljust(w) for h, w in zip(head, widths)))
    print("  ".join("-" * w for w in widths))
    for cam, vendor, was_open, readers, first, second, note in rows:
        state = f"открыт:{readers}" if was_open else "закрыт"
        if first is None:
            cells = (cut(cam.name, 30), vendor.value, state, "", "", "", "", "", "", "")
        else:
            fps = first.fps
            cells = (
                cut(cam.name, 30), vendor.value, state, first.codec or "?",
                "—" if fps is None else f"{fps:.0f}",
                sec(first.describe), sec(first.first_packet), sec(first.first_key),
                "—" if first.interval is None else f"раз в {num(first.interval)} с",
                sec(second.first_key if second else None),
            )
        line = "  ".join(str(c).ljust(w) for c, w in zip(cells, widths))
        print(line + (f"  {note}" if note else ""))

    print("\nКолонки: Ответ — go2rtc ответил (если поток был закрыт, это подключение к камере); "
          "Данные — пришли первые кадры; Картинка — пришёл ключевой кадр, раньше плеер ничего не покажет; "
          "2-й зритель — через сколько картинка у того, кто открывает уже открытый поток.")

    measured = [(cam, v, was_open, f, s) for cam, v, was_open, _, f, s, _ in rows if f and not f.error]
    if not measured:
        return
    print("\nВыводы:")
    cold = [f for _, _, was_open, f, _ in measured if not was_open]
    if cold:
        connect = statistics.mean(f.describe for f in cold)
        print(f"  • Поток был закрыт ({len(cold)}): картинка в среднем через "
              f"{num(statistics.mean(f.first_key for f in cold))} с, из них подключение к камере {num(connect)} с."
              + (" Подключение уберёт предзагрузка потоков." if connect >= 0.3 else ""))
    seconds_ = [s.first_key for *_, s in measured if s and s.first_key is not None]
    if seconds_:
        avg = statistics.mean(seconds_)
        if avg > 0.5:
            print(f"  • Даже в уже открытом потоке новый зритель ждёт картинку {num(avg)} с: "
                  "go2rtc не отдаёт её сразу, а ждёт следующий ключевой кадр камеры.")
        else:
            print(f"  • В уже открытом потоке картинка приходит почти сразу ({num(avg)} с).")
    rare = [cam.name for cam, _, _, f, _ in measured if f.interval and f.interval > 2.05]
    if rare:
        print(f"  • Ключевой кадр реже, чем раз в 2 с ({len(rare)}): {', '.join(cut(n, 25) for n in rare[:10])}"
              f"{' …' if len(rare) > 10 else ''}. На камере: интервал I-кадров = частоте кадров, H.264+/H.265+ выключить.")
    hevc = [cam.name for cam, _, _, f, _ in measured if f.codec in ("H265", "HEVC")]
    if hevc:
        print(f"  • Кодек H.265 ({len(hevc)}): {', '.join(cut(n, 25) for n in hevc[:10])}"
              f"{' …' if len(hevc) > 10 else ''}. Браузер покажет их запасным путём; лучше H.264 на доп. потоке.")


if __name__ == "__main__":
    asyncio.run(main())
