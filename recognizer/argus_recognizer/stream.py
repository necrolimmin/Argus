import logging
import re
import threading
import time

import numpy as np

log = logging.getLogger(__name__)

_USERINFO = re.compile(r"(rtsps?://)[^@/\s]*@")


def masked(text: str) -> str:
    """Error text without the password of go2rtc's restream (PyAV quotes the address)."""
    return _USERINFO.sub(r"\1***@", text)


class KeyGate:
    """Which packets go to the decoder.

    Every packet normally. While the camera is idle and its key frames come
    at least every `max_gap` seconds, only key frames: a key frame decodes on
    its own, the frames between need the ones before them. When the camera
    turns active, decoding resumes at the next key frame, at most `max_gap`
    later. The gap is measured on the stream's own clock from the key frame
    flags, which are seen whether or not a packet is decoded.
    """

    def __init__(self, max_gap: float):
        self.max_gap = max_gap
        self.gap: float | None = None
        self._last_key: float | None = None
        self._synced = False

    @property
    def keys_only_possible(self) -> bool:
        return self.max_gap > 0 and self.gap is not None and self.gap <= self.max_gap

    def admit(self, key: bool, ts: float | None, idle: bool) -> bool:
        if key:
            if ts is not None:
                if self._last_key is not None and ts > self._last_key:
                    gap = ts - self._last_key
                    self.gap = gap if self.gap is None else 0.7 * self.gap + 0.3 * gap
                self._last_key = ts
            self._synced = True
            return True
        if idle and self.keys_only_possible:
            # Skipped: the frames after this one cannot be decoded until the next key frame.
            self._synced = False
            return False
        return self._synced


class CameraReader(threading.Thread):
    """Decodes one RTSP stream and offers frames at the current sample rate.

    Only the newest due frame is kept: if inference falls behind, stale
    frames are dropped instead of queueing up and adding delay. While `idle`
    is set (nobody in the scene) only key frames are decoded where the
    camera sends them often enough, see KeyGate.
    """

    def __init__(self, camera_id: str, url: str, wake: threading.Event, *,
                 key_gap: float = 1.2, threads: int = 2):
        super().__init__(name=f"cam-{camera_id[:8]}", daemon=True)
        self.camera_id = camera_id
        self.url = url
        self.fps = 1.0
        self.idle = True
        self.threads = threads
        self.gate = KeyGate(key_gap)
        self._wake = wake
        self._halt = threading.Event()
        self._lock = threading.Lock()
        self._pending: tuple[np.ndarray, float] | None = None
        self.connected = False

    def stop(self) -> None:
        self._halt.set()

    def take(self) -> tuple[np.ndarray, float] | None:
        with self._lock:
            item, self._pending = self._pending, None
        return item

    def run(self) -> None:
        backoff = 2.0
        while not self._halt.is_set():
            try:
                self._read()
                backoff = 2.0
            except Exception as exc:  # noqa: BLE001
                log.warning("camera %s: %s", self.camera_id, masked(str(exc)))
            self.connected = False
            if self._halt.wait(backoff):
                break
            backoff = min(backoff * 2, 30.0)

    def _read(self) -> None:
        import av

        options = {"rtsp_transport": "tcp", "timeout": "5000000", "fflags": "nobuffer"}
        with av.open(self.url, options=options, timeout=10) as container:
            stream = container.streams.video[0]
            stream.thread_type = "AUTO"
            stream.codec_context.thread_count = max(1, self.threads)
            base = stream.time_base
            self.gate = KeyGate(self.gate.max_gap)
            self.connected = True
            log.info("camera %s connected", self.camera_id)
            next_at = 0.0
            for packet in container.demux(stream):
                if self._halt.is_set():
                    return
                if packet.size == 0:
                    continue
                ts = float(packet.pts * base) if packet.pts is not None and base else None
                if not self.gate.admit(packet.is_keyframe, ts, self.idle):
                    continue
                for frame in packet.decode():
                    now = time.time()
                    if now < next_at:
                        continue
                    next_at = now + 1.0 / max(self.fps, 0.1)
                    image = frame.to_ndarray(format="bgr24")
                    with self._lock:
                        self._pending = (image, now)
                    self._wake.set()
