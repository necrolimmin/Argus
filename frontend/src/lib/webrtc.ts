import { useEffect, useRef, useState } from "react";

import { api, ApiError, getToken } from "../api/client";
import type { Quality } from "../api/types";
import { type Stage, streamTimer } from "./streamDebug";

/** `reconnecting`: the picture dropped after playing; its last frame stays up meanwhile. */
export type StreamState = "connecting" | "live" | "reconnecting" | "offline";
type Transport = "webrtc" | "mse";

/** Close the current attempt; returns nothing. */
type Stop = () => void;
/** The attempt ended; `reason` is the server's code when it refused, else what broke. */
type Fail = (reason?: string) => void;
/** Notes a stage of the attempt for the measurement (`?debug`). */
type Mark = (stage: Stage) => void;

// WebRTC gets this long to show a picture before MSE is tried. go2rtc can
// accept the offer and then send nothing when the codec does not fit.
const WEBRTC_TIMEOUT = 8000;

// Cameras known to give nothing (a dead recorder channel, a cloud camera that
// is off or encrypted) are asked again this rarely, not every few seconds.
const PATIENT_RETRY = 120_000;
const HOPELESS = new Set(["cloud_offline", "cloud_encrypted", "camera_disabled"]);

// Video codecs offered to go2rtc for MSE, H.264 profiles first.
const MSE_CODECS = ["avc1.640029", "avc1.64002A", "avc1.640033", "hvc1.1.6.L153.B0"];

// Which transport worked last time for a camera, so remounting a tile
// (changing the grid, paging) does not repeat a failed WebRTC attempt.
const preferred = new Map<string, Transport>();

// Set by the embedded player: video is asked for with an API key or a link
// ("key=…" or "t=…") instead of the signed-in user's login.
let external = "";

export function setExternalAccess(access: string) {
  external = access;
}

function waitForIce(pc: RTCPeerConnection, ms: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => pc.iceGatheringState === "complete" && done();
    const timer = setTimeout(done, ms);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

/** WebRTC through go2rtc; the SDP exchange goes via the backend for access checks. */
function startWebrtc(cameraId: string, quality: Quality, video: HTMLVideoElement, fail: Fail, mark: Mark): Stop {
  let stopped = false;
  const pc = new RTCPeerConnection();
  pc.addTransceiver("video", { direction: "recvonly" });
  pc.ontrack = (e) => {
    mark("track");
    video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") mark("connected");
    if (!stopped && (pc.connectionState === "failed" || pc.connectionState === "closed")) fail("connection");
  };
  (async () => {
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc, 1500);
      mark("ice");
      const sdp = pc.localDescription!.sdp;
      const answer = external ? await api.extWebrtc(cameraId, quality, sdp, external) : await api.webrtc(cameraId, quality, sdp);
      mark("answer");
      if (!stopped) await pc.setRemoteDescription({ type: "answer", sdp: answer });
    } catch (e) {
      if (!stopped) fail(e instanceof ApiError ? e.code : "network");
    }
  })();
  return () => {
    stopped = true;
    pc.close();
    video.srcObject = null;
  };
}

/** Fragmented MP4 over WebSocket into Media Source Extensions; plays H.265 too. */
function startMse(cameraId: string, quality: Quality, video: HTMLVideoElement, fail: Fail, mark: Mark): Stop {
  const w = window as unknown as { ManagedMediaSource?: typeof MediaSource };
  const MS = w.ManagedMediaSource ?? window.MediaSource;
  if (!MS) {
    fail("no_mse");
    return () => {};
  }
  const codecs = MSE_CODECS.filter((c) => MS.isTypeSupported(`video/mp4; codecs="${c}"`)).join();
  let stopped = false;
  const ms = new MS();
  let objectUrl = "";
  if (w.ManagedMediaSource && MS === w.ManagedMediaSource) {
    video.disableRemotePlayback = true;
    video.srcObject = ms;
  } else {
    objectUrl = URL.createObjectURL(ms);
    video.src = objectUrl;
  }

  let buffer: SourceBuffer | null = null;
  const queue: ArrayBuffer[] = [];
  const die = (reason: string) => {
    if (!stopped) fail(reason);
  };

  const pump = () => {
    if (!buffer || buffer.updating) return;
    const chunk = queue.shift();
    if (chunk) {
      try {
        buffer.appendBuffer(chunk);
      } catch {
        die("decode");
      }
      return;
    }
    const ranges = buffer.buffered;
    if (!ranges.length) return;
    const end = ranges.end(ranges.length - 1);
    // Stay at the live edge: surveillance video is useless when it lags.
    if (end - video.currentTime > 2) video.currentTime = end - 0.3;
    const start = ranges.start(0);
    if (video.currentTime - start > 30) buffer.remove(start, video.currentTime - 10);
  };

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(
    external
      ? `${proto}://${location.host}/api/ext/cameras/${cameraId}/mse?quality=${quality}&${external}`
      : `${proto}://${location.host}/api/cameras/${cameraId}/mse?quality=${quality}&token=${encodeURIComponent(getToken() ?? "")}`,
  );
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    mark("socket");
    ws.send(JSON.stringify({ type: "mse", value: codecs }));
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data !== "string") {
      mark("data");
      queue.push(ev.data as ArrayBuffer);
      pump();
      return;
    }
    const msg = JSON.parse(ev.data);
    if (msg.type === "error") return die(typeof msg.value === "string" && /^[a-z_]+$/.test(msg.value) ? msg.value : "stream_unavailable");
    if (msg.type !== "mse") return;
    mark("init");
    const open = () => {
      try {
        buffer = ms.addSourceBuffer(msg.value);
        buffer.mode = "segments";
        buffer.addEventListener("updateend", pump);
        pump();
      } catch {
        die("codec"); // not supported by this browser
      }
    };
    if (ms.readyState === "open") open();
    else ms.addEventListener("sourceopen", open, { once: true });
  };
  ws.onclose = () => die("closed");
  video.play().catch(() => {});

  return () => {
    stopped = true;
    ws.onclose = null;
    ws.close();
    video.removeAttribute("src");
    video.srcObject = null;
    video.load();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };
}

