"""The stream timing tool, against a small fake RTSP server."""

import asyncio

from app.tools.measure_streams import is_key, measure, video_track

SDP = (
    "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n"
    "m=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=control:trackID=0\r\n"
    "m=audio 0 RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\na=control:trackID=1\r\n"
)


def rtp(ts: int, payload: bytes, seq: int) -> bytes:
    header = bytes([0x80, 96]) + seq.to_bytes(2, "big") + ts.to_bytes(4, "big") + b"\x00\x00\x00\x01"
    pkt = header + payload
    return b"$\x00" + len(pkt).to_bytes(2, "big") + pkt


async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    """Answers DESCRIBE, SETUP and PLAY, then sends 10 fps with a key frame every second."""
    try:
        while True:
            request = []
            while line := (await reader.readline()).decode().strip():
                request.append(line)
            if not request:
                return
            method = request[0].split()[0]
            cseq = next(x.split(":")[1].strip() for x in request if x.lower().startswith("cseq"))
            if method == "DESCRIBE":
                writer.write(f"RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\nContent-Base: rtsp://h/s/\r\n"
                             f"Content-Length: {len(SDP)}\r\n\r\n{SDP}".encode())
            elif method == "SETUP":
                assert request[0].split()[1] == "rtsp://h/s/trackID=0"
                writer.write(f"RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\nSession: 42;timeout=60\r\n\r\n".encode())
            elif method == "PLAY":
                writer.write(f"RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\n\r\n".encode())
                await writer.drain()
                for n in range(40):
                    # Starts mid-way through a second: the first key frame is the 4th frame.
                    frame = n + 7
                    if frame % 10 == 0:
                        # A key frame in pieces (FU-A), as cameras send big frames.
                        writer.write(rtp(frame * 9000, bytes([0x7C, 0x85]) + b"x" * 50, n * 2))
                        writer.write(rtp(frame * 9000, bytes([0x7C, 0x45]) + b"x" * 50, n * 2 + 1))
                    else:
                        writer.write(rtp(frame * 9000, bytes([0x41]) + b"y" * 20, n * 2))
                    await writer.drain()
                    await asyncio.sleep(0.005)
                await asyncio.sleep(5)
                return
            await writer.drain()
    except (ConnectionError, asyncio.IncompleteReadError):
        pass
    finally:
        writer.close()


def test_key_frames_are_found_in_every_packing():
    assert is_key("H264", bytes([0x65]))  # a whole IDR unit
    assert not is_key("H264", bytes([0x41]))
    assert is_key("H264", bytes([0x7C, 0x85]))  # first piece of an IDR
    assert not is_key("H264", bytes([0x7C, 0x05]))  # a later piece
    stap = bytes([0x78, 0, 2, 0x67, 0, 0, 2, 0x65, 0])  # SPS and IDR together
    assert is_key("H264", stap)
    assert is_key("H265", bytes([19 << 1, 1]))  # IDR_W_RADL
    assert not is_key("H265", bytes([1 << 1, 1]))
    assert is_key("H265", bytes([49 << 1, 1, 0x80 | 19]))
    assert not is_key("H265", bytes([49 << 1, 1, 19]))


def test_video_track_and_its_address():
    assert video_track(SDP, "rtsp://h/s/") == ("H264", "rtsp://h/s/trackID=0")
    assert video_track(SDP.replace("trackID=0", "rtsp://o/t"), "rtsp://h/s") == ("H264", "rtsp://o/t")


def test_a_stream_is_timed_with_a_second_viewer():
    async def run():
        server = await asyncio.start_server(serve, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        async with server:
            return await measure(f"rtsp://127.0.0.1:{port}/s", seconds=3)

    first, second = asyncio.run(run())
    assert first.error == ""
    assert first.codec == "H264"
    assert first.first_key is not None and first.describe is not None
    assert abs(first.interval - 1.0) < 0.001
    assert abs(first.fps - 10) < 0.5
    assert len(first.keys) == 3
    assert second is not None and second.first_key is not None
