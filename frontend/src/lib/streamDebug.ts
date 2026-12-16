import { useSyncExternalStore } from "react";

/**
 * Where the seconds go before a camera shows a picture. Off unless the page
 * address carries `?debug`; the wall shows it to admins only. Each stage is
 * the time since the attempt started, in milliseconds.
 */

export type Transport = "webrtc" | "mse";

/** WebRTC: own addresses gathered and the offer sent; the server's answer; connected; video track. MSE: socket, header, data. */
export type Stage = "ice" | "answer" | "connected" | "track" | "socket" | "init" | "data" | "frame";

/** A picture that played and then dropped. */
export interface StreamDrop {
  /** Wall-clock time of the drop. */
  at: number;
  /** "stall": frames stopped; "connection", "closed": the link broke; else the server's code. */
  reason: string;
  /** How long the picture had played, in milliseconds. */
  played: number;
}

export interface StreamTiming {
  key: string;
  name: string;
  quality: string;
  transport: Transport;
  /** Attempts that failed before this one, e.g. WebRTC before MSE. */
  failed: number;
  stages: Partial<Record<Stage, number>>;
  /** From the tile appearing (or the last drop) to the picture, over every attempt. */
  total: number | null;
  drops: StreamDrop[];
}

export function debugOn(): boolean {
  return new URLSearchParams(window.location.search).has("debug");
}

const timings = new Map<string, StreamTiming>();
const listeners = new Set<() => void>();
let snapshot: StreamTiming[] = [];

function changed() {
  snapshot = [...timings.values()];
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Measures one tile's stream; does nothing when the measurement is off. */
export function streamTimer(cameraId: string, quality: string, name: string) {
  const on = debugOn();
  const key = `${cameraId}:${quality}`;
  // Where the wait for a picture is counted from: the tile appearing, then each drop.
  let waitFrom = performance.now();
  let started = waitFrom;
  let liveAt: number | null = null;
  let failed = -1;
  let drops: StreamDrop[] = [];
  return {
    /** A new attempt over this transport begins. */
    attempt(transport: Transport) {
      if (!on) return;
      started = performance.now();
      failed++;
      timings.set(key, { key, name, quality, transport, failed, stages: {}, total: null, drops });
      changed();
    },
    mark(stage: Stage) {
      if (!on) return;
      const t = timings.get(key);
      if (!t || t.stages[stage] !== undefined) return;
      const at = Math.round(performance.now() - started);
      if (stage === "frame") liveAt = performance.now();
      timings.set(key, {
        ...t,
        stages: { ...t.stages, [stage]: at },
        total: stage === "frame" ? Math.round(performance.now() - waitFrom) : t.total,
      });
      changed();
    },
    /** The picture that was playing dropped; the next attempts measure the way back. */
    dropped(reason: string) {
      if (!on) return;
      const now = performance.now();
      drops = [...drops, { at: Date.now(), reason, played: liveAt === null ? 0 : Math.round(now - liveAt) }];
      waitFrom = now;
      failed = -1;
      liveAt = null;
      const t = timings.get(key);
      if (t) timings.set(key, { ...t, drops });
      changed();
    },
    /** The tile went away. */
    drop() {
      if (!on) return;
      timings.delete(key);
      changed();
    },
  };
}

export type StreamTimer = ReturnType<typeof streamTimer>;

export function useStreamTimings(): StreamTiming[] {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export function useStreamTiming(cameraId: string, quality: string): StreamTiming | undefined {
  return useStreamTimings().find((t) => t.key === `${cameraId}:${quality}`);
}

export const WEBRTC_STAGES: Stage[] = ["ice", "answer", "connected", "frame"];
export const MSE_STAGES: Stage[] = ["socket", "init", "data", "frame"];
