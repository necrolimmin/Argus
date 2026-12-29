from datetime import datetime

import numpy as np

from argus_recognizer.config import Config
from argus_recognizer.schedule import is_scheduled
from argus_recognizer.tracker import CameraTracker, Face

CFG = Config()
WORKDAY = [{"days": [1, 2, 3, 4, 5], "start": "07:00", "end": "20:00"}]
NIGHT = [{"days": [5], "start": "20:00", "end": "06:00"}]


def test_schedule_windows():
    monday = datetime(2026, 10, 19, 8, 0)
    assert is_scheduled([], monday)
    assert is_scheduled(WORKDAY, monday)
    assert not is_scheduled(WORKDAY, monday.replace(hour=20))
    assert not is_scheduled(WORKDAY, datetime(2026, 10, 24, 9, 0))  # Saturday
    # Friday night runs into Saturday morning.
    assert is_scheduled(NIGHT, datetime(2026, 10, 23, 22, 0))
    assert is_scheduled(NIGHT, datetime(2026, 10, 24, 5, 59))
    assert not is_scheduled(NIGHT, datetime(2026, 10, 24, 6, 0))


def _vec(seed: int) -> np.ndarray:
    v = np.random.default_rng(seed).normal(size=512).astype(np.float32)
    return v / np.linalg.norm(v)


def _face(x: float, seed: int, size: float = 120) -> Face:
    return Face(bbox=np.array([x, 100, x + size, 100 + size], np.float32), det_score=0.9, embedding=_vec(seed))


FRAME = np.zeros((480, 640, 3), np.uint8)
known = _vec(1)


def match(emb):
    return ("emp-1", float(emb @ known))


def test_recognized_is_deduplicated():
    t = CameraTracker(CFG, dedup_seconds=60, match_threshold=0.45)
    events = []
    for i in range(30):  # ten seconds at 3 fps
        events += t.update([_face(100 + i, 1)], FRAME, 1000 + i / 3, match)
    assert [e.kind for e in events] == ["recognized"]
    later = t.update([_face(100, 1)], FRAME, 1061, match)
    assert [e.kind for e in later] == ["recognized"]


def test_unknown_reported_once_when_face_leaves():
    t = CameraTracker(CFG, dedup_seconds=60, match_threshold=0.45)
    events = []
    for i in range(6):
        size = 80 + i * 10  # walking towards the camera
        events += t.update([_face(200, 7, size)], FRAME, 1000 + i * 0.2, match)
    assert events == []
    events += t.update([], FRAME, 1003, match)
    assert [e.kind for e in events] == ["unknown"]
    assert events[0].face.size == 130  # the best (largest) frame

    # The same stranger coming back within the dedup window is not repeated.
    for i in range(3):
        events += t.update([_face(200, 7)], FRAME, 1010 + i * 0.2, match)
    events += t.update([], FRAME, 1013, match)
    assert len(events) == 1


def test_single_frame_and_tiny_faces_are_ignored():
    t = CameraTracker(CFG, dedup_seconds=60, match_threshold=0.45)
    events = t.update([_face(50, 9)], FRAME, 1000, match)
    events += t.update([], FRAME, 1005, match)
    for i in range(5):
        events += t.update([_face(300, 11, size=30)], FRAME, 1010 + i * 0.2, match)
    events += t.update([], FRAME, 1015, match)
    assert events == []


# --- key frames only while idle -----------------------------------------------

from argus_recognizer.stream import CameraReader, KeyGate  # noqa: E402


def _feed(gate: KeyGate, idle: bool, frames: int, fps: float, gop: int, start: int = 0) -> list[int]:
    """Frame numbers the gate lets through, for a stream with a key frame every `gop` frames."""
    return [n for n in range(start, start + frames) if gate.admit(n % gop == 0, n / fps, idle)]


def test_idle_decodes_only_frequent_key_frames():
    gate = KeyGate(1.2)
    # Until the gap between key frames is known, everything is decoded.
    assert _feed(gate, True, 26, 25, 25) == list(range(26))
    assert gate.gap == 1.0
    # Idle with a key frame every second: only key frames.
    assert _feed(gate, True, 55, 25, 25, start=26) == [50, 75]
    # A face shows up mid-way between key frames: frames were skipped since the
    # last key frame, so decoding resumes at the next one, then every frame.
    assert _feed(gate, False, 35, 25, 25, start=81) == list(range(100, 116))
    # Right after a decoded key frame nothing was skipped: decoding goes on at once.
    gate2 = KeyGate(1.2)
    _feed(gate2, True, 126, 25, 25)
    assert _feed(gate2, False, 5, 25, 25, start=126) == [126, 127, 128, 129, 130]


def test_rare_key_frames_keep_every_frame():
    gate = KeyGate(1.2)
    # A key frame every 2 s: skipping would delay the first sighting, so nothing is skipped.
    assert _feed(gate, True, 120, 25, 50) == list(range(120))
    assert gate.gap == 2.0 and not gate.keys_only_possible
    assert not KeyGate(0).keys_only_possible


def test_reader_decodes_key_frames_only_when_idle(tmp_path):
    import av

    path = tmp_path / "cam.mp4"
    with av.open(str(path), "w") as out:
        st = out.add_stream("libx264", rate=25)
        st.width, st.height, st.pix_fmt = 64, 48, "yuv420p"
        st.options = {"g": "25", "keyint_min": "25", "sc_threshold": "0", "bf": "0"}
        for n in range(100):
            img = np.full((48, 64, 3), n * 2 % 255, dtype=np.uint8)
            for packet in st.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                out.mux(packet)
        for packet in st.encode():
            out.mux(packet)

    import threading

    from argus_recognizer import stream as stream_mod

    def decoded(idle: bool) -> int:
        admitted = []

        class Counting(KeyGate):
            def admit(self, key, ts, idle):
                ok = super().admit(key, ts, idle)
                admitted.append(ok)
                return ok

        real = stream_mod.KeyGate
        stream_mod.KeyGate = Counting
        try:
            reader = CameraReader("c" * 8, str(path), threading.Event(), key_gap=1.2, threads=2)
            reader.idle = idle
            reader._read()
        finally:
            stream_mod.KeyGate = real
        return sum(admitted)

    # The first key frame is read while the stream is probed and dropped
    # (fflags=nobuffer, as for a camera), so decoding starts at the second one.
    # Busy: every frame from there, 75. Idle: the key frame at 1 s and the frames
    # after it until the gap is known at 2 s, then key frames only: 1 + 24 + 2.
    assert decoded(False) == 75
    assert decoded(True) == 27


def test_photo_check_needs_the_service_token():
    from argus_recognizer.main import token_ok

    assert token_ok("svc", "svc")
    assert not token_ok("other", "svc")
    assert not token_ok("", "svc")
    assert not token_ok(None, "svc")


def test_restream_password_stays_out_of_logs():
    from argus_recognizer.stream import masked

    text = "Server returned 401 Unauthorized: 'rtsp://argus:3f9a@10.0.0.5:8554/cam_ab_sub'"
    assert masked(text) == "Server returned 401 Unauthorized: 'rtsp://***@10.0.0.5:8554/cam_ab_sub'"
    assert masked("rtsp://go2rtc:8554/cam_ab_sub") == "rtsp://go2rtc:8554/cam_ab_sub"
