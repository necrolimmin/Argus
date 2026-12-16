import { ChevronDown, ClipboardCopy, Timer } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { intlLocale } from "../i18n";
import { codeText } from "../lib/errors";
import { isAdmin, useAuth } from "../lib/store";
import {
  debugOn,
  MSE_STAGES,
  type Stage,
  type StreamTiming,
  useStreamTiming,
  useStreamTimings,
  WEBRTC_STAGES,
} from "../lib/streamDebug";

/** The measurement is for admins who opened the page with `?debug`. */
export function useStreamDebug(): boolean {
  const user = useAuth((s) => s.user);
  return isAdmin(user) && debugOn();
}

function useSeconds() {
  const { t } = useTranslation();
  return (ms: number | null | undefined) =>
    ms === null || ms === undefined
      ? "—"
      : t("cameras.seconds", {
          n: (ms / 1000).toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
        });
}

const stagesOf = (t: StreamTiming): Stage[] => (t.transport === "webrtc" ? WEBRTC_STAGES : MSE_STAGES);

/** One line over a tile: the way the video came and how long each step took. */
export function TileTiming({ cameraId, quality }: { cameraId: string; quality: string }) {
  const { t } = useTranslation();
  const s = useSeconds();
  const timing = useStreamTiming(cameraId, quality);
  if (!timing) return null;
  return (
    <div className="tile-debug num" aria-hidden>
      <b>
        {timing.transport === "webrtc" ? "WebRTC" : "MSE"}
        {timing.failed > 0 && ` · ${t("debug.fallback")}`} · {timing.total === null ? t("debug.waiting") : s(timing.total)}
      </b>
      <span>
        {stagesOf(timing)
          .map((st) => `${t(`debug.stages.${st}`)} ${s(timing.stages[st])}`)
          .join(" · ")}
      </span>
    </div>
  );
}

/** Why a picture dropped, in words. */
function useDropReason() {
  const { t } = useTranslation();
  return (reason: string) =>
    ["stall", "connection", "closed", "network", "decode"].includes(reason) ? t(`debug.dropWhy.${reason}`) : codeText(t, reason);
}

/** Every tile on the wall: when its picture came, slowest first, and a copy for a message. */
export function StreamDebugPanel() {
  const { t } = useTranslation();
  const s = useSeconds();
  const why = useDropReason();
  const timings = useStreamTimings();
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState(false);

  const done = timings.filter((x) => x.total !== null).map((x) => x.total!).sort((a, b) => a - b);
  const average = done.length ? done.reduce((a, b) => a + b, 0) / done.length : null;
  const median = done.length ? done[Math.floor(done.length / 2)] : null;
  const rows = [...timings].sort((a, b) => (b.total ?? Infinity) - (a.total ?? Infinity));

  const copy = async () => {
    const head = [t("debug.camera"), t("debug.transport"), t("debug.total"), ...WEBRTC_STAGES.map((st) => t(`debug.stages.${st}`))];
    const lines = rows.map((r) => [
      r.name,
      `${r.transport}${r.failed ? ` (${t("debug.fallback")})` : ""}`,
      r.total === null ? t("debug.waiting") : s(r.total),
      ...stagesOf(r).map((st) => `${t(`debug.stages.${st}`)} ${s(r.stages[st])}`),
    ]);
    const summary = t("debug.summary", {
      n: timings.length,
      live: done.length,
      average: s(average),
      median: s(median),
      slowest: s(done[done.length - 1]),
    });
    const time = (at: number) => new Date(at).toLocaleTimeString(intlLocale());
    const drops = rows
      .flatMap((r) => r.drops.map((d) => ({ ...d, name: r.name })))
      .sort((a, b) => a.at - b.at)
      .map((d) => [time(d.at), d.name, why(d.reason), t("debug.played", { v: s(d.played) })].join("\t"));
    const text = [summary, head.join("\t"), ...lines.map((l) => l.join("\t"))];
    if (drops.length) text.push("", t("debug.dropsTitle", { n: drops.length }), ...drops);
    await navigator.clipboard.writeText(text.join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <aside className={`stream-debug${open ? " open" : ""}`} aria-label={t("debug.title")}>
      <header>
        <Timer size={15} aria-hidden />
        <strong>{t("debug.title")}</strong>
        <span className="num muted">
          {done.length}/{timings.length} · {t("debug.average", { v: s(average) })}
        </span>
        <span className="spacer" />
        <button className="btn btn-sm btn-ghost" onClick={copy} disabled={!timings.length}>
          <ClipboardCopy size={14} aria-hidden /> {copied ? t("debug.copied") : t("debug.copy")}
        </button>
        <button
          className="icon-btn"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-label={open ? t("folders.collapse") : t("folders.expand")}
        >
          <ChevronDown size={16} aria-hidden />
        </button>
      </header>
      {open && (
        <>
          <p className="stream-debug-hint">
            {t("debug.summary", {
              n: timings.length,
              live: done.length,
              average: s(average),
              median: s(median),
              slowest: s(done[done.length - 1]),
            })}
          </p>
          <div className="stream-debug-rows">
            {rows.map((r) => (
              <div key={r.key} className={`stream-debug-row${r.total === null ? " waiting" : ""}`}>
                <span className="stream-debug-name" title={r.name}>
                  {r.name}
                </span>
                <span className="num">
                  {r.transport === "webrtc" ? "WebRTC" : "MSE"}
                  {r.failed > 0 && " ⚠"}
                </span>
                <strong className="num">
                  {r.total === null ? t("debug.waiting") : s(r.total)}
                  {r.drops.length > 0 && (
                    <span
                      className="stream-debug-drops"
                      title={r.drops.map((d) => `${new Date(d.at).toLocaleTimeString(intlLocale())} ${why(d.reason)}`).join("\n")}
                    >
                      {" "}
                      {t("debug.drops", { n: r.drops.length })}
                    </span>
                  )}
                </strong>
                <span className="num muted stream-debug-stages">
                  {stagesOf(r)
                    .map((st) => `${t(`debug.stages.${st}`)} ${s(r.stages[st])}`)
                    .join(" · ")}
                </span>
              </div>
            ))}
          </div>
          <p className="stream-debug-hint">{t("debug.hint")}</p>
        </>
      )}
    </aside>
  );
}
