import { useSyncExternalStore } from "react";

/**
 * Where the seconds go before a camera shows a picture. Off unless the page
 * address carries `?debug`; the wall shows it to admins only. Each stage is
 * the time since the attempt started, in milliseconds.
 */

export type Transport = "webrtc" | "mse";

/** WebRTC: own addresses gathered and the offer sent; the server's answer; connected; video track. MSE: socket, header, data. */
export type Stage = "ice" | "answer" | "connected" | "track" | "socket" | "init" | "data" | "frame";

export interface StreamTiming {
  key: string;
  name: string;
  quality: string;
  transport: Transport;
  /** Attempts that failed before this one, e.g. WebRTC before MSE. */
  failed: number;
  stages: Partial<Record<Stage, number>>;
  /** From the tile appearing to the first picture, over every attempt. */
  total: number | null;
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
  const mounted = performance.now();
  let started = mounted;
  let failed = -1;
  return {
    /** A new attempt over this transport begins. */
    attempt(transport: Transport) {
      if (!on) return;
      started = performance.now();
      failed++;
      timings.set(key, { key, name, quality, transport, failed, stages: {}, total: null });
      changed();
    },
    mark(stage: Stage) {
      if (!on) return;
      const t = timings.get(key);
      if (!t || t.stages[stage] !== undefined) return;
      const at = Math.round(performance.now() - started);
      timings.set(key, {
        ...t,
        stages: { ...t.stages, [stage]: at },
        total: stage === "frame" ? Math.round(performance.now() - mounted) : t.total,
      });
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