const starters: Record<Transport, typeof startWebrtc> = { webrtc: startWebrtc, mse: startMse };

// No new frame for this long means the picture has frozen.
const STALL_MS = 6000;

function decodedFrames(video: HTMLVideoElement): number {
  // currentTime keeps running on a frozen WebRTC stream, so frames are
  // counted instead where the browser supports it.
  return video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime;
}

/** Keeps the picture on screen while the stream is replaced: it becomes the poster. */
function holdLastFrame(video: HTMLVideoElement) {
  if (!video.videoWidth) return;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    video.poster = canvas.toDataURL("image/jpeg", 0.7);
  } catch {
    // Nothing to keep; the tile shows its waiting state instead.
  }
}

export interface StreamOptions {
  /** The camera is known to give no video now: ask again only every couple of minutes. */
  patient?: boolean;
}

/**
 * Plays a camera through go2rtc. Tries WebRTC (lowest delay) and falls back
 * to MSE, which also covers cameras sending H.265. Reconnects on its own:
 * at once after a picture drops (its last frame stays up meanwhile), with a
 * growing pause after failed attempts, and only every couple of minutes for
 * cameras that are known to give nothing. A refusal from the server is not
 * retried over MSE: the camera itself gives no video, the codec is not why.
 */
export function useCameraStream(cameraId: string, quality: Quality, enabled = true, label = "", options: StreamOptions = {}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<StreamState>("connecting");
  const [reason, setReason] = useState<string | null>(null);
  // Read on each retry; changing it does not restart a playing stream.
  const patient = useRef(Boolean(options.patient));
  patient.current = Boolean(options.patient);

  useEffect(() => {
    const video = videoRef.current;
    if (!enabled || !video) return;
    const measure = streamTimer(cameraId, quality, label);
    let cancelled = false;
    let stop: Stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    let failures = 0;
    let live = false;
    // Set when a playing picture dropped, until the next one shows.
    let dropped = false;
    const order: Transport[] = preferred.get(cameraId) === "mse" ? ["mse", "webrtc"] : ["webrtc", "mse"];
    let index = 0;
    // A frozen picture is not counted while the page is hidden: browsers stop
    // drawing video then, which would look like a stall to the watchdog.
    let resumed = 0;
    const visibility = () => {
      if (!document.hidden) resumed = Date.now();
    };
    document.addEventListener("visibilitychange", visibility);

    const attempt = () => {
      if (cancelled) return;
      clearTimeout(timer);
      clearInterval(watchdog);
      stop();
      live = false;
      const transport = order[index % order.length];
      let failed = false;
      // `stalled`: the picture froze or the connection dropped after playing.
      // Retry the same transport at once; only a transport that never showed
      // a picture is swapped for the other one.
      const fail = (stalled: boolean, why?: string) => {
        if (failed || cancelled) return;
        failed = true;
        clearInterval(watchdog);
        if (stalled) {
          holdLastFrame(video);
          measure.dropped(why ?? "stall");
          dropped = true;
          failures = 0;
        }
        failures++;
        // The server refused: the camera gives no video, another transport would not help.
        const refused = why !== undefined && !["connection", "network", "closed", "decode", "codec", "no_mse", "timeout"].includes(why);
        if (!stalled && !refused) index++;
        const roundDone = stalled || refused || index % order.length === 0;
        const hopeless = patient.current || (why !== undefined && HOPELESS.has(why));
        setReason(refused ? why! : null);
        if (roundDone) setState(dropped ? "reconnecting" : "offline");
        const pause = stalled && failures === 1
          ? 0
          : !roundDone
            ? 0
            : hopeless
              ? PATIENT_RETRY
              : Math.min(30_000, 2_000 * 2 ** Math.floor(failures / 2));
        // A picture that dropped and does not come back is shown as lost after a few tries.
        if (dropped && failures > 2) setState("offline");
        timer = setTimeout(attempt, pause);
      };
      if (!dropped) setState("connecting");
      measure.attempt(transport);
      stop = starters[transport](cameraId, quality, video, (why) => fail(live, why), measure.mark);
      timer = setTimeout(() => !live && fail(false, "timeout"), transport === "webrtc" ? WEBRTC_TIMEOUT : 15_000);
      onLive = () => {
        if (live) return;
        live = true;
        dropped = false;
        measure.mark("frame");
        failures = 0;
        clearTimeout(timer);
        preferred.set(cameraId, transport);
        video.removeAttribute("poster");
        setReason(null);
        setState("live");
        // A dropped camera often leaves the connection open with no frames
        // coming, which looks like a frozen picture. Count decoded frames
        // and reconnect when none arrive for STALL_MS.
        let frames = decodedFrames(video);
        let lastChange = Date.now();
        watchdog = setInterval(() => {
          const now = decodedFrames(video);
          if (document.hidden || now !== frames || resumed > lastChange) {
            frames = now;
            lastChange = Date.now();
          } else if (Date.now() - lastChange > STALL_MS) {
            fail(true, "stall");
          }
        }, 1000);
      };
    };

    let onLive = () => {};
    const playing = () => onLive();
    video.addEventListener("playing", playing);
    attempt();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", visibility);
      video.removeEventListener("playing", playing);
      video.removeAttribute("poster");
      stop();
      measure.drop();
    };
    // The label only names the measurement; it does not restart the stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraId, quality, enabled]);

  return { videoRef, state, reason };
}
